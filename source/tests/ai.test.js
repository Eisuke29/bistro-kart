import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_PACK_SLOTS, AI_FINAL_SPEEDS, packSpeedCap, AI_SPEED_CAP, AI_COLUMN_PERIOD, AI_DECISION_INTERVAL, AI_LATERAL_SPEED, AI_REACTION_DELAYS, AI_SIDE_CLEARANCE, AI_SPEED_FACTORS, AI_SPEEDS, LANE_COLUMNS, adaptiveSpeedCap, advanceAIPlan, aiLookahead, aiPreferredSide, columnIsSafe, controlsForSpeed, createAIState, curvatureSpeed, curveSpeedProfile, laneColumns, purePursuitSteer, speedWithBrakingPreview } from '../src/ai.js';
import { ARCADE, steeringYawCap } from '../src/arcade-motion.js';
import { courseMetrics, validateCourse } from '../src/race.js';

const course = {
  name: 'preview', laps: 2, halfWidth: 0.45,
  points: [[0, 0, 0], [0, 0, -10], [0, 0, -20], [0, 0, -50], [10, 0, -50], [10, 0, 0]],
  targetSpeeds: [7, 7, 2, 7, 7, 7],
  spawns: Array.from({ length: 4 }, () => ({ position: [0, 0, 0], yaw: 0 })),
};

test('curvatureSpeed solves v*kappa = 0.85*yawCap(v) and is unlimited on straights', () => {
  assert.equal(curvatureSpeed(0), Infinity);
  assert.equal(curvatureSpeed(9e-4), Infinity);
  for (const kappa of [0.3, 0.5, 0.84]) {
    const v = curvatureSpeed(kappa);
    assert.ok(Math.abs(v * kappa - 0.85 * steeringYawCap(undefined, { speed: v, boost: false })) < 1e-6);
  }
  assert.ok(curvatureSpeed(0.84) < curvatureSpeed(0.5));
  assert.ok(Math.abs(curvatureSpeed(0.1) - 0.85 * ARCADE.yawRateHigh / 0.1) < 1e-6);
});

const arc = (kappa, count = 400, step = 0.35) => {
  // Straight run, then a constant-curvature arc, evenly spaced.
  const points = [];
  let x = 0, z = 0, yaw = 0;
  for (let i = 0; i < count; i += 1) {
    points.push([x, 0, z]);
    if (i >= 200 && i < 260) yaw += kappa * step;
    x += Math.sin(yaw) * step; z -= Math.cos(yaw) * step;
  }
  return { ...course, points, targetSpeeds: undefined, raceTrack: { curvatures: points.map((_, i) => (i >= 200 && i < 260 ? kappa : 0)) } };
};

test('AI curve preview uses curvature, 6 m/s2 braking over 12 m, and ignores targetSpeeds', () => {
  const bend = { ...arc(0.6), targetSpeeds: Array(400).fill(1.4) };
  const metrics = courseMetrics({ ...bend, points: bend.points.slice(0, 399) });
  const at = (gate, back = 0) => speedWithBrakingPreview(bend, { nextGateIndex: gate, metrics }, bend.points[gate - 1]);
  const vCurve = curvatureSpeed(0.6);
  assert.ok(vCurve < ARCADE.maxSpeed && vCurve > 1.6);
  assert.equal(at(100), ARCADE.maxSpeed);
  assert.ok(Math.abs(at(230) - vCurve) < 1e-6);
  assert.ok(Math.abs(at(198) - Math.min(ARCADE.maxSpeed, Math.sqrt(vCurve ** 2 + 2 * 6 * 0.35 * 2))) < 0.2);
  assert.equal(at(150), ARCADE.maxSpeed, 'beyond 12m nothing is previewed');
  assert.ok(at(198) < ARCADE.maxSpeed);
});

test('AI curve preview clamps to the 1.6 floor and the supplied cap', () => {
  const tight = arc(0.84);
  const metrics = courseMetrics({ ...tight, points: tight.points.slice(0, 399) });
  assert.ok(speedWithBrakingPreview(tight, { nextGateIndex: 230, metrics }, tight.points[229], 12, 4) <= 4);
  assert.ok(speedWithBrakingPreview(tight, { nextGateIndex: 230, metrics }, tight.points[229], 12, 1.0) >= 1.0);
  assert.equal(speedWithBrakingPreview(tight, { nextGateIndex: 230, metrics }, tight.points[229], 12, 8) >= 1.6, true);
});

test('curvature smoothing takes the +-0.6m maximum and falls back to a 3-point circle', () => {
  const noKappa = { ...arc(0.5), raceTrack: undefined };
  const profile = curveSpeedProfile(noKappa);
  assert.equal(profile[100], Infinity);
  assert.ok(Number.isFinite(profile[230]));
  const spike = { ...arc(0), raceTrack: { curvatures: Array(400).fill(0).map((_, i) => (i === 100 ? 0.5 : 0)) } };
  const p = curveSpeedProfile(spike);
  assert.ok(Number.isFinite(p[99]) && Number.isFinite(p[101]) && p[98] === Infinity && p[102] === Infinity);
  assert.equal(p[96], Infinity);
});

test('AI preview with a straight course returns the supplied maximum', () => {
  const straight = { ...course, targetSpeeds: [7, 7, 7, 7, 7, 7] };
  assert.equal(speedWithBrakingPreview(straight, { nextGateIndex: 1, metrics: courseMetrics(straight) }, [0, 0, 0], 12, ARCADE.maxSpeed), ARCADE.maxSpeed);
});

test('AI speed controls accelerate below and brake above the target', () => {
  assert.ok(controlsForSpeed(1, 5).throttle > 0);
  assert.equal(controlsForSpeed(1, 5).brake, 0);
  assert.ok(controlsForSpeed(8, 3).brake > 0);
  assert.equal(controlsForSpeed(8, 3).throttle, 0);
  assert.deepEqual(controlsForSpeed(NaN, 3), { throttle: 0, brake: 0 });
});

test('AI steering uses the speed-dependent cap without a held-turn ramp and keeps bounded lookahead', () => {
  const target = [-0.1, 0, -1.5];
  const initial = purePursuitSteer(0, [0, 0, 0], target, 2.8, { heldSeconds: 0 });
  const held = purePursuitSteer(0, [0, 0, 0], target, 2.8, { heldSeconds: 0.4 });
  assert.equal(initial, held);
  assert.ok(held > 0);
  const expected = (2 * 2.8 * 0.1 / (0.1 ** 2 + 1.5 ** 2)) / steeringYawCap(0, { speed: 2.8 });
  assert.ok(Math.abs(held - expected) < 1e-12);
  assert.equal(aiLookahead(0), 0.6);
  assert.equal(aiLookahead(20), 2.1);
  assert.equal(aiPreferredSide(2), aiPreferredSide(2));
});

test('target speeds remain optional and reject invalid entries', () => {
  assert.equal(validateCourse(course), course);
  assert.throws(() => validateCourse({ ...course, targetSpeeds: [3] }), /targetSpeeds/);
  assert.throws(() => validateCourse({ ...course, targetSpeeds: [3, 3, 3, 3, NaN, 3] }), /targetSpeeds/);
  const { targetSpeeds, ...legacy } = course;
  assert.equal(validateCourse(legacy), legacy);
  assert.equal(speedWithBrakingPreview(legacy, { nextGateIndex: 1, metrics: courseMetrics(legacy) }, [0, 0, 0]), ARCADE.maxSpeed);
});

test('D37 pack caps use exact factors, a 1.5m deadband, 6m range and 0.6s response', () => {
  assert.deepEqual(AI_SPEED_FACTORS, [.80, .84, .88]);
  assert.deepEqual(AI_SPEEDS, AI_SPEED_FACTORS.map(factor => factor * ARCADE.maxSpeed));
  assert.deepEqual(AI_REACTION_DELAYS, [.15, .30, .45]);
  for (const gap of [-1.5, 0, 1.5]) assert.equal(adaptiveSpeedCap(4, gap), 4);
  assert.ok(Math.abs(adaptiveSpeedCap(4, 4.5) - 4 * (1 - .40 * .6)) < 1e-12);
  assert.ok(Math.abs(adaptiveSpeedCap(3.5, -4.5) - 3.5 * (1 + .20 * .6)) < 1e-12);
  assert.ok(Math.abs(adaptiveSpeedCap(4, 100) - 4 * .60) < 1e-12);
  assert.ok(Math.abs(adaptiveSpeedCap(4, -100) - 4.4) < 1e-12);
  assert.equal(adaptiveSpeedCap(4.2, -100), 4.4, 'absolute cap 4.4');
  assert.equal(adaptiveSpeedCap(10, 0), 4.4);
  assert.equal(AI_SPEED_CAP, 4.4);
  assert.deepEqual(AI_SPEEDS.map(v => +(v / ARCADE.maxSpeed).toFixed(6)), [.80, .84, .88]);
  const initial = createAIState(1, 0);
  const next = advanceAIPlan(initial, { index: 1, aiIndex: 0, elapsed: 2, signedGap: 7.5, dt: 0.1 });
  assert.ok(Math.abs(next.speedCap - (initial.speedCap + (initial.speedCap * .60 - initial.speedCap) * (1 - Math.exp(-.1 / .4)))) < 1e-12);
  assert.equal(initial.speedCap, AI_SPEEDS[0], 'planning must not mutate the prior state or a vehicle pose');
});

test('reaction delays leave AI controls inactive and initial columns persist', () => {
  for (let aiIndex = 0; aiIndex < 3; aiIndex += 1) {
    const initial = createAIState(aiIndex + 1, aiIndex);
    const before = advanceAIPlan(initial, { index: aiIndex + 1, aiIndex, elapsed: AI_REACTION_DELAYS[aiIndex] - 0.01, signedGap: 0, dt: 1 / 60 });
    const after = advanceAIPlan(initial, { index: aiIndex + 1, aiIndex, elapsed: AI_REACTION_DELAYS[aiIndex], signedGap: 0, dt: 1 / 60 });
    assert.equal(before.reacting, true);
    assert.equal(after.reacting, false);
    assert.equal(before.side, LANE_COLUMNS[aiIndex + 1]);
  }
});

test('safe adjacent columns exclude occupied sides and move at most550mm/s without rapid reversals', () => {
  assert.equal(columnIsSafe(-1, []), false);
  assert.equal(columnIsSafe(4, []), false);
  assert.equal(columnIsSafe(2, [{ along: -0.4, lateral: 0.105 }]), false);
  const initial = createAIState(1, 0);
  const traffic = [{ along: 0.8, lateral: -0.105 }, { along: 0.1, lateral: 0.105 }];
  const next = advanceAIPlan(initial, { index: 1, aiIndex: 0, elapsed: 2, signedGap: 0, traffic, dt: 0.1 });
  assert.equal(next.column, 0, 'the right adjacent column is occupied, so pass left');
  assert.ok(Math.abs(next.side - initial.side) <= 0.05500001);
  const still = advanceAIPlan(next, { index: 1, aiIndex: 0, elapsed: 2.5, signedGap: 0, traffic: [], dt: 0.1 });
  assert.equal(still.column, next.column);
});

test('deterministic3.5-second desires vary columns with at least1.2s between ordinary decisions', () => {
  assert.equal(AI_COLUMN_PERIOD, 3.5);
  assert.equal(AI_DECISION_INTERVAL, 1.2);
  const run = () => {
    let state = createAIState(2, 1);
    const columns = [state.column];
    for (let frame = 0; frame < 20 * 60; frame += 1) {
      const next = advanceAIPlan(state, { index: 2, aiIndex: 1, elapsed: frame / 60, signedGap: 0, dt: 1 / 60 });
      assert.ok(Math.abs(next.side - state.side) <= AI_LATERAL_SPEED / 60 + 1e-12);
      if (next.column !== state.column) {
        assert.equal(Math.abs(next.column - state.column), 1);
        assert.ok(next.lastDecision - state.lastDecision >= 1.2 - 1e-9);
        columns.push(next.column);
      }
      state = next;
    }
    return columns;
  };
  const columns = run();
  assert.ok(new Set(columns).size >= 3);
  assert.deepEqual(columns, run());
});

test('local-width columns retain four positions and safely converge as the lane narrows', () => {
  assert.equal(AI_SIDE_CLEARANCE, 0.171);
  assert.equal(AI_LATERAL_SPEED, 0.55);
  for (const width of [0.85, 0.9, 1.2, 2.31]) {
    const columns = laneColumns(width * 0.5);
    assert.deepEqual(columns, [-0.7, -0.233, 0.233, 0.7].map(factor => factor * width * 0.5));
    assert.equal(columnIsSafe(3, [{ along: 0.2, lateral: columns[3] + 0.1709 }], width * 0.5), false);
    assert.equal(columnIsSafe(3, [{ along: 0.2, lateral: columns[3] + 0.1711 }], width * 0.5), true);
  }
  let state = createAIState(3, 2, 2.31 * 0.5);
  state.nextSequenceAt = Infinity;
  for (let frame = 0; frame < 180; frame += 1) {
    const next = advanceAIPlan(state, { index: 3, aiIndex: 2, elapsed: 2 + frame / 60, signedGap: 0, halfWidth: 0.425, dt: 1 / 60 });
    assert.equal(next.column, 3);
    assert.ok(Math.abs(next.side - state.side) <= 0.55 / 60 + 1e-12);
    state = next;
  }
  assert.ok(Math.abs(state.side - 0.7 * 0.425) < 1e-12);
});

test('an obstacle forces the nearest safe column before the decision interval expires', () => {
  const initial = { ...createAIState(1, 0, .6), lastDecision: 2 };
  const next = advanceAIPlan(initial, { index: 1, aiIndex: 0, elapsed: 2.01, signedGap: 0, halfWidth: .6, dt: .1,
    obstacles: [{ along: 2.5, lateral: initial.side, halfWidth: .11, kind: 'obstacle' }] });
  assert.equal(next.column, 2);
  assert.equal(next.avoidingObstacle, true);
  assert.equal(next.obstacleAvoidances, 1);
  assert.ok(Math.abs(next.side - initial.side - .055) < 1e-12);
  const outside = advanceAIPlan(initial, { index: 1, aiIndex: 0, elapsed: 2.01, signedGap: 0, halfWidth: .6, dt: .1,
    obstacles: [{ along: 2.50001, lateral: initial.side, halfWidth: .11, kind: 'obstacle' }] });
  assert.equal(outside.column, initial.column);
});

test('AI0 and AI2 prefer the nearest ramp column within12m; AI1 retains its ordinary desire', () => {
  for (const aiIndex of [0, 1, 2]) {
    const initial = createAIState(1, aiIndex, .6);
    const next = advanceAIPlan(initial, { index: 1, aiIndex, elapsed: 1, signedGap: 0, dt: .1, halfWidth: .6,
      ramps: [{ along: 12, lateral: .42, halfWidth: .21, kind: 'ramp' }] });
    assert.equal(next.desiredColumn, aiIndex === 1 ? 1 : 3);
  }
});

test('an unavoidable bump or obstacle within0.9m requests a hop without injecting a pose', () => {
  for (const kind of ['bump', 'obstacle']) {
    const initial = createAIState(1, 0);
    const next = advanceAIPlan(initial, { index: 1, aiIndex: 0, elapsed: 1, signedGap: 0, dt: .1,
      obstacles: [{ along: .9, lateral: 0, halfWidth: 1, kind }] });
    assert.equal(next.hopNeeded, true);
    assert.equal(next.column, initial.column);
    assert.equal('position' in next, false);
  }
});

test('side limit keeps the lane wish off a narrowing wall', () => {
  const state = { ...createAIState(3, 2, 0.43), side: 0.7 * 0.43 };
  const next = advanceAIPlan(state, { index: 3, aiIndex: 2, elapsed: 1, signedGap: 0, halfWidth: 0.43, sideLimit: 0.26, dt: 0.1 });
  assert.ok(next.side < 0.7 * 0.43 && next.side >= 0.26 - 1e-12);
  const free = advanceAIPlan(state, { index: 3, aiIndex: 2, elapsed: 1, signedGap: 0, halfWidth: 0.43, dt: 0.1 });
  assert.ok(Math.abs(free.side - 0.7 * 0.43) < 1e-9);
});

test('obstacle avoidance passes on the car side and never sweeps through the box', () => {
  const columns = laneColumns(0.9);
  // Car in column 2 (+0.21), box at +0.279 straight ahead: go to column 1, not across the box to column 3.
  const state = { ...createAIState(2, 1, 0.9), side: columns[2], column: 2, desiredColumn: 2 };
  const next = advanceAIPlan(state, { index: 2, aiIndex: 1, elapsed: 5, signedGap: 0, halfWidth: 0.9,
    obstacles: [{ along: 2, lateral: 0.279, halfWidth: 0.11, kind: 'obstacle' }], dt: 0.1 });
  assert.equal(next.column, 1);
  assert.equal(next.avoidingObstacle, true);
});

test('D37.5 pack controller: AIs match the player pace in fixed slots, wait when the player stops, race honestly in the final 40 m', () => {
  assert.deepEqual(AI_PACK_SLOTS, [-1.2, 0.8, 2.2]);
  assert.ok(Math.abs(packSpeedCap({ aiIndex: 1, signedGap: 0.8, playerSpeed: 3.5 }) - 3.5) < 1e-12, 'in slot -> player pace');
  assert.ok(Math.abs(packSpeedCap({ aiIndex: 0, signedGap: -3.2, playerSpeed: 3 }) - (3 + 0.8 * 2)) < 1e-12, 'behind slot -> faster');
  assert.equal(packSpeedCap({ aiIndex: 2, signedGap: -20, playerSpeed: 4.2 }), 5.0, 'catch-up capped at 5.0 (< boost 5.6)');
  assert.equal(packSpeedCap({ aiIndex: 2, signedGap: 5, playerSpeed: 0 }), 0, 'player stopped and AI past its slot -> AI stops');
  assert.equal(packSpeedCap({ aiIndex: 0, signedGap: -1.2, playerSpeed: 0 }), 0.6, 'in slot with player stopped -> crawl floor');
  for (let i = 0; i < 3; i += 1) assert.equal(packSpeedCap({ aiIndex: i, signedGap: 9, playerSpeed: 0, playerRemaining: 39 }), AI_FINAL_SPEEDS[i]);
  const s0 = createAIState(1, 2);
  const next = advanceAIPlan(s0, { index: 1, aiIndex: 2, elapsed: 2, signedGap: 6, dt: 0.1, playerSpeed: 0, playerRemaining: 500 });
  assert.ok(next.speedCap < s0.speedCap, 'cap moves toward 0 when the AI is ahead of a stopped player');
});
