import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FollowCamera, OCCLUSION_UNIFORMS, applyOcclusionFade } from '../src/camera.js';

function vehicle(position = [0, 0, 0], yaw = 0) {
  return { root: { position: new THREE.Vector3(...position) }, yaw, getYaw() { return this.yaw; }, poseVersion: 1, boostActive: false, speedMps: 0,
    fade: 1, setCameraFade(value) { this.fade = value; } };
}

test('chase camera starts950mm behind at420mm, looks900mm ahead at70mm and never rolls', () => {
  const camera = new THREE.PerspectiveCamera();
  const follow = new FollowCamera(camera);
  const kart = vehicle([2, 0.1, -3]);
  follow.update(kart);
  assert.ok(camera.position.distanceTo(new THREE.Vector3(2, 0.52, -2.05)) < 1e-12);
  assert.ok(follow.lookTarget.distanceTo(new THREE.Vector3(2, 0.17, -3.9)) < 1e-12);
  const direction = camera.getWorldDirection(new THREE.Vector3());
  assert.ok(direction.y < -0.09 && direction.z < -0.97);
  assert.ok(Math.abs(Math.atan2(-direction.y, -direction.z) - Math.atan2(0.35, 1.85)) < 1e-12);
  assert.equal(camera.fov, 62);
  assert.deepEqual(camera.up.toArray(), [0, 1, 0]);
  kart.boostActive = true;
  for (let frame = 0; frame < 100; frame += 1) follow.update(kart);
  assert.ok(camera.fov > 68.9 && camera.fov <= 69);
  kart.speedMps = 6;
  for (let frame = 0; frame < 200; frame++) follow.update(kart);
  assert.ok(Math.abs(camera.position.z - (-3 + 1.13)) < 1e-6);
});

test('mouse gains are retained and look returns after inactivity without affecting the kart', () => {
  const follow = new FollowCamera(new THREE.PerspectiveCamera());
  const kart = vehicle();
  follow.update(kart, { lookDelta: { x: 200, y: 20 } });
  assert.equal(follow.lookYaw, -0.5);
  assert.ok(Math.abs(follow.lookPitch + 0.044) < 1e-12);
  for (let frame = 0; frame < 30; frame += 1) follow.update(kart);
  assert.equal(follow.lookYaw, -0.5);
  for (let frame = 0; frame < 60; frame += 1) follow.update(kart);
  assert.ok(Math.abs(follow.lookYaw) < 0.025);
  assert.equal(kart.getYaw(), 0);
  follow.update(kart, { lookDelta: { x: 100000, y: 100000 } });
  assert.ok(Math.abs(follow.lookYaw) <= 140 * Math.PI / 180);
});

test('D37.5 the race camera is always third person: a wall probe never shortens the boom, lifts it or fades the kart; occlusion uniforms follow camera and kart', () => {
  const camera = new THREE.PerspectiveCamera();
  const follow = new FollowCamera(camera);
  const self = vehicle();
  let probes = 0;
  follow.setCollisionProbe(() => { probes += 1; return 0.3; });
  for (let frame = 0; frame < 60; frame += 1) follow.update(self);
  assert.equal(probes, 0, 'chase mode does not probe walls');
  assert.ok(camera.position.distanceTo(new THREE.Vector3(0, 0.42, 0.95)) < 1e-6, `camera=${camera.position.toArray()}`);
  assert.equal(self.fade, 1);
  assert.ok(OCCLUSION_UNIFORMS.uOccCam.value.distanceTo(camera.position) < 1e-12);
  assert.ok(OCCLUSION_UNIFORMS.uOccCar.value.distanceTo(new THREE.Vector3(0, 0.08, 0)) < 1e-12);
  assert.equal(OCCLUSION_UNIFORMS.uOccOn.value, 1);
  follow.update(self, { mode: 'front' });
  assert.equal(OCCLUSION_UNIFORMS.uOccOn.value, 0, 'menu framing does not dither walls');
  const material = applyOcclusionFade(new THREE.MeshStandardMaterial());
  const shader = { uniforms: {}, vertexShader: '#include <project_vertex>', fragmentShader: '#include <clipping_planes_fragment>' };
  material.onBeforeCompile(shader);
  assert.ok(shader.uniforms.uOccCam && shader.vertexShader.includes('vOccWorld') && shader.fragmentShader.includes('discard'));
});

test('countdown mode shares the race placement, ignores mouse look, and snapBehind jumps there with no smoothing', () => {
  const camera = new THREE.PerspectiveCamera(), follow = new FollowCamera(camera);
  const kart = vehicle([3, 0, -2], 0.8);
  follow.update(kart, { mode: 'race' });
  const target = camera.position.clone(), look = follow.lookTarget.clone();
  const cam2 = new THREE.PerspectiveCamera(), other = new FollowCamera(cam2);
  other.update(vehicle([40, 0, 40], 2), { mode: 'race' }); // somewhere else first
  other.snapBehind(kart);
  assert.ok(cam2.position.distanceTo(target) < 1e-12, 'snapBehind equals the race target position');
  assert.ok(other.lookTarget.distanceTo(look) < 1e-12);
  assert.ok(Math.abs(look.y - 0.07) < 1e-12 && Math.abs(target.y - 0.42) < 1e-12, `${look.y} ${target.y}`);
  assert.ok(Math.abs(look.distanceTo(new THREE.Vector3(3, 0.07, -2)) - 0.9) < 1e-12);
  const cd = new THREE.PerspectiveCamera(), count = new FollowCamera(cd);
  count.snapBehind(kart, 'countdown');
  for (let i = 0; i < 5; i += 1) count.update(kart, { mode: 'countdown', lookDelta: { x: 500, y: 500 } });
  assert.equal(count.lookYaw, 0);
  assert.ok(cd.position.distanceTo(target) < 1e-9);
});

test('yaw follows a140ms critically damped step, height a100ms response, with no overshoot or roll', () => {
  const camera = new THREE.PerspectiveCamera(), follow = new FollowCamera(camera), kart = vehicle();
  follow.update(kart);
  kart.yaw = 1;
  kart.root.position.y = 1;
  follow.update(kart, { dt: .1 });
  const expectedYaw = 1 - (1 + .1 / .14) * Math.exp(-.1 / .14);
  assert.ok(Math.abs(follow._followYaw - expectedYaw) < 1e-12);
  assert.ok(Math.abs(camera.position.y - (.42 + 1 - Math.exp(-1))) < 1e-12);
  for (let i = 0; i < 120; i++) {
    follow.update(kart);
    assert.ok(follow._followYaw <= 1 + 1e-12);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    assert.ok(Math.abs(right.y) < 1e-12, 'screen horizontal remains horizontal in world coordinates');
    assert.deepEqual(camera.up.toArray(), [0, 1, 0]);
  }
  assert.ok(follow._followYaw > .999);
  assert.ok(Math.abs(camera.position.y - 1.42) < 1e-8);
});
