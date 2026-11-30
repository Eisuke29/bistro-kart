import { AI_SIDE_CLEARANCE, AI_WALL_MARGIN, advanceAIPlan, aiLookahead, controlsForSpeed, createAIState, laneColumns, purePursuitSteer, speedWithBrakingPreview } from './ai.js';
import { ARCADE, RACER_SCALE, carOverlap, courseHalfWidthAhead, motionDt, sampleLocalCourse } from './arcade-motion.js';
import { BoostItem } from './items.js';
import { RaceProgress, courseMetrics, rankRacers, safeRespawnPose, targetAlongCourse, validateCourse } from './race.js';
import { RaceTrack } from './race-track.js';
import { FIXED_STEP, KartVehicle } from './vehicle.js';

const DRIVER_ORDER = ['croissant', 'macaron', 'baguette', 'coffee'];
const CONTACT_SPEED_FACTOR = 0.92;
const zeroControls = () => ({ throttle: 0, brake: 0, steer: 0 });

export function createRuntimeSpawns(course) {
  const metrics = courseMetrics(course);
  const tangent = metrics.tangents[0];
  const right = [-tangent[2], 0, tangent[0]];
  const start = course.points[0];
  const yaw = Math.atan2(-tangent[0], -tangent[2]);
  const origin = [start[0] - tangent[0] * 0.6, start[1], start[2] - tangent[2] * 0.6];
  const startSample = sampleLocalCourse(course, { nextGateIndex: 1, metrics }, origin);
  return laneColumns(startSample.halfWidth).map(column => {
    const position = [start[0] - tangent[0] * 0.6 + right[0] * column, start[1], start[2] - tangent[2] * 0.6 + right[2] * column];
    position[1] = sampleLocalCourse(course, { nextGateIndex: 1, metrics }, position).position[1];
    return { position, yaw };
  });
}

export function resolveVehicleContacts(vehicles, onContact) {
  for (let pass = 0; pass < 2; pass += 1) {
    for (let a = 0; a < vehicles.length; a += 1) {
      for (let b = a + 1; b < vehicles.length; b += 1) {
        const overlap = carOverlap(vehicles[a].getPlannedPose(), vehicles[b].getPlannedPose());
        if (!overlap) continue;
        if (pass === 0) {
          onContact?.(vehicles[a], vehicles[b], overlap);
          // One slowdown per pair per step so collisions read as bumping.
          for (const vehicle of [vehicles[a], vehicles[b]]) if (vehicle.motion) vehicle.motion.speed *= CONTACT_SPEED_FACTOR;
        }
        const correction = Math.min(0.05 * RACER_SCALE, overlap.depth * 0.5 + 0.0001 * RACER_SCALE);
        vehicles[a].applyContactCorrection(overlap.normal.map((value) => -value * correction));
        vehicles[b].applyContactCorrection(overlap.normal.map((value) => value * correction));
      }
    }
  }
}

export class RaceGame {
  static async create(bundle, scene, { shadowQuality = 'standard' } = {}) {
    const RAPIER = await import('@dimforge/rapier3d-compat');
    await RAPIER.init();
    const course = validateCourse(bundle.course);
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = FIXED_STEP;
    world.integrationParameters.maxCcdSubsteps = 2;
    const cityRoot = bundle.city.scene;
    cityRoot.name = 'Bistro city';
    const cityMeshes = [];
    cityRoot.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = shadowQuality === 'standard';
      object.receiveShadow = true;
      cityMeshes.push(object);
    });
    const vehicles = [];
    let track;
    try {
      if (!cityMeshes.length) throw new Error('city.glb に表示meshがありません');
      scene.add(cityRoot);
      const staticBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const collision = RAPIER.ColliderDesc.trimesh(bundle.collision.vertices, bundle.collision.indices)
        .setFriction(0.92).setRestitution(0);
      world.createCollider(collision, staticBody);
      track = new RaceTrack({ scene, RAPIER, world, course });
      // Build the fixed-collider BVH before the first kinematic shape cast.
      world.step();
      createRuntimeSpawns(course).forEach((spawn, index) => vehicles.push(new KartVehicle({
        RAPIER, world, scene, spawn, index, driverType: DRIVER_ORDER[index], isPlayer: index === 0,
      })));
      return new RaceGame({ world, course, cityRoot, cityMeshes, vehicles, track, shadowQuality });
    } catch (error) {
      for (const vehicle of vehicles) vehicle.dispose();
      track?.dispose();
      scene.remove(cityRoot);
      world.free();
      throw error;
    }
  }

  constructor({ world, course, cityRoot, cityMeshes, vehicles, track, shadowQuality = 'standard' }) {
    this.world = world;
    this.course = course;
    this.cityRoot = cityRoot;
    this.cityMeshes = cityMeshes;
    this.shadowQuality = shadowQuality;
    this.vehicles = vehicles;
    this.runtimeSpawns = createRuntimeSpawns(course);
    this.minimumLaneHalfWidth = Math.min(course.halfWidth, ...(course.raceTrack?.laneWidths ?? [])
      .filter(width => Number.isFinite(width) && width > 0).map(width => width * 0.5));
    this.track = track;
    this.actionSystem = null;
    this.playerIndex = 0;
    this.worldSeconds = 0;
    this.phase = 'select';
    this.resetRun();
  }

  get player() { return this.vehicles[this.playerIndex]; }
  get playerProgress() { return this.progresses[this.playerIndex]; }

  selectDriver(driverType) {
    const index = DRIVER_ORDER.indexOf(driverType);
    if (index < 0) return false;
    this.playerIndex = index;
    this.vehicles.forEach((vehicle, vehicleIndex) => {
      vehicle.setPlayer(vehicleIndex === index);
      vehicle.driver.setMode(vehicleIndex === index ? 'idle' : 'race');
    });
    this.aiStates = this.vehicles.map((vehicle, vehicleIndex) => createAIState(vehicleIndex, this.vehicles.filter(entry => !entry.isPlayer).indexOf(vehicle),
      sampleLocalCourse(this.course, this.progresses[vehicleIndex], vehicle.getPosition()).halfWidth));
    return true;
  }

  resetRun() {
    this.worldSeconds = 0;
    this.track?.reset?.();
    this.actionSystem?.reset();
    this.vehicles.forEach((vehicle, index) => { vehicle.spawn = this.runtimeSpawns[index]; vehicle.setPose(this.runtimeSpawns[index]); });
    this.progresses = this.vehicles.map(() => new RaceProgress(this.course));
    this.previousPositions = this.vehicles.map((vehicle) => vehicle.getPosition());
    this.item = new BoostItem();
    this.events = [];
    this.pendingEvents = [];
    this.lastWallImpactTimes = this.vehicles.map(() => undefined);
    this.recoveryStates = this.vehicles.map(() => ({ stuck: 0, offcourse: 0, cooldown: 0, stage: null, remaining: 0, pose: null, reason: null }));
    this.aiStates = this.vehicles.map((vehicle, index) => createAIState(index, this.vehicles.filter(entry => !entry.isPlayer).indexOf(vehicle),
      sampleLocalCourse(this.course, this.progresses[index], vehicle.getPosition()).halfWidth));
    this.vehicles.forEach((vehicle, index) => {
      vehicle.setCourseContext(this.course, this.progresses[index]);
      vehicle.driver.setMode(index === this.playerIndex ? 'idle' : 'race', 0.15);
    });
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  #aiControls(vehicle, progress, index, dt) {
    const position = vehicle.getPosition();
    const lookahead = aiLookahead(vehicle.speedMps);
    const target = targetAlongCourse(this.course, progress, position, lookahead);
    const further = targetAlongCourse(this.course, progress, position, lookahead + 0.6);
    const dx = further[0] - target[0];
    const dz = further[2] - target[2];
    const length = Math.hypot(dx, dz) || 1;
    const aiIndex = this.vehicles.filter((entry) => !entry.isPlayer).indexOf(vehicle);
    const sample = sampleLocalCourse(this.course, progress, position);
    const traffic = [];
    for (let otherIndex = 0; otherIndex < this.vehicles.length; otherIndex += 1) {
      if (otherIndex === index) continue;
      const other = this.vehicles[otherIndex];
      const otherPosition = other.getPosition();
      const along = (otherPosition[0] - position[0]) * sample.tangent[0] + (otherPosition[2] - position[2]) * sample.tangent[2];
      const lateral = (otherPosition[0] - sample.position[0]) * sample.right[0] + (otherPosition[2] - sample.position[2]) * sample.right[2];
      traffic.push({ along, lateral, speed: other.speedMps });
    }
    const curvature = this.course.raceTrack?.curvatures?.[sample.segmentIndex] ?? 0;
    const halfWidth = sample.halfWidth;
    const totalLength = progress.metrics.totalLength;
    const along = feature => ((feature.s - progress.progressDistance) % totalLength + totalLength) % totalLength;
    const planFeature = feature => ({ along: along(feature), lateral: feature.offset ?? 0,
      halfWidth: (feature.width ?? 0.22) * 0.5, kind: feature.kind, moving: Boolean(feature.moving) });
    // D37.2: judge a moving box where it will be when this kart arrives (plus its position 0.3s later).
    const movers = (this.actionSystem?.movers ?? []).flatMap(mover => {
      const arrive = Math.min(3, along(mover) / Math.max(0.8, vehicle.speedMps));
      return [arrive, arrive + 0.3].map(lead =>
        ({ ...planFeature(mover), lateral: this.actionSystem.moverOffset(mover, this.actionSystem.clock + lead), lead }));
    });
    const obstacles = [...(this.actionSystem?.obstacles ?? []), ...(this.actionSystem?.bumps ?? [])].map(planFeature).concat(movers);
    const ramps = (this.actionSystem?.ramps ?? []).map(planFeature);
    const state = advanceAIPlan(this.aiStates[index], { index, aiIndex, elapsed: progress.elapsed,
      signedGap: progress.progressDistance - this.playerProgress.progressDistance, traffic, obstacles, ramps, curvature, halfWidth, dt,
      playerSpeed: this.playerSpeedSmooth ?? 0,
      playerRemaining: progress.metrics.totalLength * (this.course.laps ?? 2) - this.playerProgress.progressDistance,
      sideLimit: courseHalfWidthAhead(this.course, sample, progress.metrics, 1.5 + vehicle.speedMps * 0.3) - AI_WALL_MARGIN });
    this.aiStates[index] = state;
    if (state.reacting) return zeroControls();
    if (state.hopNeeded) this.actionSystem?.requestHop?.(index);
    let targetSpeed = speedWithBrakingPreview(this.course, progress, position, 12, state.speedCap);
    for (const other of traffic) if (other.along > 0.24 && other.along < 0.65 && Math.abs(other.lateral - state.side) < AI_SIDE_CLEARANCE) {
      targetSpeed = Math.min(targetSpeed, Math.max(1.2, other.speed + (other.along - 0.35) * 2));
    }
    target[0] += -dz / length * state.side;
    target[2] += dx / length * state.side;
    const steer = purePursuitSteer(vehicle.getYaw(), position, target, vehicle.forwardSpeed,
      { ...vehicle.motion, boost: vehicle.actionState?.boostRemaining > 0 });
    return { ...controlsForSpeed(vehicle.forwardSpeed, targetSpeed), steer };
  }

  #requestRecovery(index, reason, queued = false) {
    const recovery = this.recoveryStates[index];
    if (recovery.stage || this.progresses[index].finishedAt !== null) return null;
    recovery.pose = safeRespawnPose(this.course, this.progresses[index]);
    this.vehicles[index].motion.speed = 0;
    recovery.stage = 'out';
    recovery.remaining = 0.18;
    recovery.reason = reason;
    const event = { type: 'recover', vehicleIndex: index, reason, stage: 'out', duration: 0.18 };
    (queued ? this.pendingEvents : this.events).push(event);
    return recovery.pose;
  }

  #tickRecovery(index, dt) {
    const recovery = this.recoveryStates[index];
    recovery.cooldown = Math.max(0, recovery.cooldown - dt);
    if (!recovery.stage) return false;
    recovery.remaining -= dt;
    if (recovery.remaining <= 0 && recovery.stage === 'out') {
      const vehicle = this.vehicles[index];
      recovery.pose = safeRespawnPose(this.course, this.progresses[index]);
      vehicle.setPose(recovery.pose);
      this.previousPositions[index] = vehicle.getPosition();
      recovery.stage = 'in';
      recovery.remaining = 0.18;
      recovery.cooldown = 2.8;
      recovery.stuck = 0;
      recovery.offcourse = 0;
      this.events.push({ type: 'recover', vehicleIndex: index, reason: recovery.reason, stage: 'in', duration: 0.18, teleported: true });
    } else if (recovery.remaining <= 0) recovery.stage = null;
    return true;
  }

  #checkRecovery(vehicle, index, dt, controls) {
    const recovery = this.recoveryStates[index];
    if (recovery.stage || recovery.cooldown > 0 || this.progresses[index].finishedAt !== null) return;
    const position = vehicle.getPosition();
    const sample = sampleLocalCourse(this.course, this.progresses[index], position);
    const invalid = !position.every(Number.isFinite);
    const belowFloor = sample && position[1] < sample.position[1] - 0.5;
    if (!invalid && !belowFloor && (vehicle.actionState?.airborne || vehicle.actionState?.tumbleRemaining > 0)) {
      recovery.offcourse = 0;
      recovery.stuck = 0;
      return;
    }
    const offcourse = invalid || !sample || sample.distance > sample.halfWidth + 0.4 || Math.abs(position[1] - sample.position[1]) > 0.5;
    const stalled = controls.throttle > 0.3 && controls.brake < 0.1 && vehicle.getHorizontalSpeed() < 0.15;
    recovery.offcourse = offcourse ? recovery.offcourse + dt : 0;
    recovery.stuck = stalled ? recovery.stuck + dt : Math.max(0, recovery.stuck - dt * 2);
    if (recovery.offcourse >= 0.45) this.#requestRecovery(index, 'offcourse');
    else if (recovery.stuck > 2.5) this.#requestRecovery(index, 'stuck');
  }

  fixedStep(dt, { phase = 'select', playerControls = zeroControls(), playerAction = false, playerActionHeld = false } = {}) {
    const step = motionDt(dt);
    this.phase = phase;
    this.events = this.pendingEvents.splice(0);
    if (!step || phase === 'paused') return this.events;
    const running = phase === 'racing';
    this.worldSeconds += step;
    this.track?.update(step);
    if (running) this.progresses.forEach((progress) => progress.stepTime(step));
    // D37.5: 0.5 s smoothed player speed drives the AI pack controller.
    const playerSpeedNow = Math.max(0, this.player?.forwardSpeed ?? 0);
    this.playerSpeedSmooth = running ? (this.playerSpeedSmooth ?? 0) + (playerSpeedNow - (this.playerSpeedSmooth ?? 0)) * (1 - Math.exp(-step / 0.5)) : 0;
    this.events.push(...(this.actionSystem?.step(step, { running, playerIndex: this.playerIndex, actionPressed: playerAction, actionHeld: playerActionHeld,
      progresses: this.progresses, worldSeconds: this.worldSeconds }) ?? []));
    const frameControls = [];
    for (let index = 0; index < this.vehicles.length; index += 1) {
      const vehicle = this.vehicles[index];
      const progress = this.progresses[index];
      const recovering = running && this.#tickRecovery(index, step);
      vehicle.setActionState(this.actionSystem?.getState(index) ?? null);
      let controls = !running || progress.finishedAt !== null || recovering || vehicle.actionState?.tumbleRemaining > 0 ? zeroControls()
        : index === this.playerIndex ? playerControls : this.#aiControls(vehicle, progress, index, step);
      if (vehicle.actionState?.tumbleRecoveryRemaining > 0) controls = {
        throttle: (controls.throttle ?? 0) * 0.5, brake: (controls.brake ?? 0) * 0.5, steer: (controls.steer ?? 0) * 0.5,
      };
      const actionBoost = vehicle.actionState?.boostRemaining > 0;
      const boosting = running && ((index === this.playerIndex && this.item.active) || actionBoost);
      const speedLimit = index === this.playerIndex ? boosting ? (ARCADE?.boostSpeed ?? 7.6) : (ARCADE?.maxSpeed ?? 6.0)
        : this.aiStates[index].speedCap;
      const preview = index === this.playerIndex ? Infinity
        : speedWithBrakingPreview(this.course, progress, vehicle.getPosition(), 12, speedLimit);
      vehicle.setCourseContext(this.course, progress, preview, speedLimit);
      vehicle.driver.setMode(progress.finishedAt !== null
        ? (this.getRanks()[0].index === index ? 'celebrate' : 'defeat') : running ? 'race' : 'idle');
      vehicle.updateVehicle(step, controls, boosting);
      const impact = vehicle.lastWallImpact;
      if (running && impact && Number.isFinite(impact.time) && impact.time !== this.lastWallImpactTimes[index]) {
        this.lastWallImpactTimes[index] = impact.time;
        this.actionSystem?.onWallImpact?.(vehicle, impact);
      }
      frameControls.push(vehicle.controls);
    }
    resolveVehicleContacts(this.vehicles, (a, b, overlap) => this.actionSystem?.onContact(a, b, overlap));
    this.world.timestep = step;
    this.world.step();
    for (const vehicle of this.vehicles) vehicle.clampSpeed();
    for (const vehicle of this.vehicles) vehicle.syncVisual(step, phase !== 'paused');
    if (running) {
      this.item.step(step);
      if (this.playerProgress.finishedAt === null && !this.item.available && this.track?.tryCollect(this.player.getPosition(), this.worldSeconds)) {
        this.item.grant();
        this.events.push({ type: 'pickup', vehicleIndex: this.playerIndex });
      }
      for (let index = 0; index < this.vehicles.length; index += 1) {
        const vehicle = this.vehicles[index];
        const current = vehicle.getPosition();
        const crossing = this.progresses[index].update(this.previousPositions[index], current);
        if (crossing) this.events.push({ type: crossing.finished ? 'finish' : 'gate', vehicleIndex: index, ...crossing });
        this.previousPositions[index] = current;
        this.#checkRecovery(vehicle, index, step, frameControls[index]);
        if (index === this.playerIndex && crossing?.finished) this.events.push({ type: 'player-finish', vehicleIndex: index, time: this.progresses[index].finishedAt });
      }
    } else this.vehicles.forEach((vehicle, index) => { this.previousPositions[index] = vehicle.getPosition(); });
    return this.events;
  }

  useItem() { return this.item.tryUse({ raceActive: this.phase === 'racing' && this.playerProgress.finishedAt === null }); }
  respawnPlayer() {
    if (this.player.actionState?.airborne || this.player.actionState?.tumbleRemaining > 0) return null;
    return this.#requestRecovery(this.playerIndex, 'manual', true);
  }
  getRanks() { return rankRacers(this.vehicles.map((vehicle, index) => ({ vehicle, progress: this.progresses[index], index }))); }
  allFinished() { return this.progresses.every((progress) => progress.finishedAt !== null); }
}

export { DRIVER_ORDER };
