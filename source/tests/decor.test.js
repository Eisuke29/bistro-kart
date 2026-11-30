import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planDecor, makeCourseSampler, DECOR } from '../src/decor.js';

const course = JSON.parse(readFileSync(new URL('../public/assets/bistro/course-d36.json', import.meta.url), 'utf8'));
const plan = planDecor(course);
const sampler = makeCourseSampler(course);

test('decor counts meet the D37.4 W4 brief', () => {
  assert.ok(plan.stickers.length >= 80, `stickers ${plan.stickers.length}`);
  assert.ok(plan.stickers.some(s => s.side === 'median'));
  assert.ok(plan.banners.length >= 20, `banners ${plan.banners.length}`);
  assert.equal(plan.gates.length, 8);
  assert.ok(plan.platforms.length >= 5);
  assert.ok(plan.crowd.length >= 28 && plan.crowd.length <= 34, `crowd ${plan.crowd.length}`);
  assert.equal(plan.signals.length, 5);
  assert.equal(plan.signals.filter(s => s.lean > 0).length, 1);
  assert.equal(new Set(plan.stickers.map(s => s.decal)).size, 10);
  for (const c of plan.crowd) assert.ok(c.height >= .25 && c.height <= .32);
});

test('planDecor is deterministic', () => {
  assert.deepEqual(planDecor(course).props.slice(0, 5), plan.props.slice(0, 5));
});

test('no free-standing decor sits inside any lane (distance >= local half width + 0.1)', () => {
  const things = [...plan.props, ...plan.crowd, ...plan.banners.filter(b => !b.onGantry && !b.frontOf && !b.gate), ...plan.signals, ...plan.posts.filter(p => !p.median)];
  assert.ok(things.length > 60);
  for (const t of things) {
    const margin = sampler.laneClearance(t.x, t.z);
    assert.ok(margin >= DECOR.laneMarginM, `item at ${t.x.toFixed(2)},${t.z.toFixed(2)} clearance ${margin.toFixed(3)}`);
  }
});

test('placed props sit 0.15..0.60 m beyond the outer wall and off elevated spans', () => {
  for (const t of [...plan.props, ...plan.crowd, ...plan.signals].filter(t => t.offset !== undefined && !t.model?.startsWith('light'))) {
    assert.ok(t.offset >= DECOR.minOffsetM - 1e-9 && t.offset <= DECOR.maxOffsetM + 1e-9, `offset ${t.offset}`);
    assert.equal(sampler.at(t.s).elevated, false);
  }
});

test('gate right posts stand outside the wall and the gate top is 0.9-1.1 m over the road', () => {
  for (const g of plan.gates) {
    const q = sampler.at(g.s);
    assert.ok(g.top - q.wall[1] >= .899 && g.top - q.wall[1] <= 1.101);
    assert.ok(sampler.laneClearance(g.rightPost[0], g.rightPost[1]) >= DECOR.laneMarginM);
  }
});

test('stickers hover 1 mm off the wall face', () => {
  for (const s of plan.stickers) {
    const q = sampler.at(s.s), b = s.side === 'median' ? q.left : q.wall, d = Math.hypot(s.x - b[0], s.z - b[2]);
    assert.ok(Math.abs(d - DECOR.stickerLiftM) < 1e-6);
  }
});
