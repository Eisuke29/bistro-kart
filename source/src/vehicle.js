import * as THREE from 'three';
import { createFoodRacer } from './food-racers.js';
import { ARCADE, RACER_SCALE, advanceArcadeMotion, clamp, createArcadeState, motionDt, sampleLocalCourse, sweepAndSlide } from './arcade-motion.js';
import { vehicleBasis } from './vehicleAxes.js';

const FIXED_STEP = 1 / 60;
const DRIVER_ORDER = ['croissant', 'macaron', 'baguette', 'coffee'];
const NORMAL_MAX_SPEED = ARCADE.maxSpeed;
const BOOST_MAX_SPEED = ARCADE.boostSpeed;
const REVERSE_MAX_SPEED = ARCADE.reverseSpeed;
const WHEEL_RADIUS = 0.0171;
const SUSPENSION_REST = 0;
const WHEEL_POINTS = [-1, 1].flatMap((z) => [-1, 1].map((x) => ({ x: x * 0.06525, y: WHEEL_RADIUS, z: z * 0.07425 })));
const ACTION_PIVOT_HEIGHT = 0.09;
// D37.2 wall rebound: push-back, yaw toward the reflection, and a visual-only bounce.
const REBOUND_MIN_COS = 0.35;
const REBOUND_PUSH = 0.035;
const REBOUND_PUSH_SECONDS = 0.12;
const REBOUND_YAW_GAIN = 0.6;
const REBOUND_YAW_MAX = 0.5;
const REBOUND_YAW_SECONDS = 0.15;
const REBOUND_BOUNCE_SECONDS = 0.10;
const REBOUND_BOUNCE_HEIGHT = 0.012;
const SPEED_LOSS = 0.45; // legacy export name kept for tests
const WALL_HEADON_COS = 0.9;
const WALL_HEADON_SPEED = 2.0;
const WALL_HEADON_KEEP = 0.35;
const WALL_GLANCE_LOSS = 0.30;
const WALL_ALIGN_MIN_COS = 0.2;
const WALL_ALIGN_MAX = 0.35;
const WALL_ALIGN_RATE = 1.2;
const WALL_KNOCKBACK = 0.015;
const WALL_KNOCKBACK_SECONDS = 0.08;
const REBOUND_COOLDOWN = 0.30;
const REBOUND_COOLDOWN_SPEED = 1.0; // slower (wedged / low-speed scraping) hits rebound every time
const yawOf = (x, z) => Math.atan2(-x, -z);
const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const rotationForYaw = (yaw) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
// Fixed geometry and D37.2 moving food boxes (kinematic, not a kart) block the sweep.
const isStatic = (collider) => {
  if (collider.isSensor()) return false;
  const parent = collider.parent();
  return !parent || parent.isFixed() || (parent.isKinematic() && parent.userData?.vehicleIndex === undefined);
};

/** The Rapier adapter used by driving and by mild car-contact separation. */
export function moveAgainstStatics({ world, shape, position, yaw, delta, excludeBody }) {
  const rotation = rotationForYaw(yaw);
  return sweepAndSlide(position, delta, (point, movement) => world.castShape(
    { x: point[0], y: point[1], z: point[2] }, rotation,
    { x: movement[0], y: movement[1], z: movement[2] }, shape,
    ARCADE.skin, 1, false, undefined, undefined, undefined, excludeBody, isStatic,
  ));
}

/** Yaw-only kinematic kart. Ground positions always mean tyre contact height. */
export class KartVehicle {
  constructor({ RAPIER, world, scene, spawn, index = 0, isPlayer = false, driverType = DRIVER_ORDER[index] || 'croissant' }) {
    this.RAPIER = RAPIER;
    this.world = world;
    this.scene = scene;
    this.index = index;
    this.driverType = driverType;
    this.isPlayer = isPlayer;
    this.spawn = spawn;
    this.motion = createArcadeState(spawn.yaw);
    this.controls = { throttle: 0, brake: 0, steer: 0 };
    this.speedMps = 0;
    this.forwardSpeed = 0;
    this.boostActive = false;
    this.steering = 0;
    this.stuckSeconds = 0;
    this.poseVersion = 0;
    this._velocity = [0, 0, 0];
    this._stepStart = [...spawn.position];
    this._stepDt = FIXED_STEP;
    this._verticalSpeed = 0;
    this._courseContext = null;
    this._contactCorrection = 0;
    this._lean = 0;
    this._slipYaw = 0;
    this._worldSeconds = 0;
    this.lastWallImpact = null;
    this._push = null;
    this._yawBounce = null;
    this._bounce = null;
    this._reboundAt = -Infinity;
    this.reboundCount = 0;
    this._wasAirborne = false;
    this._landingSeconds = 0;
    this.actionState = null;
    this._lastActionVerticalSpeed = 0;
    this.supported = true;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(spawn.position[0], spawn.position[1] + ARCADE.centerHeight, spawn.position[2])
      .setRotation(rotationForYaw(spawn.yaw)).setCanSleep(false));
    this.shape = new RAPIER.Cuboid(ARCADE.halfWidth, ARCADE.halfHeight, ARCADE.halfLength);
    this.collider = world.createCollider(RAPIER.ColliderDesc.cuboid(ARCADE.halfWidth, ARCADE.halfHeight, ARCADE.halfLength)
      .setFriction(0).setRestitution(0), this.body);
    this.controller = world.createCharacterController(ARCADE.skin);
    this.controller.setSlideEnabled(true);
    this.controller.disableAutostep();
    this.controller.disableSnapToGround();
    this.controller.setMaxSlopeClimbAngle(0.20);
    this.controller.setMinSlopeSlideAngle(0.20);
    this.controller.setApplyImpulsesToDynamicBodies(false);
    this.body.userData = { vehicleIndex: index };
    this.visual = createFoodRacer(driverType, { isPlayer });
    this.root = new THREE.Group();
    Object.assign(this.root.userData, this.visual.root.userData);
    this.visual.root.scale.setScalar(RACER_SCALE);
    this.root.userData.authoredDimensions = { ...this.visual.root.userData.dimensions };
    this.root.userData.dimensions = { width: ARCADE.halfWidth * 2, length: ARCADE.halfLength * 2, height: 0.405 * RACER_SCALE };
    this.root.userData.racerScale = RACER_SCALE;
    this.actionPivot = new THREE.Group();
    this.actionPivot.name = 'kart-action-pivot';
    this.actionPivot.position.y = ACTION_PIVOT_HEIGHT;
    this.visual.root.position.y = -ACTION_PIVOT_HEIGHT;
    this.actionPivot.add(this.visual.root);
    this.root.add(this.actionPivot);
    this.contactShadow = this.visual.root.getObjectByName('contact-shadow');
    if (this.contactShadow) {
      this.root.add(this.contactShadow);
      this.contactShadow.scale.setScalar(RACER_SCALE);
      this.contactShadow.position.y = 0.003;
    }
    this.root.name = `kart-${index + 1}-${driverType}`;
    this.root.userData.vehicle = this;
    this.driver = this.visual.driver;
    this.wheels = this.visual.wheels;
    this._fadeMaterials = [];
    const materials = new Map();
    this.root.traverse((object) => {
      if (!object.isMesh) return;
      const ownMaterial = (source) => {
        if (!materials.has(source)) {
          const material = source.clone();
          materials.set(source, material);
          this._fadeMaterials.push({ material, opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite });
        }
        return materials.get(source);
      };
      object.material = Array.isArray(object.material) ? object.material.map(ownMaterial) : ownMaterial(object.material);
    });
    this.driver.setMode(isPlayer ? 'idle' : 'race', 0);
    scene.add(this.root);
    this.setPose(spawn);
  }

  getYaw() { return this.motion.yaw; }
  getPosition() {
    const position = this.body.translation();
    return [position.x, position.y - ARCADE.centerHeight, position.z];
  }
  getVelocity() { return [...this._velocity]; }
  getForwardSpeed() { return this.forwardSpeed; }
  getHorizontalSpeed() { return this.speedMps; }
  setPlayer(player) {
    this.isPlayer = Boolean(player);
    this.root.userData.isPlayer = this.isPlayer;
    this.visual.setPlayer(this.isPlayer);
  }
  setCourseContext(course, progress, previewSpeed = Infinity, speedLimit = ARCADE.maxSpeed) {
    this._courseContext = { course, progress, previewSpeed, speedLimit };
  }

  setActionState(state) {
    const airborne = Boolean(state?.airborne);
    if (this._wasAirborne && !airborne) this._landingSeconds = 0.12;
    this._wasAirborne = airborne;
    this.actionState = state;
  }

  setPose({ position, yaw }) {
    if (!position?.every(Number.isFinite) || !Number.isFinite(yaw)) throw new Error('KartVehicle.setPose requires a finite ground position and yaw');
    const center = { x: position[0], y: position[1] + ARCADE.centerHeight, z: position[2] };
    const rotation = rotationForYaw(yaw);
    this.body.setTranslation(center, true);
    this.body.setNextKinematicTranslation(center);
    this.body.setRotation(rotation, true);
    this.body.setNextKinematicRotation(rotation);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.motion = createArcadeState(yaw);
    this.controls = { throttle: 0, brake: 0, steer: 0 };
    this.stuckSeconds = 0;
    this.steering = 0;
    this.forwardSpeed = 0;
    this.speedMps = 0;
    this._verticalSpeed = 0;
    this._velocity = [0, 0, 0];
    this._lean = 0;
    this._slipYaw = 0;
    this._wasAirborne = false;
    this._landingSeconds = 0;
    this.lastWallImpact = null;
    this._push = null;
    this._yawBounce = null;
    this._bounce = null;
    this._reboundAt = -Infinity;
    this.actionState = null;
    this._lastActionVerticalSpeed = 0;
    this._stepStart = [...position];
    this._plannedCenter = [center.x, center.y, center.z];
    this.poseVersion += 1;
    this.syncVisual(0, false);
  }

  #rotationBlocked(position, yaw, oldYaw) {
    if (Math.abs(yaw - oldYaw) < 1e-7) return false;
    let blocked = false;
    const point = { x: position[0], y: position[1], z: position[2] };
    const rotation = rotationForYaw(yaw);
    const oldRotation = rotationForYaw(oldYaw);
    this.world.intersectionsWithShape(point, rotation, this.shape, (collider) => {
      const contact = collider.contactShape(this.shape, point, rotation, 0);
      if (!contact || Math.abs(contact.normal1.y) > 0.65 || contact.distance > -0.0004 * RACER_SCALE) return true;
      const oldContact = collider.contactShape(this.shape, point, oldRotation, 0);
      if (!oldContact || contact.distance < oldContact.distance - 0.0002 * RACER_SCALE) { blocked = true; return false; }
      return true;
    }, undefined, undefined, this.collider, this.body, isStatic);
    return blocked;
  }

  /** Horizontal overlap of the body box with static colliders (walls), deepest first. */
  #wallOverlap(position, yaw) {
    let deepest = null;
    const point = { x: position[0], y: position[1], z: position[2] };
    this.world.intersectionsWithShape(point, rotationForYaw(yaw), this.shape, (collider) => {
      const contact = collider.contactShape(this.shape, point, rotationForYaw(yaw), 0);
      if (!contact || Math.abs(contact.normal1.y) > 0.65 || contact.distance > -0.0003) return true;
      if (!deepest || contact.distance < deepest.distance) deepest = contact;
      return true;
    }, undefined, undefined, this.collider, this.body, isStatic);
    return deepest;
  }

  /** If the planned box still overlaps a wall, move it out along the wall normal (swept, so no other wall is crossed). */
  #resolveWallOverlap() {
    for (let i = 0; i < 4; i += 1) {
      const contact = this.#wallOverlap(this._plannedCenter, this.motion.yaw);
      if (!contact) return;
      let nx = contact.normal1.x, nz = contact.normal1.z;
      const length = Math.hypot(nx, nz);
      if (length < 1e-6) return;
      nx /= length; nz /= length;
      // normal1 points from the wall towards the box; verify and flip if the box centre is on the other side.
      const depth = -contact.distance + 0.0002;
      const moved = moveAgainstStatics({ world: this.world, shape: this.shape, position: this._plannedCenter,
        yaw: this.motion.yaw, delta: [nx * depth, 0, nz * depth], excludeBody: this.body });
      this._plannedCenter = moved.position;
    }
  }

  #floorAt(position, dt) {
    const context = this._courseContext;
    const sample = context && sampleLocalCourse(context.course, context.progress, position);
    if (sample && sample.distance <= sample.halfWidth + 0.22) {
      this.supported = !this.actionState?.airborne;
      this._verticalSpeed = 0;
      return sample.position[1] + this.#actionHeight();
    }
    const hint = position[1] - this.#actionHeight();
    const ray = new this.RAPIER.Ray({ x: position[0], y: hint + 0.26, z: position[2] }, { x: 0, y: -1, z: 0 });
    const hit = this.world.castRayAndGetNormal(ray, 0.54, true, undefined, undefined, this.collider, this.body, isStatic);
    if (hit && hit.normal.y > 0.65) {
      this.supported = !this.actionState?.airborne;
      this._verticalSpeed = 0;
      return hint + 0.26 - hit.timeOfImpact + this.#actionHeight();
    }
    if (!context) return hint + this.#actionHeight();
    this.supported = false;
    this._verticalSpeed = Math.max(-5, this._verticalSpeed - 9.81 * dt);
    return hint + this._verticalSpeed * dt;
  }

  #actionHeight() { return Number.isFinite(this.actionState?.height) ? Math.max(0, this.actionState.height) : 0; }

  updateVehicle(dt, controls = {}, boostActive = false) {
    const step = motionDt(dt);
    this.controls = {
      throttle: clamp(Number.isFinite(controls.throttle) ? controls.throttle : 0, 0, 1),
      brake: clamp(Number.isFinite(controls.brake) ? controls.brake : 0, 0, 1),
      steer: clamp(Number.isFinite(controls.steer) ? controls.steer : 0, -1, 1),
    };
    this.boostActive = Boolean(boostActive);
    if (!step) return;
    this._worldSeconds += step;
    this._stepDt = step;
    this._stepStart = this.getPosition();
    this._contactCorrection = 0;
    const current = this.body.translation();
    const center = [current.x, current.y, current.z];
    const oldYaw = this.motion.yaw;
    const result = advanceArcadeMotion(this.motion, this.controls, step, {
      boostActive: this.boostActive,
      speedLimit: this._courseContext?.speedLimit,
      previewSpeed: this._courseContext?.previewSpeed,
      aiCatchup: !this.isPlayer,
    });
    this.motion = result.state;
    let bouncePart = 0;
    if (this._yawBounce) {
      this._yawBounce.ttl -= step;
      if (this._yawBounce.ttl <= 0) this._yawBounce = null;
    }
    if (this._yawBounce) {
      const part = Math.sign(this._yawBounce.rate) * Math.min(Math.abs(this._yawBounce.remaining), Math.abs(this._yawBounce.rate) * step);
      this.motion.yaw = wrapAngle(this.motion.yaw + part);
      this._yawBounce.remaining -= part;
      bouncePart = part;
      if (Math.abs(this._yawBounce.remaining) < 1e-9) this._yawBounce = null;
    }
    if (this.#rotationBlocked(center, this.motion.yaw, oldYaw)) {
      // A blocked rebound turn is retried next step (the push-back frees the wall) until it expires.
      if (bouncePart) this._yawBounce = { ...(this._yawBounce ?? { rate: bouncePart / step, ttl: 0.4 }), remaining: (this._yawBounce?.remaining ?? 0) + bouncePart };
      this.motion.yaw = oldYaw;
      this.motion.yawRate = 0;
      const { forward } = vehicleBasis(oldYaw);
      result.delta[0] = forward.x * this.motion.speed * step;
      result.delta[2] = forward.z * this.motion.speed * step;
    }
    if (this._push) {
      const amount = Math.min(this._push.remaining, this._push.rate * step);
      result.delta[0] += this._push.normal[0] * amount;
      result.delta[2] += this._push.normal[2] * amount;
      this._push.remaining -= amount;
      if (this._push.remaining < 1e-9) this._push = null;
    }
    const proposedGround = [center[0] + result.delta[0], center[1] - ARCADE.centerHeight, center[2] + result.delta[2]];
    const floor = this.#floorAt(proposedGround, step);
    const maxRise = Math.hypot(result.delta[0], result.delta[2]) * 0.12 + 0.01;
    const actionVelocity = Number.isFinite(this.actionState?.verticalSpeed) ? this.actionState.verticalSpeed : 0;
    const actionTravel = this.actionState ? Math.max(Math.abs(actionVelocity), Math.abs(this._lastActionVerticalSpeed)) * step + 0.012 : 0;
    result.delta[1] = clamp(floor + ARCADE.centerHeight - center[1], -Math.max(maxRise + actionTravel, Math.abs(this._verticalSpeed) * step), maxRise + actionTravel);
    this._lastActionVerticalSpeed = actionVelocity;
    // Rapier's controller performs repeated casts around simultaneous ground/wall contacts.
    // Its rotation is supplied separately because the body only ever rotates around Y.
    this.body.setRotation(rotationForYaw(this.motion.yaw), true);
    this.world.propagateModifiedBodyPositionsToColliders();
    const swept = moveAgainstStatics({ world: this.world, shape: this.shape,
      position: center, yaw: this.motion.yaw, delta: result.delta, excludeBody: this.body });
    this.controller.computeColliderMovement(this.collider,
      { x: swept.displacement[0], y: swept.displacement[1], z: swept.displacement[2] },
      this.RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | this.RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC | this.RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const movement = this.controller.computedMovement();
    const displacement = [movement.x, movement.y, movement.z];
    const moved = { position: center.map((value, axis) => value + displacement[axis]), displacement, hits: [...swept.hits] };
    for (let i = 0; i < this.controller.numComputedCollisions(); i += 1) moved.hits.push(this.controller.computedCollision(i));
    this._plannedCenter = moved.position;
    if (this.#rotationBlocked(this._plannedCenter, this.motion.yaw, oldYaw)) {
      this.motion.yaw = oldYaw;
      if (bouncePart) this._yawBounce = { ...(this._yawBounce ?? { rate: bouncePart / step, ttl: 0.4 }), remaining: (this._yawBounce?.remaining ?? 0) + bouncePart };
      this.body.setRotation(rotationForYaw(oldYaw), true);
    }
    this.#resolveWallOverlap();
    const { forward } = vehicleBasis(this.motion.yaw);
    const wallHits = moved.hits.filter(hit => Math.abs(hit.normal1?.y ?? 1) < 0.65);
    // Sweep/controller iterations can report the same wall more than once.
    // Use its strongest incidence once per step and retain the last event on clear steps.
    let impact = null;
    for (const hit of wallHits) {
      const n = hit.normal1;
      const length = Math.hypot(n.x, n.y, n.z);
      if (length < 1e-8) continue;
      const normal = [n.x / length, n.y / length, n.z / length];
      const c = clamp(Math.abs(forward.x * normal[0] + forward.z * normal[2]), 0, 1);
      if (!impact || c > impact.c) impact = { c, normal };
    }
    if (impact) {
      this.lastWallImpact = { speedInto: Math.abs(this.motion.speed) * impact.c,
        normal: impact.normal, time: this._worldSeconds };
      // D37.5 wall contact (upstream design): slide along the wall, no tumble, no visual bounce.
      //  glancing (c<0.9): speed *= 1-0.30c^2 and the kart eases parallel to the wall at <=1.2 rad/s (max 0.35 rad per contact)
      //  head-on (c>=0.9 and |v|>2.0 m/s): speed *= 0.35 and a 15 mm knock-back over 0.08 s, heading unchanged
      const before = this.motion.speed;
      const c = impact.c;
      if (c >= WALL_HEADON_COS && Math.abs(before) > WALL_HEADON_SPEED) {
        this.motion.speed *= WALL_HEADON_KEEP;
        this.#startKnockback(impact.normal, before);
      } else {
        this.motion.speed *= 1 - WALL_GLANCE_LOSS * c * c;
        if (c >= WALL_ALIGN_MIN_COS && c < WALL_HEADON_COS && !this._yawBounce) this.#startAlign(impact.normal, before);
      }
      this.reboundCount += 1;
    }
    this.steering = this.motion.steer;
    this.#commitPlanned();
  }

  #awayNormal(normal, speedBefore) {
    const { forward } = vehicleBasis(this.motion.yaw);
    const sign = speedBefore >= 0 ? 1 : -1;
    const d = [forward.x * sign, forward.z * sign];
    let n = [normal[0], normal[2]];
    const length = Math.hypot(n[0], n[1]);
    if (length < 1e-6) return null;
    n = [n[0] / length, n[1] / length];
    if (n[0] * d[0] + n[1] * d[1] > 0) n = [-n[0], -n[1]];
    return { d, n };
  }

  #startAlign(normal, speedBefore) {
    const v = this.#awayNormal(normal, speedBefore);
    if (!v) return;
    const { d, n } = v;
    const dot = d[0] * n[0] + d[1] * n[1];
    const tangent = [d[0] - dot * n[0], d[1] - dot * n[1]];
    if (Math.hypot(tangent[0], tangent[1]) < 1e-4) return;
    const diff = wrapAngle(yawOf(tangent[0], tangent[1]) - yawOf(d[0], d[1]));
    const turn = clamp(diff, -WALL_ALIGN_MAX, WALL_ALIGN_MAX);
    if (Math.abs(turn) < 1e-3) return;
    this._yawBounce = { remaining: turn, rate: Math.sign(turn) * WALL_ALIGN_RATE, ttl: 0.4 };
  }

  #startKnockback(normal, speedBefore) {
    const v = this.#awayNormal(normal, speedBefore);
    if (!v) return;
    this._push = { normal: [v.n[0], 0, v.n[1]], remaining: WALL_KNOCKBACK, rate: WALL_KNOCKBACK / WALL_KNOCKBACK_SECONDS };
  }

  #commitPlanned() {
    const position = this._plannedCenter;
    this.body.setNextKinematicTranslation({ x: position[0], y: position[1], z: position[2] });
    this.body.setNextKinematicRotation(rotationForYaw(this.motion.yaw));
  }
  getPlannedPose() { return { position: [...this._plannedCenter], yaw: this.motion.yaw }; }
  applyContactCorrection(delta) {
    const length = Math.hypot(delta[0], delta[2]);
    const available = Math.max(0, ARCADE.contactCorrection - this._contactCorrection);
    if (!length || !available) return;
    const scale = Math.min(1, available / length);
    const moved = moveAgainstStatics({ world: this.world, shape: this.shape,
      position: this._plannedCenter, yaw: this.motion.yaw, delta: [delta[0] * scale, 0, delta[2] * scale], excludeBody: this.body });
    this._contactCorrection += Math.hypot(moved.displacement[0], moved.displacement[2]);
    this._plannedCenter = moved.position;
    this.motion.speed *= 0.985;
    this.#commitPlanned();
  }

  clampSpeed() {
    const aiLimit = this.isPlayer ? ARCADE.maxSpeed
      : Math.max(ARCADE.maxSpeed, Math.min(ARCADE.aiCatchupMax, this._courseContext?.speedLimit ?? ARCADE.maxSpeed));
    this.motion.speed = clamp(this.motion.speed, -ARCADE.reverseSpeed, this.boostActive ? ARCADE.boostSpeed : aiLimit);
    const current = this.getPosition();
    this._velocity = current.map((value, axis) => (value - this._stepStart[axis]) / this._stepDt);
    const { forward } = vehicleBasis(this.getYaw());
    this.forwardSpeed = this._velocity[0] * forward.x + this._velocity[2] * forward.z;
    this.speedMps = Math.hypot(this._velocity[0], this._velocity[2]);
  }

  setCameraFade(opacity = 1) {
    const fade = clamp(opacity, 0.15, 1);
    if (fade === this._cameraFade) return;
    this._cameraFade = fade;
    for (const entry of this._fadeMaterials) {
      const transparent = fade < 0.999 || entry.transparent;
      if (entry.material.transparent !== transparent) { entry.material.transparent = transparent; entry.material.needsUpdate = true; }
      entry.material.opacity = entry.opacity * fade;
      entry.material.depthWrite = fade < 0.999 ? false : entry.depthWrite;
    }
  }

  syncVisual(dt, enabled = true) {
    const step = motionDt(dt);
    const position = this.getPosition();
    this.root.position.set(...position);
    const speedRatio = clamp(Math.abs(this.motion.speed) / ARCADE.maxSpeed, 0, 1);
    const targetLean = -this.motion.steer * speedRatio * 0.12;
    const targetSlip = -this.motion.steer * speedRatio * 0.10;
    this._lean = THREE.MathUtils.damp(this._lean, targetLean, 10, step);
    this._slipYaw = THREE.MathUtils.damp(this._slipYaw, targetSlip, 10, step);
    this.root.rotation.set(0, this.getYaw(), 0, 'YXZ');
    let bx = 0, bz = 0;
    if (this._bounce) {
      this._bounce.seconds += step;
      const phase = this._bounce.seconds / REBOUND_BOUNCE_SECONDS;
      if (phase >= 1) this._bounce = null;
      else {
        const { forward, right } = vehicleBasis(this.getYaw());
        const lift = Math.sin(Math.PI * phase) * this._bounce.height;
        const [nx, nz] = this._bounce.normal;
        bx = (nx * right.x + nz * right.z) * lift;
        bz = -(nx * forward.x + nz * forward.z) * lift;
      }
    }
    this.actionPivot.position.set(bx, ACTION_PIVOT_HEIGHT + (Number.isFinite(this.actionState?.bounce) ? this.actionState.bounce : 0), bz);
    this.actionPivot.rotation.set(Number.isFinite(this.actionState?.pitch) ? this.actionState.pitch : 0,
      this._slipYaw, (Number.isFinite(this.actionState?.roll) ? this.actionState.roll : 0) + this._lean);
    this.visual.root.scale.set(RACER_SCALE, RACER_SCALE * (1 - 0.1 * clamp(this._landingSeconds / 0.12, 0, 1)), RACER_SCALE);
    this._landingSeconds = Math.max(0, this._landingSeconds - step);
    if (this.contactShadow) {
      this.contactShadow.position.y = 0.003 - this.#actionHeight();
      this.contactShadow.visible = this.#actionHeight() < 0.55;
    }
    this.visual.update(motionDt(dt), { steer: this.controls.steer, speed: this.forwardSpeed / RACER_SCALE, boost: this.boostActive, enabled });
  }
  dispose() {
    this.setCameraFade(1);
    this.scene.remove(this.root);
    this.world.removeCharacterController(this.controller);
    this.world.removeRigidBody(this.body);
    this.visual.dispose();
    for (const { material } of this._fadeMaterials) material.dispose();
  }
}

export { RACER_SCALE, FIXED_STEP, WHEEL_POINTS, WHEEL_RADIUS, SUSPENSION_REST, NORMAL_MAX_SPEED, BOOST_MAX_SPEED, REVERSE_MAX_SPEED };
