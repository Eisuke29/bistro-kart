import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { ARCADE, RACER_SCALE } from '../src/arcade-motion.js';
import { KartVehicle, WHEEL_POINTS, WHEEL_RADIUS } from '../src/vehicle.js';
import { RaceProgress } from '../src/race.js';
import { resolveVehicleContacts } from '../src/game.js';
import { FollowCamera } from '../src/camera.js';
import { RaceTrack } from '../src/race-track.js';
import { readFileSync } from 'node:fs';

await RAPIER.init();
const dt = 1 / 60;

function fixture({ spawn = [0, 0, 0], yaw = 0, ground = true } = {}) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;
  const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  if (ground) world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.05, 30).setTranslation(0, -0.05, 0), fixed);
  world.step();
  const scene = new THREE.Scene();
  const vehicle = new KartVehicle({ RAPIER, world, scene, spawn: { position: spawn, yaw }, index: 0, isPlayer: true });
  return { world, fixed, vehicle, scene, close() { world.free(); } };
}

function step(f, controls, frames = 1, before = () => {}) {
  for (let frame = 0; frame < frames; frame += 1) {
    before();
    f.vehicle.updateVehicle(dt, controls);
    f.world.step();
    f.vehicle.clampSpeed();
    f.vehicle.syncVisual(dt);
  }
}

test('real kinematic vehicle accelerates, stops, reverses and keeps a yaw-only collider', () => {
  const f = fixture();
  try {
    assert.ok(Math.abs(f.vehicle.body.translation().y - 0.036) < 1e-7);
    assert.ok(Math.abs(f.vehicle.getPosition()[1]) < 1e-7);
    assert.equal(f.vehicle.body.isKinematic(), true);
    step(f, { throttle: 1 }, 120);
    assert.ok(f.vehicle.getHorizontalSpeed() <= 4.201 && f.vehicle.getHorizontalSpeed() > 4.19);
    const stopped = [];
    for (let frame = 0; frame < 100; frame += 1) { step(f, { brake: 1 }); stopped.push(f.vehicle.forwardSpeed); }
    assert.ok(stopped.some((value) => Math.abs(value) < 0.001));
    assert.ok(f.vehicle.forwardSpeed < -1.29 && f.vehicle.forwardSpeed >= -1.301);
    step(f, { throttle: 1, steer: 1 }, 120);
    const q = f.vehicle.body.rotation();
    assert.equal(q.x, 0);
    assert.equal(q.z, 0);
    assert.ok(Math.abs(f.vehicle.getPosition()[1]) < 0.002);
  } finally { f.close(); }
});

test('a diagonal wall impact rebounds along the actual wall without passing through or overlapping it', () => {
  const f = fixture({ yaw: -Math.PI / 4 });
  try {
    const wall = f.world.createCollider(RAPIER.ColliderDesc.cuboid(0.04, 0.16, 20).setTranslation(0.49, 0.16, -8), f.fixed);
    f.world.step();
    let maxX = -Infinity;
    for (let frame = 0; frame < 240; frame += 1) {
      step(f, { throttle: 1 });
      maxX = Math.max(maxX, f.vehicle.getPosition()[0] + ARCADE.halfWidth);
      const contact = wall.contactCollider(f.vehicle.collider, 0.01);
      assert.ok(!contact || contact.distance >= -0.0005, `overlap ${contact?.distance} at frame ${frame}`);
    }
    assert.ok(maxX < 0.45 + 0.2, `x extent stays near the wall face: ${maxX}`);
    assert.ok(f.vehicle.getPosition()[2] < -0.5, 'still makes forward progress along the wall');
    assert.ok(f.vehicle.lastWallImpact);
  } finally { f.close(); }
});

test('the 120mm physical median blocks an attempted crossing by the157.5 x243mm body', () => {
  const f = fixture({ spawn: [0.51, 0, 0], yaw: Math.PI / 2 });
  try {
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(0.06, 0.15, 10).setTranslation(0, 0.15, 0), f.fixed);
    f.world.step();
    step(f, { throttle: 1 }, 180);
    assert.ok(f.vehicle.getPosition()[0] >= 0.06 + ARCADE.halfLength + ARCADE.skin - 0.0005, `median x=${f.vehicle.getPosition()[0]}`);
    assert.ok(f.vehicle.getHorizontalSpeed() < 0.15, 'contact jitter must remain inside the genuine-stall threshold');
    assert.equal(f.vehicle.getYaw(), Math.PI / 2);
  } finally { f.close(); }
});

for (const grade of [0.05, 0.08]) test(`a ${grade * 100} percent physical pavement ramp follows local route height without pitch or roll`, () => {
  const f = fixture({ ground: false });
  try {
    f.world.createCollider(RAPIER.ColliderDesc.trimesh(
      new Float32Array([-2, 0, 0, 2, 0, 0, -2, 20 * grade, -20, 2, 20 * grade, -20]), new Uint32Array([0, 1, 2, 1, 3, 2])), f.fixed);
    f.world.step();
    const points = Array.from({ length: 57 }, (_, i) => [0, i * 0.35 * grade, -i * 0.35]);
    points.push([4, 19.6 * grade, -19.6], [4, 0, 0]);
    const course = { laps: 2, halfWidth: 0.45, points, spawns: Array.from({ length: 4 }, () => ({ position: [0, 0, 0], yaw: 0 })) };
    const progress = new RaceProgress(course);
    f.vehicle.setCourseContext(course, progress);
    for (let frame = 0; frame < 240; frame += 1) {
      const previous = f.vehicle.getPosition();
      step(f, { throttle: 1 });
      progress.update(previous, f.vehicle.getPosition());
    }
    const position = f.vehicle.getPosition();
    assert.ok(position[2] < -10, `ramp travel z=${position[2]}`);
    assert.ok(Math.abs(position[1] - -position[2] * grade) < 0.012, `ramp floor y=${position[1]}`);
    assert.equal(f.vehicle.body.rotation().x, 0);
    assert.equal(f.vehicle.body.rotation().z, 0);
    assert.ok(progress.nextGateIndex > 20);
  } finally { f.close(); }
});

test('physical decks at450mm and1650mm use passed-gate height when their XZ routes overlap', () => {
  const f = fixture({ spawn: [0, 0.45, 0], ground: false });
  try {
    for (const height of [0.45, 1.65]) f.world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 0.025, 7)
      .setTranslation(0, height - 0.025, -5), f.fixed);
    f.world.step();
    const course = { laps: 2, halfWidth: 0.6, points: [[0, 0.45, 0], [0, 0.45, -10], [4, 0.45, -10],
      [4, 1.65, -11], [0, 1.65, -11], [0, 1.65, 1], [-4, 0.45, 1]],
      raceTrack: { laneWidths: Array(7).fill(1.2) }, spawns: Array.from({ length: 4 }, () => ({ position: [0, 0.45, 0], yaw: 0 })) };
    const lower = new RaceProgress(course);
    f.vehicle.setCourseContext(course, lower);
    step(f, { throttle: 1 }, 150);
    assert.ok(f.vehicle.getPosition()[2] < -5);
    assert.ok(Math.abs(f.vehicle.getPosition()[1] - 0.45) < 0.002);
    const upper = new RaceProgress(course);
    upper.nextGateIndex = 5; upper.lastGateIndex = 4;
    f.vehicle.setPose({ position: [0, 1.65, -10], yaw: Math.PI });
    f.vehicle.setCourseContext(course, upper);
    step(f, { throttle: 1 }, 150);
    assert.ok(f.vehicle.getPosition()[2] > -5);
    assert.ok(Math.abs(f.vehicle.getPosition()[1] - 1.65) < 0.002);
    assert.equal(f.vehicle.body.rotation().x, 0);
    assert.equal(f.vehicle.body.rotation().z, 0);
  } finally { f.close(); }
});

test('mild car contact is bounded, cannot push through a wall, and fading owns material instances', () => {
  const f = fixture({ spawn: [0.36, 0, 0] });
  try {
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(0.04, 0.16, 4).setTranslation(0.49, 0.16, 0), f.fixed);
    const other = new KartVehicle({ RAPIER, world: f.world, scene: f.scene, spawn: { position: [0.22, 0, 0], yaw: 0 }, index: 1 });
    f.world.step();
    f.vehicle.updateVehicle(dt, {});
    other.updateVehicle(dt, {});
    const before = f.vehicle.getPlannedPose().position;
    resolveVehicleContacts([f.vehicle, other]);
    const after = f.vehicle.getPlannedPose().position;
    assert.ok(Math.hypot(after[0] - before[0], after[2] - before[2]) > 0, 'this case must exercise real car separation');
    assert.ok(Math.hypot(after[0] - before[0], after[2] - before[2]) <= 0.02701);
    f.world.step();
    assert.ok(f.vehicle.getPosition()[0] + ARCADE.halfWidth <= 0.4501);
    assert.equal(f.vehicle.getYaw(), 0);
    assert.equal(other.getYaw(), 0);
    const otherOpacities = other._fadeMaterials.map(({ material }) => material.opacity);
    f.vehicle.setCameraFade(0.15);
    assert.deepEqual(other._fadeMaterials.map(({ material }) => material.opacity), otherOpacities);
    assert.ok(f.vehicle._fadeMaterials.every(({ material, opacity }) => Math.abs(material.opacity - opacity * 0.15) < 1e-12));
    f.vehicle.setCameraFade(1);
    assert.ok(f.vehicle._fadeMaterials.every(({ material, opacity }) => material.opacity === opacity));
  } finally { f.close(); }
});

test('action height physically follows a half-second jump while whole-model roll leaves collider and camera upright', () => {
  const f = fixture();
  try {
    const course = { laps: 2, halfWidth: 0.9, points: [[0, 0, 0], [0, 0, -10], [4, 0, -10], [4, 0, 1], [0, 0, 1]],
      spawns: Array.from({ length: 4 }, () => ({ position: [0, 0, 0], yaw: 0 })) };
    f.vehicle.setCourseContext(course, new RaceProgress(course));
    const camera = new THREE.PerspectiveCamera();
    const follow = new FollowCamera(camera);
    assert.ok(f.vehicle.contactShadow, 'the authored ground shadow must be moved outside the action pivot');
    let peak = 0;
    for (let frame = 1; frame <= 31; frame += 1) {
      const t = Math.min(0.5, frame * dt);
      const height = Math.max(0, 2.25 * t - 4.5 * t * t);
      f.vehicle.setActionState({ height, verticalSpeed: 2.25 - 9 * t, airborne: t < 0.5,
        roll: t < 0.5 ? Math.PI * 4 * t : 0, pitch: t < 0.5 ? 0.08 : 0, bounce: 0 });
      step(f, {});
      const y = f.vehicle.getPosition()[1];
      peak = Math.max(peak, y);
      assert.ok(Math.abs(y - height) < 0.003);
      assert.equal(f.vehicle.body.rotation().x, 0);
      assert.equal(f.vehicle.body.rotation().z, 0);
      assert.equal(f.vehicle.root.rotation.z, 0);
      assert.ok(Math.abs(f.vehicle.actionPivot.rotation.z - f.vehicle.actionState.roll) < 1e-12);
      follow.update(f.vehicle);
      assert.deepEqual(camera.up.toArray(), [0, 1, 0]);
      f.vehicle.root.updateMatrixWorld(true);
      assert.ok(Math.abs(f.vehicle.contactShadow.getWorldPosition(new THREE.Vector3()).y - 0.003) < 0.003);
      const rim = f.vehicle.visual.root.getObjectByName('steering-rim');
      for (const [name, sign] of [['left', -1], ['right', 1]]) {
        const grip = rim.localToWorld(new THREE.Vector3(sign * 0.043, 0.0343, 0));
        const hand = f.vehicle.visual.root.getObjectByName('hand-' + name).getWorldPosition(new THREE.Vector3());
        assert.ok(grip.distanceTo(hand) < 0.00001, 'action pivot must preserve the authored hand/rim attachment');
      }
    }
    assert.ok(peak > 0.275 && peak < 0.285);
    assert.ok(Math.abs(f.vehicle.getPosition()[1]) < 0.002);
    assert.equal(f.vehicle.actionPivot.rotation.z, 0);
    f.vehicle.setPose({ position: [0, 0, 0], yaw: 0 });
    assert.equal(f.vehicle.actionState, null);
    assert.equal(f.vehicle.actionPivot.rotation.x, 0);
    assert.equal(f.vehicle.visual.root.scale.x, 0.45);
    assert.equal(f.vehicle.actionPivot.position.y, 0.09);
    assert.equal(f.vehicle.visual.root.position.y, -0.09);
    assert.equal(f.vehicle.contactShadow.scale.x, 0.45);
  } finally { f.close(); }
});

test('real collider, tyre centres and graphics share one uniform45percent scale', () => {
  const f = fixture();
  try {
    assert.equal(RACER_SCALE, 0.45);
    const extents = f.vehicle.collider.halfExtents();
    assert.ok(Math.abs(extents.x - 0.07875) < 1e-7);
    assert.ok(Math.abs(extents.y - 0.027) < 1e-7);
    assert.ok(Math.abs(extents.z - 0.1215) < 1e-7);
    assert.equal(WHEEL_RADIUS, 0.0171);
    assert.ok(WHEEL_POINTS.every(p => Math.abs(p.x) === 0.06525 && p.y === 0.0171 && Math.abs(p.z) === 0.07425));
    f.vehicle.root.updateMatrixWorld(true);
    const worldTyres = f.vehicle.wheels.map(wheel => wheel.getWorldPosition(new THREE.Vector3()));
    assert.ok(worldTyres.every(p => Math.abs(Math.abs(p.x) - 0.06525) < 1e-7 && Math.abs(p.y - 0.0171) < 1e-7));
    assert.equal(f.vehicle.root.scale.x, 1, 'the physical root must not apply the visual scale again');
    assert.equal(f.vehicle.actionPivot.scale.x, 1);
    assert.equal(f.vehicle.visual.root.scale.x, 0.45);
  } finally { f.close(); }
});

test('an action boost honors the explicit AI context cap instead of receiving8.8m/s', () => {
  const f = fixture();
  try {
    f.vehicle.setActionState({ height: 0, verticalSpeed: 0, airborne: false, boostRemaining: 1 });
    f.vehicle.setCourseContext(null, null, 5.4, 5.4);
    for (let frame = 0; frame < 150; frame += 1) {
      f.vehicle.updateVehicle(dt, { throttle: 1 }, true);
      f.world.step();
      f.vehicle.clampSpeed();
      assert.ok(f.vehicle.motion.speed <= 5.4 + 1e-12);
    }
    assert.ok(f.vehicle.motion.speed > 5.39);
  } finally { f.close(); }
});

test('D37.5 head-on wall hit keeps 35 percent speed, knocks back 15mm, keeps the heading and never overlaps', () => {
  const f = fixture();
  try {
    const wall = f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, .30, .04).setTranslation(0, .30, -.22), f.fixed);
    f.world.step();
    assert.equal(f.vehicle.lastWallImpact, null);
    f.vehicle.motion.speed = 4.2;
    const z0 = f.vehicle.getPosition()[2];
    let sb = 0;
    for (let i = 0; i < 15 && !f.vehicle.lastWallImpact; i += 1) { sb = f.vehicle.motion.speed; step(f, { throttle: 0 }); }
    assert.ok(Math.abs(f.vehicle.motion.speed - sb * .35) < 0.05, `post impact speed=${f.vehicle.motion.speed}`);
    const impact = structuredClone(f.vehicle.lastWallImpact);
    assert.ok(impact.speedInto > 4.1 && impact.speedInto <= 4.2);
    assert.ok(Math.abs(impact.normal[2]) > .999);
    assert.ok(impact.time > 0);
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < 20; i += 1) {
      step(f, { brake: 1 });
      const z = f.vehicle.getPosition()[2];
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      const contact = wall.contactCollider(f.vehicle.collider, 0.01);
      assert.ok(!contact || contact.distance >= -0.0005);
    }
    assert.ok(maxZ - minZ > 0.008, `pushed back ${maxZ - minZ}`);
    assert.equal(f.vehicle.getYaw(), 0, 'a head-on hit never rotates the kart');
    f.world.removeCollider(wall, true);
    f.world.step();
    const latest = structuredClone(f.vehicle.lastWallImpact);
    step(f, { throttle: 1 }, 5);
    assert.deepEqual(f.vehicle.lastWallImpact, latest, 'clear steps retain the last hit');
    assert.ok(z0 > -0.2 && impact.time > 0);
  } finally { f.close(); }
});

test('D37.5 a 30 degree glancing hit keeps 1-0.30c^2 speed, eases parallel to the wall (<=0.35 rad) and leaves no overlap', () => {
  const f = fixture({ yaw: Math.PI / 6 * -1 });
  try {
    const wall = f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, .30, .04).setTranslation(0, .30, -.30), f.fixed);
    f.world.step();
    f.vehicle.motion.speed = 4.2;
    const c = Math.cos(Math.PI / 6);
    let speedBefore = 0;
    for (let i = 0; i < 15 && !f.vehicle.lastWallImpact; i += 1) { speedBefore = f.vehicle.motion.speed; step(f, { throttle: 0 }); }
    const impact = f.vehicle.lastWallImpact;
    const speedAfter = f.vehicle.motion.speed;
    step(f, { throttle: 0 }, 6);
    assert.ok(impact, 'a hit was recorded');
    const cos = Math.abs(impact.normal[2]) * 1;
    assert.ok(cos > 0.99, 'wall normal is +z');
    const cosHit = Math.cos(Math.PI / 6);
    assert.ok(Math.abs(impact.speedInto - speedBefore * cosHit) < 0.15, `speedInto=${impact.speedInto}`);
    assert.ok(Math.abs(speedAfter - speedBefore * (1 - 0.30 * cosHit * cosHit)) < 0.15, `speed=${speedAfter}`);
    // heading was -30deg (towards -z, +x); reflection turns it toward +x: yaw must decrease (more negative).
    assert.ok(f.vehicle.getYaw() < -Math.PI / 6 - 0.05, `yaw=${f.vehicle.getYaw()}`);
    assert.ok(f.vehicle.getYaw() > -Math.PI / 6 - 0.36, 'the turn is bounded, not a spin');
    for (let i = 0; i < 60; i += 1) {
      step(f, { throttle: 1 });
      const contact = wall.contactCollider(f.vehicle.collider, 0.01);
      assert.ok(!contact || contact.distance >= -0.0005);
    }
  } finally { f.close(); }
});

test('rebound push cannot carry the car through a second wall behind it', () => {
  const f = fixture();
  try {
    const front = f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, .30, .04).setTranslation(0, .30, -.22), f.fixed);
    const back = f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, .30, .04).setTranslation(0, .30, .31), f.fixed);
    f.world.step();
    f.vehicle.motion.speed = 4.2;
    for (let i = 0; i < 60; i += 1) {
      step(f, { throttle: 1 });
      for (const wall of [front, back]) {
        const contact = wall.contactCollider(f.vehicle.collider, 0.01);
        assert.ok(!contact || contact.distance >= -0.0005, `overlap ${contact?.distance}`);
      }
      assert.ok(Math.abs(f.vehicle.getPosition()[2]) < 0.4);
    }
  } finally { f.close(); }
});

test('visual lean and slip compose with action roll/pitch and landing squash lasts120ms', () => {
  const f = fixture();
  try {
    const position = f.vehicle.getPosition(), yaw = f.vehicle.getYaw();
    f.vehicle.motion.speed = 6;
    f.vehicle.motion.steer = 1;
    f.vehicle.setActionState({ airborne: true, pitch: .2, roll: .7 });
    for (let i = 0; i < 120; i++) f.vehicle.syncVisual(dt);
    assert.ok(Math.abs(f.vehicle._lean + .12) < 1e-8);
    assert.ok(Math.abs(f.vehicle._slipYaw + .10) < 1e-8);
    assert.ok(Math.abs(f.vehicle.actionPivot.rotation.z - (.7 - .12)) < 1e-8);
    assert.equal(f.vehicle.actionPivot.rotation.x, .2);
    assert.equal(f.vehicle.root.rotation.z, 0);
    assert.equal(f.vehicle.root.rotation.x, 0);
    assert.deepEqual(f.vehicle.getPosition(), position);
    assert.equal(f.vehicle.getYaw(), yaw);
    assert.equal(f.vehicle.body.rotation().x, 0);
    assert.equal(f.vehicle.body.rotation().z, 0);
    f.vehicle.setActionState({ airborne: false, roll: 0, pitch: 0 });
    f.vehicle.syncVisual(0);
    assert.ok(Math.abs(f.vehicle.visual.root.scale.y / RACER_SCALE - .9) < 1e-12);
    f.vehicle.syncVisual(.06);
    f.vehicle.syncVisual(0);
    assert.ok(Math.abs(f.vehicle.visual.root.scale.y / RACER_SCALE - .95) < 1e-12);
    f.vehicle.syncVisual(.06);
    f.vehicle.syncVisual(0);
    assert.equal(f.vehicle.visual.root.scale.y, RACER_SCALE);
    assert.equal(f.vehicle.visual.root.scale.x, RACER_SCALE);
    assert.equal(f.vehicle.visual.root.scale.z, RACER_SCALE);
  } finally { f.close(); }
});

test('actual course walls are visible cuboids600mm outside and300mm median with20mm overlaps', () => {
  const f = fixture({ ground: false });
  let track;
  try {
    const course = JSON.parse(readFileSync(new URL('../public/assets/bistro/course-d36.json', import.meta.url)));
    track = new RaceTrack({ RAPIER, world: f.world, scene: f.scene, course });
    const walls = track.colliders.filter(c => c.userData.kind === 'track-barrier');
    assert.equal(walls.length, course.points.length * 2);
    for (const wall of walls) {
      const height = wall.userData.height;
      assert.ok(Math.abs(wall.halfExtents().y * 2 - height) < 1e-7);
      assert.ok(height === .30 || height === .60);
      assert.equal(height, wall.userData.wallRole === 'outside' ? .60 : .30);
      if (wall.userData.index >= 661 && wall.userData.index <= 743) assert.equal(height, .60);
      assert.equal(wall.userData.overlapM, .02);
    }
    const panels = track.root.getObjectByName('Transparent 420mm grid safety panels');
    assert.ok(panels.isInstancedMesh);
    assert.ok(panels.material.isMeshStandardMaterial);
    assert.equal(panels.material.opacity, .35);
    assert.equal(panels.material.transparent, true);
    assert.ok(panels.material.map.isCanvasTexture);
    const seats = track.root.getObjectByName('Physical slab seats joining retained support pillars');
    assert.equal(seats.count, course.raceTrack.pillars.length);
    const supports = track.colliders.filter(c => c.userData.kind === 'track-support-seat');
    assert.equal(supports.length, seats.count);
    assert.ok(supports.every(c => Math.abs(c.halfExtents().y * 2 - .04) < 1e-7));
    assert.ok(track.root.children.filter(o => o.isMesh).every(o => o.visible), 'no invisible physical fences');
    assert.ok(track.root.children.filter(o => o.isMesh).length <= 40);
  } finally { track?.dispose(); f.close(); }
});

test('D37.5 scraping along a wall at a shallow angle keeps most speed and never overlaps', () => {
  const f = fixture({ yaw: -Math.PI / 2 + 0.26 });
  try {
    const wall = f.world.createCollider(RAPIER.ColliderDesc.cuboid(4, .30, .04).setTranslation(0, .30, -.22), f.fixed);
    f.world.step();
    f.vehicle.motion.speed = 4.2;
    for (let i = 0; i < 60; i += 1) {
      step(f, { throttle: 1, steer: 0 });
      const contact = wall.contactCollider(f.vehicle.collider, 0.01);
      assert.ok(!contact || contact.distance >= -0.0005);
    }
    assert.ok(f.vehicle.motion.speed > 2.5, `scrape speed ${f.vehicle.motion.speed}`);
  } finally { f.close(); }
});

test('a slow wedge (< 1m/s) rebounds with no cooldown and the car works free of a corner', () => {
  const f = fixture({ yaw: -Math.PI / 4 });
  try {
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(2, .30, .04).setTranslation(0, .30, -.30), f.fixed);
    f.world.createCollider(RAPIER.ColliderDesc.cuboid(.04, .30, 2).setTranslation(.30, .30, 0), f.fixed);
    f.world.step();
    f.vehicle.motion.speed = 0.5;
    const before = f.vehicle.reboundCount;
    step(f, { throttle: 1 }, 20);
    assert.ok(f.vehicle.reboundCount - before > 4, `slow rebounds=${f.vehicle.reboundCount - before}`);
  } finally { f.close(); }
});
