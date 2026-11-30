import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCADE, RACER_SCALE, advanceArcadeMotion, carOverlap, courseHalfWidthAhead, courseHalfWidthAt, createArcadeState, heldTurnAmount, sampleLocalCourse, steeringYawCap, yawSpeedScale } from '../src/arcade-motion.js';
import { RaceProgress, courseMetrics, safeRespawnPose } from '../src/race.js';

function drive(state, controls, seconds, options) {
  let current = state;
  const position = [0, 0, 0];
  for (let frame = 0; frame < Math.round(seconds * 60); frame += 1) {
    const result = advanceArcadeMotion(current, controls, 1 / 60, options);
    current = result.state;
    result.delta.forEach((value, axis) => { position[axis] += value; });
  }
  return { state: current, position };
}

test('D37.4 long-press steering: 35% on press, smoothstep to 100% at 0.35s; attack 0.10s, release 0.08s; AI gain is always 1', () => {
  assert.equal(heldTurnAmount(), 1);
  assert.ok(Math.abs(heldTurnAmount(0) - 0.35) < 1e-12);
  assert.ok(Math.abs(heldTurnAmount(0.175) - 0.675) < 1e-12);
  for (const seconds of [0.35, 1, 10, Infinity]) assert.equal(heldTurnAmount(seconds), 1);
  const start = { ...createArcadeState(), speed: 3 };
  const first = advanceArcadeMotion(start, { throttle: 1, steer: 1 }, 1 / 60).state;
  assert.ok(first.steer > 0.1 && first.steer < 0.2, `first=${first.steer}`);
  const settled = drive(start, { throttle: 1, steer: 1 }, 0.6).state;
  assert.equal(settled.steer, 1);
  assert.ok(settled.yaw > 0.5);
  assert.ok(Math.abs(settled.speed - 0.9 * ARCADE.maxSpeed) < 1e-9);
  const early = drive(start, { throttle: 1, steer: 1 }, 0.1).state;
  assert.ok(early.steer < 0.6, `35% start keeps the first 0.1s gentle: ${early.steer}`);
  const attack = advanceArcadeMotion({ ...start, heldDirection: 1, heldSeconds: 1 }, { throttle: 1, steer: 1 }, .1).state;
  assert.equal(attack.steer, 1);
  assert.equal(advanceArcadeMotion(attack, {}, .08).state.steer, 0);
  const ai = advanceArcadeMotion(start, { throttle: 1, steer: 1 }, .1, { aiCatchup: true }).state;
  assert.equal(ai.steer, 1, 'AI steer is not scaled by the hold ramp');
  const releaseThenTurn = advanceArcadeMotion({ ...settled }, { throttle: 1, steer: -1 }, 1 / 60).state;
  assert.equal(releaseThenTurn.heldSeconds, 1 / 60, 'reversing direction restarts the ramp');
});

test('body-frame input follows yaw and is independent of a camera heading', () => {
  const straight = drive(createArcadeState(), { throttle: 1, cameraYaw: Math.PI }, 1);
  assert.ok(Math.abs(straight.position[0]) < 1e-12 && straight.position[2] < -2);
  const rotated = drive(createArcadeState(Math.PI / 2), { throttle: 1, cameraYaw: -Math.PI / 2 }, 1);
  assert.ok(rotated.position[0] < -2 && Math.abs(rotated.position[2]) < 1e-10);
  const withoutCamera = drive(createArcadeState(), { throttle: 1 }, 1);
  assert.deepEqual(straight, withoutCamera);
  assert.ok(drive({ ...createArcadeState(), speed: 3 }, { steer: -1 }, 0.1).state.yaw < 0);
});

test('quick acceleration, coasting, braking to full stop, and reverse obey separate limits', () => {
  const accelerated = drive(createArcadeState(), { throttle: 1 }, 1).state;
  assert.ok(accelerated.speed > 3.7 && accelerated.speed < 4.2);
  const coasted = drive(accelerated, {}, 0.5).state;
  assert.ok(Math.abs(coasted.speed - (accelerated.speed - 0.9)) < 1e-10);
  let state = accelerated;
  let sawZero = false;
  for (let frame = 0; frame < 150; frame += 1) {
    const before = state.speed;
    state = advanceArcadeMotion(state, { brake: 1 }, 1 / 60).state;
    if (state.speed === 0) sawZero = true;
    if (before > 0) assert.ok(state.speed >= 0, 'a braking step cannot immediately become reverse');
  }
  assert.ok(sawZero);
  assert.equal(state.speed, -1.3);
  assert.equal(drive(createArcadeState(), { throttle: 1 }, 10).state.speed, 4.2);
  assert.equal(drive(createArcadeState(), { throttle: 1 }, 10, { boostActive: true }).state.speed, 5.6);
});

test('dt zero, large dt, and bad inputs stay finite and stationary cars cannot spin', () => {
  const initial = createArcadeState(0.4);
  assert.deepEqual(advanceArcadeMotion(initial, { throttle: 1, steer: 1 }, 0), { state: initial, delta: [0, 0, 0] });
  assert.deepEqual(advanceArcadeMotion(initial, { throttle: 1 }, 100), advanceArcadeMotion(initial, { throttle: 1 }, 0.1));
  const bad = advanceArcadeMotion({ yaw: NaN, speed: Infinity }, { throttle: Infinity, steer: NaN }, NaN);
  assert.ok(Object.values(bad.state).every(Number.isFinite));
  assert.equal(drive(createArcadeState(), { steer: 1 }, 2).state.yaw, 0);
});

test('braking preview reduces speed without steering or snapping to a route', () => {
  const start = { ...createArcadeState(0.8), speed: 7 };
  const result = drive(start, { throttle: 1 }, 0.6, { previewSpeed: 2.8 });
  assert.ok(result.state.speed <= 2.81);
  assert.equal(result.state.yaw, start.yaw);
  assert.ok(result.position[0] < 0 && result.position[2] < 0);
});

test('same-lane height and rescue never project to the nearby return lane or alter race progress', () => {
  const points = [[0, 0.1, 0], [0, 0.15, -5], [0, 0.2, -10], [1.02, 0.8, -10], [1.02, 0.75, -5], [1.02, 0.7, 0]];
  const course = { laps: 2, halfWidth: 0.45, points, spawns: Array.from({ length: 4 }, () => ({ position: [0, 0.1, 0], yaw: 0 })) };
  const progress = new RaceProgress(course);
  progress.nextGateIndex = 2;
  progress.lastGateIndex = 1;
  progress.completedLaps = 1;
  progress.progressDistance = progress.metrics.totalLength + 7;
  const before = JSON.stringify(progress);
  const sample = sampleLocalCourse(course, progress, [0.9, 0.7, -7]);
  assert.equal(sample.segmentIndex, 1);
  assert.ok(sample.position[1] < 0.21);
  const pose = safeRespawnPose(course, progress);
  assert.equal(pose.position[0], 0);
  assert.equal(pose.position[1], 0.15);
  assert.equal(pose.gateIndex, 1);
  assert.equal(JSON.stringify(progress), before);
});

test('local ramp height is interpolated and car SAT includes rotated real footprints', () => {
  const course = { points: [[0, 0, 0], [0, 0.08, -1], [0, 0.16, -2], [2, 0, 0]] };
  const sample = sampleLocalCourse(course, { nextGateIndex: 1, metrics: courseMetrics(course) }, [0.1, 2, -0.5]);
  assert.ok(Math.abs(sample.position[1] - 0.04) < 1e-12);
  assert.equal(carOverlap({ position: [0, 0.08, 0], yaw: 0 }, { position: [0.45, 0.08, 0], yaw: 0 }), null);
  const overlap = carOverlap({ position: [0, 0.08, 0], yaw: 0 }, { position: [0.135, 0.08, 0], yaw: Math.PI / 4 });
  assert.ok(overlap.depth > 0 && overlap.depth < ARCADE.halfWidth * 2);
  assert.ok(overlap.normal.every(Number.isFinite));
});

test('scale changes the actual collider while preserving the physical driving limits', () => {
  assert.equal(RACER_SCALE, 0.45);
  assert.equal(ARCADE.visualScale, 0.45);
  assert.deepEqual([ARCADE.halfWidth, ARCADE.halfHeight, ARCADE.halfLength, ARCADE.centerHeight, ARCADE.skin], [0.07875, 0.027, 0.1215, 0.036, 0.0009]);
  assert.equal(ARCADE.contactCorrection, 0.027);
  assert.deepEqual([ARCADE.maxSpeed, ARCADE.boostSpeed, ARCADE.accelerationBase, ARCADE.accelerationTaper], [4.2, 5.6, 5, .45]);
});

test('0 to4.2m/s takes1.0 to1.3 seconds and full steering retains at least90percent of maximum', () => {
  let state = createArcadeState(), frames = 0;
  while (state.speed < ARCADE.maxSpeed && frames < 120) {
    state = advanceArcadeMotion(state, { throttle: 1 }, 1 / 60).state;
    frames++;
  }
  assert.ok(frames / 60 >= 1 && frames / 60 <= 1.3, `time=${frames / 60}`);
  for (const boostActive of [false, true]) {
    const maximum = boostActive ? ARCADE.boostSpeed : ARCADE.maxSpeed;
    const turning = drive({ ...createArcadeState(), speed: maximum }, { throttle: 1, steer: 1 }, 5, { boostActive }).state;
    assert.ok(turning.speed >= .9 * maximum - 1e-12);
    assert.ok(Math.abs(turning.speed - .9 * maximum) < 1e-12);
  }
});

test('yaw cap depends on speed, preserves optional legacy speed context, and reverses correctly', () => {
  assert.equal(steeringYawCap(), 1.5);
  assert.equal(steeringYawCap(0), 1.5);
  assert.equal(steeringYawCap(1.4), 1.5);
  assert.ok(Math.abs(steeringYawCap(2.8) - 1.3) < 1e-12);
  assert.ok(Math.abs(steeringYawCap(4.2) - 1.1) < 1e-12);
  assert.equal(steeringYawCap(99), 1.1);
  assert.ok(Math.abs(steeringYawCap(.4, { speed: 4.2, boost: false }) - 1.1) < 1e-12);
  assert.equal(steeringYawCap(4.2, true), 1.0);
  assert.equal(steeringYawCap(0, { boost: true }), 1.0);
  assert.deepEqual([yawSpeedScale(0), yawSpeedScale(.2), yawSpeedScale(-.4), yawSpeedScale(4)], [0, .5, 1, 1]);
  const rate = speed => advanceArcadeMotion({ ...createArcadeState(), speed, steer: 1, heldDirection: 1, heldSeconds: 1 }, { throttle: 1, steer: 1 }, 1 / 60).state.yawRate;
  assert.ok(rate(1.4) > rate(2.8) && rate(2.8) > rate(4.2));
  assert.ok(advanceArcadeMotion({ ...createArcadeState(), speed: -1, steer: 1 }, { brake: 1, steer: 1 }, 1 / 60).state.yawRate < 0);
});

test('Infinity preview is identical to no preview and never applies a course cap', () => {
  const start = { ...createArcadeState(), speed: ARCADE.maxSpeed };
  assert.deepEqual(drive(start, { throttle: 1 }, 2), drive(start, { throttle: 1 }, 2, { previewSpeed: Infinity }));
  assert.equal(drive(start, { throttle: 1 }, 2, { previewSpeed: Infinity }).state.speed, ARCADE.maxSpeed);
});

test('lane width interpolates along the passed route and anticipates intermediate narrowing', () => {
  const course = { halfWidth: 1.155, points: [[0, 0, 0], [0, 0.1, -5], [0, 0.2, -10], [2, 1, -10], [2, 1, 0]],
    raceTrack: { laneWidths: [2.31, 1.2, 0.85, 2.31, 2.31] } };
  const metrics = courseMetrics(course);
  const progress = { nextGateIndex: 1, metrics };
  const sample = sampleLocalCourse(course, progress, [0.1, 0, -2.5]);
  assert.ok(Math.abs(sample.halfWidth - (2.31 + 1.2) / 4) < 1e-12);
  assert.equal(courseHalfWidthAt(course, 2), 0.425);
  assert.ok(Math.abs(courseHalfWidthAhead(course, sample, metrics, 10) - 0.425) < 1e-12);
  assert.ok(courseHalfWidthAhead(course, sample, metrics, 1) > 0.6);
  const before = JSON.stringify(progress);
  assert.ok(sample.position[1] < 0.1, 'the upper return lane must not supply height or width');
  assert.equal(JSON.stringify(progress), before);
  assert.equal(courseHalfWidthAt({ ...course, raceTrack: undefined }, 0, 0.5), course.halfWidth);
});

test('D37.4 turn limit shrinks with speed: 1.5 rad/s up to 1.4m/s, 1.1 at max, 1.0 while boosting', () => {
  const full = speed => advanceArcadeMotion({ ...createArcadeState(), speed, steer: 1, heldDirection: 1, heldSeconds: 1 }, { throttle: 1, steer: 1 }, 1 / 60).state.yawRate;
  assert.ok(Math.abs(full(1.4) - 1.5) < 0.05);
  assert.ok(full(4.2) < 1.15 && full(4.2) > 1.05);
  assert.ok(full(0.2) < full(1.4), 'low-speed coefficient |v|/0.4 scales the rate below 0.4m/s');
  const boosted = advanceArcadeMotion({ ...createArcadeState(), speed: 5, steer: 1, heldDirection: 1, heldSeconds: 1 }, { throttle: 1, steer: 1 }, 1 / 60, { boostActive: true }).state.yawRate;
  assert.ok(boosted > 0.95 && boosted < 1.02);
});
