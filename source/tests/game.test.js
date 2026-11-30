import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { RaceGame, createRuntimeSpawns, resolveVehicleContacts } from '../src/game.js';
import { KartVehicle } from '../src/vehicle.js';
import { RaceTrack } from '../src/race-track.js';
import { courseMetrics } from '../src/race.js';
import { ARCADE, RACER_SCALE } from '../src/arcade-motion.js';
import { AI_REACTION_DELAYS, laneColumns } from '../src/ai.js';

await RAPIER.init();
const dt = 1 / 60;

function fixture() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.05, 15).setTranslation(0, -0.05, -5), fixed);
  world.step();
  const scene = new THREE.Scene();
  const course = { laps: 2, halfWidth: 0.45, points: [[0, 0, 0], [0, 0, -10], [1.02, 0, -10], [1.02, 0, 2], [0, 0, 2], [0, 0, 1]],
    spawns: Array.from({ length: 4 }, (_, index) => ({ position: [index % 2 ? 0.225 : -0.225, 0, 0.55 + Math.floor(index / 2) * 0.95], yaw: 0 })) };
  const vehicles = course.spawns.map((spawn, index) => new KartVehicle({ RAPIER, world, scene, spawn, index, isPlayer: index === 0 }));
  const track = { collect: false, probes: 0, updates: 0, update() { this.updates += 1; }, tryCollect(position, time) {
    assert.ok(position.every(Number.isFinite) && time > 0);
    this.probes += 1;
    if (!this.collect) return false;
    this.collect = false;
    return true;
  } };
  return { game: new RaceGame({ world, course, vehicles, track, cityRoot: new THREE.Group(), cityMeshes: [] }), world, fixed, track };
}

test('Game grants the selected player charge only when the track reports a real pickup', () => {
  const f = fixture();
  try {
    const game = f.game;
    assert.equal(game.selectDriver('coffee'), true);
    assert.equal(game.player.driverType, 'coffee');
    assert.equal(game.vehicles.filter(v => v.isPlayer).length, 1);
    assert.equal(game.item.available, false);
    game.fixedStep(dt, { phase: 'select' });
    assert.equal(f.track.probes, 0);
    assert.equal(game.useItem(), false);
    game.fixedStep(dt, { phase: 'racing' });
    assert.equal(f.track.probes, 1);
    assert.equal(game.item.available, false);
    f.track.collect = true;
    const events = game.fixedStep(dt, { phase: 'racing' });
    assert.ok(events.some(event => event.type === 'pickup' && event.vehicleIndex === 3));
    assert.equal(game.item.available, true);
    assert.equal(game.useItem(), true);
    const remaining = game.item.boostRemaining;
    const elapsed = game.playerProgress.elapsed;
    const updates = f.track.updates;
    game.fixedStep(0.1, { phase: 'paused', playerControls: { throttle: 1, steer: 1 } });
    assert.equal(game.item.boostRemaining, remaining);
    assert.equal(game.playerProgress.elapsed, elapsed);
    assert.equal(f.track.updates, updates);
    game.item.step(10);
    assert.equal(game.item.available, false);
    game.resetRun();
    assert.equal(game.item.available, false);
    assert.ok(game.vehicles.every((vehicle, index) => Math.abs(vehicle.getPosition()[1] - game.course.spawns[index].position[1]) < 1e-7));
  } finally { f.world.free(); }
});

test('manual recovery fades out before same-lane teleport, preserves passed gates and selected food, then fades in', () => {
  const f = fixture();
  try {
    const game = f.game;
    game.selectDriver('coffee');
    const progress = game.playerProgress;
    progress.nextGateIndex = 2;
    progress.lastGateIndex = 1;
    progress.completedLaps = 1;
    progress.progressDistance = progress.metrics.totalLength + 10;
    game.player.setPose({ position: [1.02, 0, -7], yaw: Math.PI });
    game.player.motion.speed = 7;
    const previous = game.player.getPosition();
    const pose = game.respawnPlayer();
    assert.equal(pose.gateIndex, 1);
    assert.ok(pose.position[0] < 0.01 && pose.position[0] > -0.1);
    assert.equal(pose.position[1], 0);
    assert.deepEqual(game.player.getPosition(), previous);
    const startEvents = game.fixedStep(dt, { phase: 'racing' });
    assert.ok(startEvents.some(event => event.type === 'recover' && event.stage === 'out' && event.duration === 0.18));
    for (let frame = 0; frame < 8; frame += 1) game.fixedStep(dt, { phase: 'racing' });
    assert.ok(game.player.getPosition()[0] > 0.9, 'the vehicle must not teleport before the blackout');
    let inEvent = false;
    for (let frame = 0; frame < 6; frame += 1) inEvent ||= game.fixedStep(dt, { phase: 'racing' }).some(event => event.type === 'recover' && event.stage === 'in');
    assert.ok(inEvent);
    assert.ok(game.player.getPosition().every((value, index) => Math.abs(value - pose.position[index]) < 0.002));
    assert.equal(progress.nextGateIndex, 2);
    assert.equal(progress.lastGateIndex, 1);
    assert.equal(progress.completedLaps, 1);
    assert.equal(game.player.driverType, 'coffee');
    assert.equal(game.playerIndex, 3);
  } finally { f.world.free(); }
});

test('a genuine throttle stall recovers after 2.5s while paused time does not count', () => {
  const f = fixture();
  try {
    for (let index = 1; index < 4; index += 1) f.game.progresses[index].finishedAt = 0;
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, 0.16, 0.04).setTranslation(0, 0.16, -0.8), f.fixed);
    f.world.step();
    let recoveredAt = null;
    for (let frame = 0; frame < 300; frame += 1) {
      const events = f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1 } });
      if (frame === 100) {
        const stuck = f.game.recoveryStates[0].stuck;
        for (let paused = 0; paused < 100; paused += 1) f.game.fixedStep(dt, { phase: 'paused', playerControls: { throttle: 1 } });
        assert.equal(f.game.recoveryStates[0].stuck, stuck);
      }
      if (events.some(event => event.type === 'recover' && event.vehicleIndex === 0 && event.stage === 'out' && event.reason === 'stuck')) { recoveredAt = frame / 60; break; }
    }
    assert.ok(recoveredAt !== null && recoveredAt >= 2.5 && recoveredAt < 5, JSON.stringify({ recoveredAt, position: f.game.player.getPosition(), speed: f.game.player.speedMps, recovery: f.game.recoveryStates[0] }));
  } finally { f.world.free(); }
});

test('a genuine fall returns to the last passed lane at floor height without awarding gates', () => {
  const f = fixture();
  try {
    f.game.selectDriver('coffee');
    for (let index = 0; index < 3; index += 1) f.game.progresses[index].finishedAt = 0;
    const progress = f.game.playerProgress;
    progress.nextGateIndex = 2;
    progress.lastGateIndex = 1;
    progress.completedLaps = 1;
    f.game.player.setPose({ position: [0, -2, -10], yaw: 0 });
    const recoveries = [];
    for (let frame = 0; frame < 65; frame += 1) recoveries.push(...f.game.fixedStep(dt, { phase: 'racing' }).filter(event => event.type === 'recover' && event.vehicleIndex === 3));
    assert.deepEqual(recoveries.map(event => event.stage), ['out', 'in']);
    assert.ok(recoveries.every(event => event.reason === 'offcourse'));
    assert.ok(Math.abs(f.game.player.getPosition()[1]) < 0.002);
    assert.ok(Math.abs(f.game.player.getPosition()[0]) < 0.02);
    assert.equal(progress.lastGateIndex, 1);
    assert.equal(progress.nextGateIndex, 2);
    assert.equal(progress.completedLaps, 1);
    assert.equal(f.game.player.driverType, 'coffee');
  } finally { f.world.free(); }
});

test('retry resets the actual coffee pickup clock and availability as well as the player charge', () => {
  const f = fixture();
  let track;
  try {
    const course = f.game.course;
    const metrics = courseMetrics(course);
    course.raceTrack = { schemaVersion: 1, arcDistances: metrics.cumulative,
      leftBoundary: course.points.map((p, index) => [p[0] + metrics.tangents[index][2] * 0.45, p[1], p[2] - metrics.tangents[index][0] * 0.45]),
      rightBoundary: course.points.map((p, index) => [p[0] - metrics.tangents[index][2] * 0.45, p[1], p[2] + metrics.tangents[index][0] * 0.45]),
      curvatures: course.points.map(() => 0), sourceGround: course.points.map(() => [0, 0, 0]),
      barrier: { insideWidth: 0.06, insideHeight: 0.15, outsideWidth: 0.08, outsideHeight: 0.16 },
      pickups: [{ id: 'retry-cup', position: [...f.game.runtimeSpawns[0].position], kind: 'cup', radiusM: 0.2, respawnSeconds: 6 }] };
    track = new RaceTrack({ scene: new THREE.Scene(), RAPIER, world: f.world, course });
    f.game.track = track;
    f.game.worldSeconds = 2;
    assert.equal(track.tryCollect(f.game.player.getPosition(), 2), true);
    assert.equal(track.pickups[0].available, false);
    assert.equal(track.pickups[0].readyAt, 8);
    assert.equal(track.tryCollect(f.game.player.getPosition(), 2.1), false);
    f.game.item.grant();
    f.game.resetRun();
    assert.equal(f.game.worldSeconds, 0);
    assert.equal(track.clock, 0);
    assert.equal(track.pickups[0].available, true);
    assert.equal(track.pickups[0].readyAt, 0);
    assert.equal(f.game.item.available, false);
    assert.equal(track.tryCollect(f.game.player.getPosition(), 0), true);
  } finally { track?.dispose(); f.world.free(); }
});

test('runtime grid places157.5mm cars four abreast600mm behind the start without changing course data', () => {
  const f = fixture();
  try {
    const before = JSON.stringify(f.game.course);
    const grid = createRuntimeSpawns(f.game.course);
    assert.ok(grid.every((spawn, index) => Math.abs(spawn.position[0] - [-0.315, -0.10485, 0.10485, 0.315][index]) < 1e-12));
    assert.ok(grid.every(spawn => spawn.position[2] === 0.6 && spawn.position[1] === 0 && spawn.yaw === 0));
    assert.equal(JSON.stringify(f.game.course), before);
    for (const vehicle of f.game.vehicles) {
      vehicle.root.updateMatrixWorld(true);
      const tyres = new THREE.Box3().setFromObject(vehicle.wheels[0]).union(new THREE.Box3().setFromObject(vehicle.wheels[1]));
      assert.ok(Math.abs(tyres.max.x - tyres.min.x - 0.1575) < 0.0001);
      assert.equal(vehicle.visual.root.scale.x, 0.45);
      assert.equal(vehicle.root.userData.dimensions.width, 0.1575);
      assert.equal(vehicle.root.userData.dimensions.length, 0.243);
      assert.ok(Math.abs(vehicle.body.translation().y - 0.036) < 1e-7);
    }
    for (const type of ['coffee', 'croissant', 'baguette', 'macaron']) {
      f.game.selectDriver(type);
      f.game.resetRun();
      f.game.vehicles.forEach((v, index) => assert.ok(v.getPosition().every((value, axis) => Math.abs(value - grid[index].position[axis]) < 1e-7)));
    }
    for (let a = 0; a < 4; a += 1) for (let b = a + 1; b < 4; b += 1) {
      const contact = f.game.vehicles[a].collider.contactCollider(f.game.vehicles[b].collider, 0.1);
      assert.ok(!contact || contact.distance >= 0.0521);
    }
  } finally { f.world.free(); }
});

test('four actual colliders fit minimum through broad local lane widths with no static contact', () => {
  const f = fixture();
  try {
    f.game.course.raceTrack = { laneWidths: f.game.course.points.map(() => 1.2) };
    for (const width of [0.85, 0.9, 1.2, 2.31]) {
      f.game.course.raceTrack.laneWidths = f.game.course.points.map(() => width);
      const grid = createRuntimeSpawns(f.game.course);
      const walls = [-1, 1].map(side => f.world.createCollider(RAPIER.ColliderDesc.cuboid(0.04, 0.3, 0.6)
        .setTranslation(side * (width * 0.5 + 0.04), 0.3, 0.6), f.fixed));
      f.game.vehicles.forEach((vehicle, index) => {
        vehicle.setPose(grid[index]);
        assert.ok(Math.abs(grid[index].position[0] - laneColumns(width * 0.5)[index]) < 1e-12);
        assert.ok(Math.abs(grid[index].position[0]) + ARCADE.halfWidth < width * 0.5);
      });
      f.world.propagateModifiedBodyPositionsToColliders();
      for (let a = 0; a < 4; a += 1) {
        for (const wall of walls) assert.equal(wall.contactCollider(f.game.vehicles[a].collider, 0), null);
        for (let b = a + 1; b < 4; b += 1) assert.equal(f.game.vehicles[a].collider.contactCollider(f.game.vehicles[b].collider, 0), null);
      }
      for (const wall of walls) f.world.removeCollider(wall, false);
    }
  } finally { f.world.free(); }
});

test('native AI reaction delays retain elapsed race time and do not inject a pose', () => {
  const f = fixture();
  try {
    const start = f.game.vehicles.map(v => v.getPosition());
    for (let frame = 0; frame < 8; frame += 1) f.game.fixedStep(dt, { phase: 'racing' });
    for (let index = 1; index < 4; index += 1) {
      assert.deepEqual(f.game.vehicles[index].controls, { throttle: 0, brake: 0, steer: 0 });
      assert.ok(f.game.vehicles[index].getPosition().every((value, axis) => Math.abs(value - start[index][axis]) < 1e-7));
      assert.ok(f.game.progresses[index].elapsed < AI_REACTION_DELAYS[index - 1]);
    }
    for (let frame = 0; frame < 4; frame += 1) f.game.fixedStep(dt, { phase: 'racing' });
    assert.ok(f.game.vehicles[1].getPosition()[2] < start[1][2] - 0.005);
    assert.equal(f.game.vehicles[2].controls.throttle, 0);
    assert.equal(f.game.vehicles[3].controls.throttle, 0);
    for (let frame = 0; frame < 9; frame += 1) f.game.fixedStep(dt, { phase: 'racing' });
    assert.ok(f.game.vehicles[2].controls.throttle > 0);
    assert.equal(f.game.vehicles[3].controls.throttle, 0);
    for (let frame = 0; frame < 9; frame += 1) f.game.fixedStep(dt, { phase: 'racing' });
    assert.ok(f.game.vehicles[3].controls.throttle > 0);
  } finally { f.world.free(); }
});

test('Game action adapter forwards presses/events, freezes pause, clears reset and rejects a midair manual teleport', () => {
  const f = fixture();
  try {
    let steps = 0, resets = 0, pressed = false;
    const state = { height: 0.2, verticalSpeed: 2, airborne: true, roll: Math.PI, pitch: 0, bounce: 0, boostRemaining: 0 };
    f.game.actionSystem = {
      reset() { resets += 1; state.height = 0; state.airborne = false; state.roll = 0; },
      step(dt, context) { steps += 1; pressed = context.actionPressed; assert.equal(context.progresses, f.game.progresses); return [{ type: 'jump', vehicleIndex: 0 }]; },
      getState(index) { return index === 0 ? state : null; }, onContact() {},
    };
    const events = f.game.fixedStep(dt, { phase: 'racing', playerAction: true });
    assert.equal(pressed, true);
    assert.ok(events.some(event => event.type === 'jump'));
    assert.equal(f.game.player.actionState, state);
    assert.ok(f.game.player.getPosition()[1] > 0.04);
    assert.equal(f.game.respawnPlayer(), null);
    const position = f.game.player.getPosition();
    f.game.fixedStep(0.1, { phase: 'paused', playerAction: true });
    assert.equal(steps, 1);
    assert.deepEqual(f.game.player.getPosition(), position);
    f.game.resetRun();
    assert.equal(resets, 1);
    assert.equal(f.game.player.actionState, null);
    assert.ok(Math.abs(f.game.player.getPosition()[1]) < 1e-7);
    assert.equal(f.game.player.actionPivot.rotation.z, 0);
    assert.equal(f.game.playerProgress.nextGateIndex, 1);
  } finally { f.world.free(); }
});

test('car contact notifies the action system once per pair despite two separation passes', () => {
  const f = fixture();
  try {
    const contacts = [];
    f.game.actionSystem = { reset() {}, step() { return []; }, getState() { return null; },
      onContact(a, b, overlap) { contacts.push({ a: a.index, b: b.index, depth: overlap.depth }); } };
    f.game.vehicles[1].setPose({ position: [-0.195, 0, 0.6], yaw: 0 });
    f.game.fixedStep(dt, { phase: 'select' });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].a, 0);
    assert.equal(contacts[0].b, 1);
    assert.ok(contacts[0].depth > 0.03);
  } finally { f.world.free(); }
});

test('player context disables curve preview and follows normal/boost maxima; AI preview uses its own cap', () => {
  const f = fixture();
  try {
    f.game.course.targetSpeeds = f.game.course.points.map(() => 1.4);
    f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1 } });
    assert.equal(f.game.player._courseContext.previewSpeed, Infinity);
    assert.equal(f.game.player._courseContext.speedLimit, ARCADE.maxSpeed);
    f.game.item.grant(); f.game.useItem();
    f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1 } });
    assert.equal(f.game.player._courseContext.previewSpeed, Infinity);
    assert.equal(f.game.player._courseContext.speedLimit, ARCADE.boostSpeed);
    for (let index = 1; index < 4; index += 1) {
      const context = f.game.vehicles[index]._courseContext;
      assert.equal(context.speedLimit, f.game.aiStates[index].speedCap);
      assert.ok(context.previewSpeed <= context.speedLimit);
    }
  } finally { f.world.free(); }
});

test('tumbling blocks every car input and the0.15s recovery grace halves all inputs', () => {
  const f = fixture();
  try {
    const states = f.game.vehicles.map(() => ({ tumbleRemaining: .6, tumbleRecoveryRemaining: 0 }));
    f.game.actionSystem = { step() { return []; }, getState(index) { return states[index]; }, onContact() {} };
    f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1, brake: .4, steer: -1 } });
    for (const car of f.game.vehicles) assert.deepEqual(car.controls, { throttle: 0, brake: 0, steer: 0 });
    states[0].tumbleRemaining = 0; states[0].tumbleRecoveryRemaining = .15;
    f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1, brake: .4, steer: -1 } });
    assert.deepEqual(f.game.player.controls, { throttle: .5, brake: .2, steer: -.5 });
    states[0].tumbleRecoveryRemaining = 0;
    f.game.fixedStep(dt, { phase: 'racing', playerControls: { throttle: 1, brake: .4, steer: -1 } });
    assert.deepEqual(f.game.player.controls, { throttle: 1, brake: .4, steer: -1 });
  } finally { f.world.free(); }
});

test('wall adapter forwards each timestamp once, tolerates absent impacts and resets its deduplication', () => {
  const f = fixture();
  try {
    const impacts = [];
    f.game.actionSystem = { reset() {}, step() { return []; }, getState() { return null; }, onContact() {},
      onWallImpact(vehicle, impact) { impacts.push({ index: vehicle.index, ...impact }); } };
    const car = f.game.player;
    car.lastWallImpact = { speedInto: 2.2, normal: [1, 0, 0], time: 1 };
    // Isolate notification routing from A's movement implementation.
    car.updateVehicle = function(step, controls) { this.controls = { ...controls }; };
    f.game.fixedStep(dt, { phase: 'racing' }); f.game.fixedStep(dt, { phase: 'racing' });
    assert.equal(impacts.length, 1);
    car.lastWallImpact = { ...car.lastWallImpact, time: 2 };
    f.game.fixedStep(dt, { phase: 'racing' }); assert.equal(impacts.length, 2);
    f.game.resetRun();
    car.lastWallImpact = { speedInto: 3, normal: [1, 0, 0], time: 2 };
    f.game.fixedStep(dt, { phase: 'racing' }); assert.equal(impacts.length, 3);
  } finally { f.world.free(); }
});

test('AI requests a hop for a nearby unavoidable feature and never collects the player coffee', () => {
  const f = fixture();
  try {
    const requested = [];
    f.game.actionSystem = { step() { return []; }, getState() { return null; }, onContact() {},
      bumps: [{ s: .5, offset: 0, width: 2, kind: 'bump' }], requestHop(index) { requested.push(index); } };
    f.game.progresses.forEach(progress => { progress.elapsed = 1; });
    f.game.fixedStep(dt, { phase: 'racing' });
    assert.deepEqual(requested, [1, 2, 3]);
    assert.equal(f.track.probes, 1);
  } finally { f.world.free(); }
});

test('car contact slows both cars x0.92 once per pair per step and caps the push at 0.05*scale', () => {
  const fake = (x, z, speed) => { const car = { motion: { speed }, corrections: [], getPlannedPose() { return { position: [x, 0, z], yaw: 0 }; },
    applyContactCorrection(c) { this.corrections.push(c); } }; return car; };
  const a = fake(0, 0, 3), b = fake(0.02, 0, 2), c = fake(5, 5, 4);
  let notified = 0;
  resolveVehicleContacts([a, b, c], () => { notified += 1; });
  assert.equal(notified, 1);
  assert.ok(Math.abs(a.motion.speed - 3 * 0.92) < 1e-12 && Math.abs(b.motion.speed - 2 * 0.92) < 1e-12, 'x0.92 once, not once per pass');
  assert.equal(c.motion.speed, 4, 'a non-touching car is untouched');
  const cap = 0.05 * RACER_SCALE;
  for (const correction of [...a.corrections, ...b.corrections]) assert.ok(Math.hypot(...correction) <= cap + 1e-12);
  // A deep overlap saturates the corrector at the new cap (0.05*scale, not the old 0.03*scale).
  assert.ok(Math.max(...a.corrections.map(v => Math.hypot(...v))) > 0.03 * RACER_SCALE);
});

test('AI plans around a moving box where it will be on arrival and 0.3s later (D37.2)', () => {
  const f = fixture();
  try {
    const seen = [];
    f.game.actionSystem = { clock: 0.4, step() { return []; }, getState() { return null; }, onContact() {},
      movers: [{ s: 3, offset: 0, width: 0.22, kind: 'obstacle' }], moverOffset(m, t) { seen.push(t); return 0.3 * Math.sin(t); }, obstacles: [], bumps: [], ramps: [] };
    f.game.progresses.forEach(progress => { progress.elapsed = 1; });
    f.game.fixedStep(dt, { phase: 'racing' });
    // Karts start at rest, so arrival time = along/0.8 (capped at 3s); each mover is sampled at arrival and +0.3s.
    assert.ok(seen.length >= 2 && seen.length % 2 === 0, `sampled ${seen}`);
    for (let i = 0; i < seen.length; i += 2) {
      assert.ok(seen[i] >= 0.4 - 1e-9 && seen[i] <= 0.4 + 3 + 1e-9, `arrival ${seen[i]}`);
      assert.ok(Math.abs(seen[i + 1] - seen[i] - 0.3) < 1e-9, `pair ${seen[i]},${seen[i + 1]}`);
    }
  } finally { f.world.free(); }
});
