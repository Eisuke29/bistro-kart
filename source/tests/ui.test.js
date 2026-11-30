import test from 'node:test';
import assert from 'node:assert/strict';
import { DRIVERS, fmtTime, nextDriverId, rankLabel } from '../src/ui.js';

test('nextDriverId wraps around in both directions (←→ / A・D)', () => {
  assert.equal(nextDriverId('croissant', 1), 'macaron');
  assert.equal(nextDriverId('coffee', 1), 'croissant');
  assert.equal(nextDriverId('croissant', -1), 'coffee');
  assert.equal(nextDriverId('baguette', -1), 'macaron');
  assert.equal(nextDriverId('unknown', 1), 'macaron');
});

test('result helpers format rank and time', () => {
  assert.equal(rankLabel(1), '1位');
  assert.equal(fmtTime(0), '00:00.00');
  assert.equal(fmtTime(75.456), '01:15.46');
  assert.equal(fmtTime(-3), '00:00.00');
});

test('four racers keep the same order as the game (croissant, macaron, baguette, coffee)', () => {
  assert.deepEqual(DRIVERS.map((d) => d.id), ['croissant', 'macaron', 'baguette', 'coffee']);
  assert.ok(DRIVERS.every((d) => d.name && /^#[0-9A-F]{6}$/i.test(d.color)));
});

test('nextDriverId follows the on-screen order (right arrow = right neighbour)', () => {
  const order = ['coffee', 'baguette', 'croissant', 'macaron']; // 画面の左→右
  assert.equal(nextDriverId('coffee', 1, order), 'baguette');
  assert.equal(nextDriverId('croissant', 1, order), 'macaron');
  assert.equal(nextDriverId('macaron', 1, order), 'coffee');
  assert.equal(nextDriverId('coffee', -1, order), 'macaron');
  assert.equal(nextDriverId('baguette', -1, order), 'coffee');
});

test('DEFAULT_CREDITS has the sound-effect credit', async () => {
  const { DEFAULT_CREDITS } = await import('../src/ui.js');
  assert.ok(DEFAULT_CREDITS.some((c) => c.includes('効果音ラボ')));
});
