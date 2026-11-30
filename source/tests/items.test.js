import test from 'node:test';
import assert from 'node:assert/strict';
import { BoostItem } from '../src/items.js';

test('only a pickup grants a single charge; time never refills it', () => {
  const item = new BoostItem();
  assert.equal(item.available, false);
  assert.equal(item.tryUse({ raceActive: true }), false);
  item.step(60);
  assert.equal(item.available, false);
  assert.equal(item.grant(), true);
  assert.equal(item.grant(), false);
  assert.equal(item.tryUse({ raceActive: false }), false);
  assert.equal(item.available, true);
  assert.equal(item.tryUse({ raceActive: true }), true);
  assert.equal(item.active, true);
  assert.equal(item.available, false);
  assert.equal(item.tryUse({ raceActive: true }), false);
  item.step(1.19);
  assert.equal(item.active, true);
  item.step(0.01);
  assert.equal(item.active, false);
  item.step(100);
  assert.equal(item.available, false);
  assert.equal(item.cooldown, 0);
  assert.equal(item.uses, 1);
});

test('a second pickup can store one next charge without extending the active boost', () => {
  const item = new BoostItem();
  item.grant();
  item.tryUse({ raceActive: true });
  item.step(0.4);
  assert.equal(item.grant(), true);
  assert.equal(item.tryUse({ raceActive: true }), false);
  assert.ok(Math.abs(item.boostRemaining - 0.8) < 1e-10);
  item.step(0.8);
  assert.equal(item.tryUse({ raceActive: true }), true);
  assert.equal(item.uses, 2);
});

test('non-finite deltas cannot consume a boost or create another charge', () => {
  const item = new BoostItem();
  item.grant();
  item.tryUse({ raceActive: true });
  item.step(Infinity);
  item.step(NaN);
  item.step(-1);
  assert.equal(item.boostRemaining, 1.2);
  item.step(20);
  assert.equal(item.active, false);
  assert.equal(item.available, false);
  assert.equal(item.uses, 1);
});
