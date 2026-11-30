import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { RaceProgress, validateCourse, safeRespawnPose } from '../src/race.js';
import { steeringForTarget, vehicleBasis } from '../src/vehicleAxes.js';
import { purePursuitSteer } from '../src/ai.js';
import { steeringYawCap } from '../src/arcade-motion.js';

const squareCourse = {
  name: 'test', laps: 2, halfWidth: 3,
  points: [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]],
  spawns: Array.from({ length: 4 }, (_, i) => ({ position: [i, 0, -2], yaw: 0 })),
};

function crossGate(progress, gateIndex, direction = 1) {
  const gate = squareCourse.points[gateIndex];
  const tangent = progress.metrics.tangents[gateIndex];
  const beforeSign = direction > 0 ? -1 : 1;
  const from = [gate[0] + tangent[0] * beforeSign * 2, gate[1], gate[2] + tangent[2] * beforeSign * 2];
  const to = [gate[0] - tangent[0] * beforeSign * 2, gate[1], gate[2] - tangent[2] * beforeSign * 2];
  return progress.update(from, to);
}

test('course contract requires four spawns and a two-lap route', () => {
  assert.equal(validateCourse(squareCourse), squareCourse);
  assert.throws(() => validateCourse({ ...squareCourse, laps: 3 }), /laps/);
  assert.throws(() => validateCourse({ ...squareCourse, spawns: [] }), /spawns/);
});

test('reverse travel and out-of-order gate crossings do not advance a lap', () => {
  const progress = new RaceProgress(squareCourse);
  assert.equal(progress.nextGateIndex, 1);
  assert.equal(crossGate(progress, 2), null);
  assert.equal(progress.nextGateIndex, 1);
  assert.equal(crossGate(progress, 1, -1), null);
  assert.equal(progress.completedLaps, 0);
  assert.equal(progress.nextGateIndex, 1);
});

test('an elevated gate rejects the street below but accepts a jump above its actual deck', () => {
  const course = { ...squareCourse, gateHeightTolerance: .5, points: squareCourse.points.map(p => [p[0], 1.2, p[2]]) };
  const progress = new RaceProgress(course), gate = course.points[1], t = progress.metrics.tangents[1];
  const pass = height => progress.update([gate[0] - t[0], height, gate[2] - t[2]], [gate[0] + t[0], height, gate[2] + t[2]]);
  assert.equal(pass(0), null); assert.equal(progress.nextGateIndex, 1);
  assert.equal(pass(1.2 + .33)?.gateIndex, 1);
});

test('a narrow gate uses its own local width rather than the widest part of the course', () => {
  const course = { ...squareCourse, raceTrack: { laneWidths: [6, .85, 6, 6] } };
  const progress = new RaceProgress(course), gate = course.points[1], t = progress.metrics.tangents[1];
  const pass = lateral => progress.update([gate[0] - t[0] - t[2] * lateral, 0, gate[2] - t[2] + t[0] * lateral], [gate[0] + t[0] - t[2] * lateral, 0, gate[2] + t[2] + t[0] * lateral]);
  assert.equal(pass(.5), null); assert.equal(progress.nextGateIndex, 1);
  assert.equal(pass(.30)?.gateIndex, 1);
});

test('only the ordered forward sequence can complete exactly two laps', () => {
  const progress = new RaceProgress(squareCourse);
  const sequence = [1, 2, 3, 0, 1, 2, 3, 0];
  sequence.forEach((index, step) => {
    const crossing = crossGate(progress, index);
    assert.equal(crossing?.gateIndex, index, `step ${step + 1} must cross gate ${index}`);
    if (step === 3) assert.equal(progress.completedLaps, 1);
  });
  assert.equal(progress.completedLaps, 2);
  assert.equal(progress.finishedAt, 0);
  assert.equal(progress.nextGateIndex, 0);
  assert.equal(progress.progressDistance, 2 * progress.metrics.totalLength);
});

test('respawn returns behind the last valid gate and keeps course progress', () => {
  const progress = new RaceProgress(squareCourse);
  crossGate(progress, 1);
  const before = progress.progressDistance;
  const pose = safeRespawnPose(squareCourse, progress);
  assert.equal(pose.gateIndex, 1);
  assert.equal(pose.position[1], squareCourse.points[1][1]);
  assert.ok(pose.position[0] < squareCourse.points[1][0]);
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), pose.yaw),
  );
  const tangent = progress.metrics.tangents[1];
  assert.ok(forward.x * tangent[0] + forward.z * tangent[2] > 0.999999);
  assert.equal(progress.progressDistance, before);
});

test('vehicle yaw basis matches Three.js positive Y rotation', () => {
  const yaw = Math.PI / 2;
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const actualForward = new THREE.Vector3(0, 0, -1).applyQuaternion(rotation);
  const actualRight = new THREE.Vector3(1, 0, 0).applyQuaternion(rotation);
  const { forward, right } = vehicleBasis(yaw);
  assert.ok(new THREE.Vector3(forward.x, forward.y, forward.z).distanceTo(actualForward) < 1e-12);
  assert.ok(new THREE.Vector3(right.x, right.y, right.z).distanceTo(actualRight) < 1e-12);
  assert.ok(actualForward.x < -0.999999);
});

test('AI steering points left when its target is to the vehicle right', () => {
  const result = steeringForTarget(0, [0, 0, 0], [4, 0, -4]);
  assert.ok(result.localRight > 0);
  assert.ok(result.localForward > 0);
  assert.ok(result.steer < 0);
});


test('one step counts the real Bistro gates 104 and 105 in order', () => {
  const course = JSON.parse(readFileSync(new URL('../public/assets/bistro/course.json', import.meta.url), 'utf8'));
  const progress = new RaceProgress(course);
  progress.nextGateIndex = 104;
  const a = course.points[104];
  const tangent = progress.metrics.tangents[104];
  const from = [a[0] - tangent[0] * 0.01, a[1], a[2] - tangent[2] * 0.01];
  const to = [from[0] + 0.3, from[1], from[2]];
  const crossing = progress.update(from, to);
  assert.deepEqual(crossing.crossedGateIndices, [104, 105]);
  assert.equal(progress.nextGateIndex, 106);
  assert.equal(progress.completedLaps, 0);
});

test('a single movement counts consecutive gates but never counts them out of order', () => {
  const straight = { ...squareCourse, halfWidth: 0.5,
    points: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [3, 0, 10], [0, 0, 10]] };
  const progress = new RaceProgress(straight);
  const crossing = progress.update([0.5, 0, 0], [2.5, 0, 0]);
  assert.deepEqual(crossing.crossedGateIndices, [1, 2]);
  assert.equal(progress.nextGateIndex, 3);
  const reversedPlanes = { ...straight,
    points: [[0, 0, 0], [2, 0, 0], [1, 0, 0], [4, 0, 0], [4, 0, 10], [0, 0, 10]] };
  const wrongOrder = new RaceProgress(reversedPlanes);
  assert.deepEqual(wrongOrder.update([0, 0, 0], [3, 0, 0]).crossedGateIndices, [1]);
  assert.equal(wrongOrder.nextGateIndex, 2);
});

test('diagonal outside the gate and a long shortcut cannot complete a lap', () => {
  const narrow = { ...squareCourse, halfWidth: 0.5 };
  const outside = new RaceProgress(narrow);
  const gate = narrow.points[1];
  const t = outside.metrics.tangents[1];
  const side = [t[2], 0, -t[0]];
  const point = (along) => [gate[0] + t[0] * along + side[0] * 2, 0, gate[2] + t[2] * along + side[2] * 2];
  assert.equal(outside.update(point(-2), point(2)), null);
  assert.equal(outside.nextGateIndex, 1);
  const shortcut = new RaceProgress(squareCourse);
  shortcut.update([-100, 0, 0], [100, 0, 0]);
  assert.equal(shortcut.completedLaps, 0);
  assert.equal(shortcut.finishedAt, null);
});

test('finish is counted once, including on subsequent updates', () => {
  const progress = new RaceProgress(squareCourse);
  progress.completedLaps = 1;
  progress.nextGateIndex = 0;
  const crossing = crossGate(progress, 0);
  assert.equal(crossing.finished, true);
  assert.equal(progress.completedLaps, 2);
  assert.equal(crossGate(progress, 0), null);
  assert.equal(progress.completedLaps, 2);
});



test('pure pursuit maps vehicle right to negative steer and applies the arcade yaw-rate limit', () => {
  const origin = [0, 0, 0];
  const right = purePursuitSteer(0, origin, [1, 0, -4], 3);
  const left = purePursuitSteer(0, origin, [-1, 0, -4], 3);
  const expected = -(2 * 3 / 17) / steeringYawCap(3);
  assert.ok(Math.abs(right - expected) < 1e-12);
  assert.ok(Math.abs(left + expected) < 1e-12);
  assert.ok(Math.abs(purePursuitSteer(0, origin, [0, 0, -3], 3)) < 1e-12);
  assert.equal(purePursuitSteer(0, origin, [1, 0, -0.01], 12), -1);
});
