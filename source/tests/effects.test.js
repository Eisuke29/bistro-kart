import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

// Node には canvas が無いので、アトラス描画用の最小のダミーを用意する。
const ctx = new Proxy({}, { get: () => (() => ({ addColorStop() {} })), set: () => true });
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
const { Effects, MAX_PARTICLES, NEAR_DISTANCE } = await import('../src/effects.js');

function make() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.02, 100);
  camera.position.set(0, 1, 0);
  const fx = new Effects(scene);
  fx.setCamera(camera, 720);
  return { fx, camera, scene };
}

test('particle pool never exceeds 800 and old particles are overwritten', () => {
  const { fx } = make();
  for (let i = 0; i < MAX_PARTICLES + 300; i += 1) fx.emit('soft', [0, 0, 0], [0, 0, 0], 1, 0.1, 0.1, [1, 1, 1]);
  fx.update(0.016);
  assert.equal(MAX_PARTICLES, 800);
  assert.ok(fx.activeCount <= MAX_PARTICLES);
  assert.equal(fx.activeCount, MAX_PARTICLES);
});

test('particles expire and clear() removes everything immediately', () => {
  const { fx } = make();
  fx.coffee([0, 0, -2]);
  fx.update(0.016);
  assert.ok(fx.activeCount > 20);
  assert.ok(fx.rings.some((r) => r.mesh.visible));
  for (let i = 0; i < 100; i += 1) fx.update(0.05);
  assert.equal(fx.activeCount, 0);
  fx.landing([0, 0, -2], true); fx.tumbleStars(() => [0, 0, -2]); fx.shake(0.04, 0.15);
  fx.clear();
  assert.equal(fx.activeCount, 0);
  assert.ok(fx.rings.every((r) => !r.mesh.visible));
  assert.equal(fx.followers.length, 0);
  assert.equal(fx.shakeOffset(new THREE.PerspectiveCamera()).length(), 0);
});

test('AI effects only within 8 m of the camera, player always', () => {
  const { fx } = make();
  assert.equal(NEAR_DISTANCE, 8);
  assert.equal(fx.near([0, 1, -7.9]), true);
  assert.equal(fx.near([0, 1, -8.5]), false);
  assert.equal(fx.near([0, 1, -50], true), true);
});

test('camera shake is at most 0.04 m and dies out after 0.15 s', () => {
  const { fx, camera } = make();
  fx.shake(0.04, 0.15);
  let peak = 0;
  for (let i = 0; i < 9; i += 1) { fx.update(1 / 60); peak = Math.max(peak, fx.shakeOffset(camera).length()); }
  assert.ok(peak > 0 && peak <= 0.04 + 1e-9);
  for (let i = 0; i < 10; i += 1) fx.update(1 / 60);
  assert.equal(fx.shakeOffset(camera).length(), 0);
});

test('tumble stars last about one second and boost trail respects the rate', () => {
  const { fx } = make();
  fx.tumbleStars(() => [0, 0, -2]);
  for (let i = 0; i < 30; i += 1) fx.update(1 / 60);
  assert.equal(fx.followers.length, 1);
  for (let i = 0; i < 40; i += 1) fx.update(1 / 60);
  assert.equal(fx.followers.length, 0);
  fx.clear();
  for (let i = 0; i < 60; i += 1) { fx.boostTrail('t', [0, 0.1, -2], 0, 5, 1 / 60); fx.update(1 / 60); }
  assert.ok(fx.activeCount > 10 && fx.activeCount <= MAX_PARTICLES);
});
