// D37.4 W4: lively decoration outside the walls (spectators, grandstands, banners,
// stickers, broken traffic lights). Pure visuals: NO Rapier colliders are created and
// nothing is placed inside the lane, so driving / camera wall avoidance are unaffected.
import * as THREE from 'three';

export const DECOR = Object.freeze({
  wallOuterM: .08,          // outer wall thickness (race-track.js barrier.outsideWidth)
  minOffsetM: .15,          // decor centre sits 0.15..0.60 m outside the wall's outer face
  maxOffsetM: .60,
  laneMarginM: .1,          // centre must be >= local half width + 0.1 from every centre line
  crowdHeightM: .28,
  stickerLiftM: .001,
});

const BANNER_TEXTS = ['GO GO BISTRO!', 'FULL THROTTLE', 'CROISSANT #1', 'NO BRAKES!',
  'BON APPÉTIT GP', 'SNACK ATTACK', 'MACARON MANIA', 'FASTER THAN FRIES'];
const BANNER_COLORS = [['#ff3d71', '#ffd23f'], ['#1fb6ff', '#fff275'], ['#ff8a00', '#2b1a6b'], ['#00c389', '#ffffff'],
  ['#8e2de2', '#ffe259'], ['#ff2e63', '#08d9d6'], ['#ffd400', '#d90429'], ['#12c2e9', '#f64f59']];
const DECAL_COUNT = 10;
const BODY_COLORS = [0xff6b6b, 0xffd93d, 0x6bcB77, 0x4d96ff, 0xc77dff, 0xff9f1c, 0x2ec4b6, 0xf15bb5, 0xffffff, 0xe76f51];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Course helper shared by the planner and the tests (no Rapier, no DOM). */
export function makeCourseSampler(course) {
  const data = course.raceTrack, pts = course.points, n = pts.length, arcs = data.arcDistances;
  const length = arcs.at(-1);
  const elevated = i => (data.elevatedSpans ?? []).some(span => i >= span.startIndex
    && arcs[i] <= (span.descentEndArcM ?? span.endArcM));
  const halfWidth = i => (data.laneWidths ? data.laneWidths[i] : (data.laneWidth ?? course.halfWidth * 2)) / 2;
  function at(s) {
    const d = ((s % length) + length) % length;
    let lo = 0, hi = arcs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arcs[mid] <= d) lo = mid; else hi = mid; }
    const j = (lo + 1) % n, f = (d - arcs[lo]) / (arcs[lo + 1] - arcs[lo] || 1);
    const lerp = (a, b) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    const c = lerp(pts[lo], pts[j]), R = lerp(data.rightBoundary[lo], data.rightBoundary[j]);
    const L = lerp(data.leftBoundary[lo], data.leftBoundary[j]);
    let nx = R[0] - L[0], nz = R[2] - L[2]; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
    let tx = pts[j][0] - pts[lo][0], tz = pts[j][2] - pts[lo][2]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    const ground = Math.min(R[1], data.sourceGround?.[lo]?.[0] ?? R[1]);
    return { s: d, index: lo, center: c, wall: R, left: L, nx, nz, tx, tz, ground, half: halfWidth(lo),
      elevated: elevated(lo) || elevated(j), curvature: Math.max(data.curvatures?.[lo] ?? 0, data.curvatures?.[j] ?? 0) };
  }
  /** Minimum of (distance to centre line - local half width) over every segment. */
  function laneClearance(x, z) {
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n], abx = b[0] - a[0], abz = b[2] - a[2];
      const len2 = abx * abx + abz * abz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * abx + (z - a[2]) * abz) / len2));
      const d = Math.hypot(x - (a[0] + abx * t), z - (a[2] + abz * t)) - Math.max(halfWidth(i), halfWidth((i + 1) % n)) * (t < .5 ? 1 : 1);
      if (d < best) best = d;
    }
    return best;
  }
  return { at, laneClearance, length, halfWidth, elevated };
}

/**
 * Deterministic placement. Everything is outside the outer (right) wall, 0.15..0.6 m beyond
 * its outer face, never on elevated sections, never on any lane. Stickers are the exception:
 * they are decals on the INNER face of the wall by design (1 mm lift).
 */
export function planDecor(course, { seed = 3704 } = {}) {
  const S = makeCourseSampler(course), rnd = mulberry32(seed), rr = (a, b) => a + (b - a) * rnd();
  const plan = { props: [], crowd: [], banners: [], stickers: [], signals: [], posts: [], parts: [], gates: [], platforms: [], overhead: null };
  const taken = [];                                   // {s, r} occupied arc intervals
  const free = (s, r) => taken.every(t => { const d = Math.abs(((s - t.s + S.length * 1.5) % S.length) - S.length / 2); return S.length / 2 - d > t.r + r; });
  const straight = (s, span) => {
    for (let k = -span; k <= span; k += span / 2) { const q = S.at(s + k); if (q.elevated || q.curvature > .14) return false; }
    return true;
  };
  const OUT = (q, off) => ({ x: q.wall[0] + q.nx * (DECOR.wallOuterM + off), z: q.wall[2] + q.nz * (DECOR.wallOuterM + off) });
  const pick = ({ r, off, straightSpan = 0, tries = 90, sMin = 6, sMax = S.length - 4 }) => {
    for (let k = 0; k < tries; k++) {
      const s = rr(sMin, sMax), q = S.at(s);
      if (q.elevated || !free(s, r)) continue;
      if (straightSpan && !straight(s, straightSpan)) continue;
      const o = typeof off === 'number' ? off : rr(off[0], off[1]), p = OUT(q, o);
      if (S.laneClearance(p.x, p.z) < DECOR.laneMarginM + .05) continue;
      taken.push({ s, r });
      // yaw so that local +Z faces the track (inward); y = ground, rise = road surface above ground
      return { s, q, offset: o, x: p.x, y: q.ground, z: p.z, yaw: Math.atan2(-q.nx, -q.nz), rise: Math.max(0, q.wall[1] - q.ground) };
    }
    return null;
  };
  const add = (list, item, extra) => { if (item) list.push({ ...extra, x: item.x, y: item.y, z: item.z, yaw: item.yaw, s: item.s, offset: item.offset }); return item; };

  // Start line: overhead gantry just after the line.
  const start = S.at(1.1);
  plan.overhead = { s: 1.1, x: start.center[0], y: start.center[1] - .004, z: start.center[2],
    yaw: Math.atan2(-start.tx, -start.tz), width: (start.half + .24) * 2 + .3 };
  taken.push({ s: 1.1, r: 1.2 });

  // (1) 8 arch banner gates over straights. Right post outside the outer wall; the other end stands on the
  // median wall top (thin 22 mm post, no collider). Banner hangs from a curved beam, facing oncoming cars.
  const span = (S.length - 16) / 8;
  for (let k = 0; k < 8; k++) {
    const lo = 8 + k * span, it = pick({ r: 2, off: .2, straightSpan: .9, sMin: lo, sMax: lo + span - 1, tries: 400 })
      ?? pick({ r: 2, off: .2, straightSpan: .9, sMin: 8, sMax: S.length - 8, tries: 600 });
    if (!it) continue;
    const q = it.q, top = q.wall[1] + rr(.9, 1.1), lx = q.left[0] - q.nx * .03, lz = q.left[2] - q.nz * .03;
    const A = [it.x, top, it.z], B = [lx, top, lz], lbase = q.left[1] + .3;
    plan.posts.push({ x: it.x, y: q.ground, z: it.z, h: top - q.ground, gate: true });
    plan.posts.push({ x: lx, y: lbase, z: lz, h: top - lbase, gate: true, median: true });
    const N = 10, P = t => [A[0] + (B[0] - A[0]) * t, top + .07 * Math.sin(Math.PI * t), A[2] + (B[2] - A[2]) * t];
    for (let i = 0; i < N; i++) {
      const a = P(i / N), b = P((i + 1) / N), len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      plan.parts.push({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, z: (a[2] + b[2]) / 2, dir: [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        sx: .022, sy: .022, sz: len + .004, color: i % 2 ? 0xffd23f : 0xe63946 });
    }
    const bw = Math.min(1.1, q.half * 2 * .85), bh = bw * .22;
    plan.banners.push({ text: (k * 3 + 1) % BANNER_TEXTS.length, x: (A[0] + B[0]) / 2, y: top - .04 - bh, z: (A[2] + B[2]) / 2, yaw: Math.atan2(-q.tx, -q.tz),
      s: q.s, offset: 0, w: bw, h: bh, bottom: 0, gate: true, tangent: null, sway: rnd() * 6.28 });
    plan.gates.push({ s: q.s, top, rightPost: [it.x, it.z] });
  }

  // Grandstands etc. Tall enough to show above the 0.6 m wall (rise = road surface above ground).
  const placed = (model, count, o) => { for (let i = 0; i < count; i++) { const it = pick(o); if (it) add(plan.props, it, { model, rise: it.rise, height: o.height + it.rise }); } };
  const near = (s0, r) => pick({ r, off: .3, sMin: s0, sMax: s0 + 14, straightSpan: r });
  const g0 = near(S.length - 14, 1.4) ?? near(8, 1.4);
  if (g0) add(plan.props, g0, { model: 'grandStandCovered', rise: g0.rise, height: .5 + g0.rise });
  placed('grandStand', 3, { r: 1.2, off: .3, straightSpan: 1.4, height: .45 });
  placed('grandStandCovered', 1, { r: 1.2, off: .3, straightSpan: 1.4, height: .5 });
  placed('tent', 3, { r: 1, off: .3, straightSpan: .9, height: .4 });
  placed('billboard', 3, { r: .8, off: [.25, .45], straightSpan: .9, height: .55 });
  placed('billboardLow', 2, { r: .8, off: [.25, .45], straightSpan: .9, height: .45 });
  // Banner towers and flags hug the wall and stand clearly above it.
  for (let i = 0; i < 6; i++) { const it = pick({ r: .5, off: [.16, .24] }); if (it) add(plan.props, it, { model: i % 2 ? 'bannerTowerGreen' : 'bannerTowerRed', rise: it.rise, height: it.rise + rr(.95, 1.1) }); }
  for (let i = 0; i < 18; i++) {
    const it = pick({ r: .3, off: [.16, .24], tries: 120 });
    if (it) add(plan.props, it, { model: ['flagCheckers', 'flagRed', 'flagGreen'][i % 3], rise: it.rise, height: it.rise + rr(.9, 1.1) });
  }
  for (let i = 0; i < 12; i++) {                                  // tiny pylons hugging the wall
    const it = pick({ r: .15, off: [.15, .24], tries: 120 });
    if (it) add(plan.props, it, { model: 'pylon', rise: it.rise, height: .17 });
  }
  plan.props.push(...[-1, 1].map(sign => {
    const q = S.at(.2), o = .2, rise = Math.max(0, q.wall[1] - q.ground);
    return { model: sign < 0 ? 'lightRedDouble' : 'lightRed', x: q.wall[0] + q.nx * (DECOR.wallOuterM + o) + q.tx * sign * .5,
      y: q.ground, z: q.wall[2] + q.nz * (DECOR.wallOuterM + o) + q.tz * sign * .5, yaw: Math.atan2(-q.nx, -q.nz), s: q.s, offset: o, rise, height: .45 + rise };
  }));

  // (2) Banners standing on the top edge of the wall (bottom 0.62-0.80 m over the road), face the track.
  for (let i = 0; i < 22; i++) {
    const it = pick({ r: .5, off: .16, straightSpan: .5 });
    if (!it) continue;
    const b = { text: i % BANNER_TEXTS.length, x: it.x, y: it.q.wall[1], z: it.z, yaw: it.yaw, s: it.s, offset: it.offset, w: .7, h: .17,
      bottom: rr(.62, .8), tangent: [it.q.tx, it.q.tz], sway: rnd() * 6.28 };
    plan.banners.push(b);
    for (const sign of [-1, 1]) plan.posts.push({ x: b.x + b.tangent[0] * sign * (b.w / 2 + .01), y: it.q.ground, z: b.z + b.tangent[1] * sign * (b.w / 2 + .01),
      h: it.q.wall[1] - it.q.ground + b.bottom + b.h + .03 });
  }
  for (const p of plan.props.filter(p => p.model.startsWith('grandStand')).slice(0, 3)) {   // banners in front of stands
    plan.banners.push({ text: plan.banners.length % BANNER_TEXTS.length, x: p.x, y: p.y + (p.rise ?? 0), z: p.z, yaw: p.yaw, s: p.s, offset: p.offset,
      w: .44, h: .11, bottom: .02, frontOf: true, tangent: null, sway: rnd() * 6.28 });
  }
  plan.banners.push({ text: 0, x: plan.overhead.x, y: plan.overhead.y + .46, z: plan.overhead.z, yaw: plan.overhead.yaw, s: 1.1, offset: 0,
    w: Math.min(1.1, plan.overhead.width * .8), h: .17, bottom: 0, onGantry: true, tangent: null, sway: 0 });

  // (4) Crowd: viewing platforms (deck 0.62 m over the road, railed) beside the wall top, ~30 spectators.
  let ci = 0;
  const pushCrowd = (x, y, z, yaw, s, offset) => {
    plan.crowd.push({ x, y, z, yaw, s, offset, height: rr(.25, .32), color: BODY_COLORS[Math.floor(rnd() * BODY_COLORS.length)],
      clip: ['Dance_Loop', 'Interact', 'Idle_Talking_Loop', 'Dance_Loop', 'Idle_Loop'][ci % 5], hop: ci % 5 === 4, phase: rnd(), speed: rr(.85, 1.2) });
    ci++;
  };
  for (let i = 0; i < 6; i++) {
    const it = pick({ r: .55, off: .38, straightSpan: .6, tries: 200 });
    if (!it) continue;
    const q = it.q, ax = Math.cos(it.yaw), az = -Math.sin(it.yaw), deckY = q.wall[1] + .62;   // local X axis runs along the wall
    const loc = (lx, lz) => [it.x + ax * lx + Math.sin(it.yaw) * lz, it.z + az * lx + Math.cos(it.yaw) * lz];
    const part = (lx, y, lz, sx, sy, sz, color) => { const [x, z] = loc(lx, lz); plan.parts.push({ x, y, z, yaw: it.yaw, sx, sy, sz, color }); };
    part(0, deckY - .015, 0, .84, .03, .34, 0xb5835a);
    for (const lx of [-.38, .38]) for (const lz of [-.14, .14]) part(lx, (q.ground + deckY - .03) / 2, lz, .03, deckY - .03 - q.ground, .03, 0x4b5563);
    part(0, deckY + .075, .16, .84, .014, .014, 0xffd23f);
    for (const lx of [-.41, 0, .41]) part(lx, deckY + .04, .16, .014, .08, .014, 0xffd23f);
    plan.platforms.push({ s: it.s, x: it.x, z: it.z, deckY });
    for (let k = 0; k < 4; k++) { const [x, z] = loc(-.27 + k * .18, -.03); pushCrowd(x, deckY + .001, z, it.yaw + rr(-.3, .3), it.s, it.offset); }
  }
  for (const st of plan.props.filter(p => p.model.startsWith('grandStand')).slice(0, 2)) {
    const tx = Math.cos(st.yaw), tz = -Math.sin(st.yaw);
    for (let k = -1; k <= 1; k++) pushCrowd(st.x + tx * k * .11, st.y + st.rise + (st.height - st.rise) * .6, st.z + tz * k * .11, st.yaw, st.s, st.offset);
  }

  // Broken traffic lights: 5 (one leans). lamps: 0 red, 1 yellow, 2 green; one dead lamp each.
  for (let i = 0; i < 5; i++) {
    const it = pick({ r: .4, off: [.2, .4], straightSpan: .5 });
    if (it) add(plan.signals, it, { lean: i === 2 ? .38 : 0, dead: Math.floor(rnd() * 3), seed: rnd() * 100, rise: it.rise,
      period: [rr(.6, 2.4), rr(.6, 2.4), rr(.6, 2.4)] });
  }

  // (3) Stickers (0.12-0.20 m): inner face of the outer wall AND of the median wall, 1 mm lift.
  for (let guard = 0; plan.stickers.length < 96 && guard < 4000; guard++) {
    const s = rr(2, S.length - 2), q = S.at(s);
    if (q.curvature > .2) continue;
    const side = plan.stickers.length % 3 === 2 ? 'median' : 'outer';
    if (side === 'median' && q.elevated) continue;
    const base = side === 'outer' ? q.wall : q.left, dir = side === 'outer' ? [-q.nx, -q.nz] : [q.nx, q.nz];
    const decal = plan.stickers.length % DECAL_COUNT, size = rr(.12, .2);
    if (plan.stickers.some(t => t.side === side && Math.hypot(t.x - base[0], t.z - base[2]) < .3)) continue;
    plan.stickers.push({ decal, size, side, rect: [3, 5, 6, 9].includes(decal), x: base[0] + dir[0] * DECOR.stickerLiftM, y: base[1] + size / 2 + .005,
      z: base[2] + dir[1] * DECOR.stickerLiftM, yaw: Math.atan2(dir[0], dir[1]), roll: rr(-.35, .35), s });
  }
  return plan;
}

// ---------------------------------------------------------------------------- canvas art

function makeCanvas(w, h) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function tex(canvas, keep) {
  if (!canvas) return null;
  const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  keep?.add(t); return t;
}

function drawBanner(i) {
  const c = makeCanvas(512, 128); if (!c) return null;
  const g = c.getContext('2d'), [bg, fg] = BANNER_COLORS[i];
  const grad = g.createLinearGradient(0, 0, 512, 128); grad.addColorStop(0, bg); grad.addColorStop(1, '#ffffff');
  g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
  g.fillStyle = 'rgba(255,255,255,.18)';
  for (let x = -128; x < 512; x += 64) { g.beginPath(); g.moveTo(x, 128); g.lineTo(x + 64, 0); g.lineTo(x + 96, 0); g.lineTo(x + 32, 128); g.fill(); }
  g.lineWidth = 8; g.strokeStyle = fg; g.strokeRect(6, 6, 500, 116);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = 74; g.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
  while (g.measureText(BANNER_TEXTS[i]).width > 450 && size > 20) { size -= 4; g.font = `900 ${size}px "Arial Black", Impact, sans-serif`; }
  g.lineJoin = 'round'; g.lineWidth = 12; g.strokeStyle = '#1b1030'; g.strokeText(BANNER_TEXTS[i], 256, 68);
  g.fillStyle = fg; g.fillText(BANNER_TEXTS[i], 256, 68);
  return c;
}

function starPath(g, cx, cy, ro, ri, pts = 5) {
  g.beginPath();
  for (let k = 0; k < pts * 2; k++) { const r = k % 2 ? ri : ro, a = -Math.PI / 2 + k * Math.PI / pts; g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
  g.closePath();
}
function shieldPath(g, x, y, w, h) {
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + w, y); g.lineTo(x + w, y + h * .55);
  g.quadraticCurveTo(x + w, y + h * .9, x + w / 2, y + h); g.quadraticCurveTo(x, y + h * .9, x, y + h * .55); g.closePath();
}
/** 10 generic decals (invented marks only; no real company logos or trademarks). */
function drawDecal(i) {
  const rect = [3, 5, 6, 9].includes(i), c = makeCanvas(rect ? 256 : 192, 192); if (!c) return null;
  const g = c.getContext('2d'), W = c.width, H = c.height; g.textAlign = 'center'; g.textBaseline = 'middle';
  const label = (t, y, px, fill = '#fff', stroke = '#1b1030') => { g.font = `900 ${px}px "Arial Black", Impact, sans-serif`; g.lineJoin = 'round';
    g.lineWidth = px / 5; g.strokeStyle = stroke; g.strokeText(t, W / 2, y); g.fillStyle = fill; g.fillText(t, W / 2, y); };
  const rim = (w = 8) => { g.lineWidth = w; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 3; g.strokeStyle = '#1b1030'; g.stroke(); };
  switch (i) {
    case 0: g.fillStyle = '#e63946'; g.beginPath(); g.arc(96, 96, 88, 0, 7); g.fill(); rim(); label('GP', 72, 56); label('07', 128, 62, '#ffd23f'); break;
    case 1: g.fillStyle = '#ffd23f'; starPath(g, 96, 100, 92, 40); g.fill(); rim(7); label('1ST', 104, 44, '#e63946', '#fff'); break;
    case 2: g.fillStyle = '#1d4ed8'; shieldPath(g, 14, 8, 164, 176); g.fill(); rim(); label('RACE', 70, 38); label('CLUB', 112, 38, '#ffd23f'); break;
    case 3: g.fillStyle = '#fff'; g.fillRect(8, 24, W - 16, 144); for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) if ((x + y) % 2) { g.fillStyle = '#111'; g.fillRect(8 + x * 24, 24 + y * 24, 24, 24); }
      g.beginPath(); g.rect(8, 24, W - 16, 144); rim(8); break;
    case 4: g.fillStyle = '#06d6a0'; g.beginPath(); g.arc(96, 96, 88, 0, 7); g.fill(); rim(); label('TURBO', 96, 38, '#fff'); break;
    case 5: g.fillStyle = '#ff7b00'; g.fillRect(6, 40, W - 12, 112); for (let x = -80; x < W; x += 44) { g.fillStyle = '#ffd23f'; g.beginPath(); g.moveTo(x, 152); g.lineTo(x + 24, 152); g.lineTo(x + 70, 40); g.lineTo(x + 46, 40); g.fill(); }
      g.beginPath(); g.rect(6, 40, W - 12, 112); rim(); label('NO.1', 96, 64); break;
    case 6: g.fillStyle = '#7209b7'; shieldPath(g, 14, 8, 164, 176); g.fill(); rim(); label('FAST', 70, 40); label('88', 124, 66, '#ffd23f'); break;
    case 7: g.save(); g.beginPath(); g.arc(96, 96, 88, 0, 7); g.clip(); g.fillStyle = '#1e88e5'; g.fillRect(0, 0, 192, 64); g.fillStyle = '#fff'; g.fillRect(0, 64, 192, 64); g.fillStyle = '#e53935'; g.fillRect(0, 128, 192, 64); g.restore();
      g.beginPath(); g.arc(96, 96, 88, 0, 7); rim(); break;
    case 8: g.fillStyle = '#00b4d8'; starPath(g, 96, 100, 92, 52, 6); g.fill(); rim(7); label('99', 100, 56, '#fff'); break;
    default: g.fillStyle = '#111827'; g.fillRect(6, 52, W - 12, 88); g.beginPath(); g.rect(6, 52, W - 12, 88); rim(); label('SPEED', 82, 38, '#ffd23f'); label('KING', 118, 30, '#fff', '#111827'); break;
  }
  return c;
}

// ---------------------------------------------------------------------------- builder

export class RaceDecor {
  /** @param {object} o { track, scene?, root, loadAssets } */
  constructor({ course, root, loadAssets = typeof document !== 'undefined', baseUrl }) {
    this.course = course; this.root = new THREE.Group(); this.root.name = 'D37.4 decor (visual only, no colliders)';
    root?.add(this.root);
    this.plan = planDecor(course);
    this.disposed = false; this.clock = 0;
    this.geometries = new Set(); this.materials = new Set(); this.textures = new Set();
    this.mixers = []; this.crowdActors = []; this.models = {}; this.loaded = false;
    this._d = new THREE.Object3D();
    this.counts = { props: this.plan.props.length, crowd: this.plan.crowd.length, banners: this.plan.banners.length,
      stickers: this.plan.stickers.length, signals: this.plan.signals.length };
    this.buildBanners(); this.buildStickers(); this.buildSignals();
    if (loadAssets) this.load(baseUrl).catch(e => console.warn('decor assets failed', e));
  }

  mat(m) { this.materials.add(m); return m; }
  geo(g) { this.geometries.add(g); return g; }

  buildBanners() {
    const { banners, posts } = this.plan, plane = this.geo(new THREE.PlaneGeometry(1, 1, 8, 1));
    this.bannerMeshes = [];
    for (let t = 0; t < BANNER_TEXTS.length; t++) {
      const list = banners.filter(b => b.text === t); if (!list.length) continue;
      const map = tex(drawBanner(t), this.textures);
      const mesh = new THREE.InstancedMesh(plane, this.mat(new THREE.MeshBasicMaterial({ map, color: map ? 0xffffff : 0xffcc33, side: THREE.DoubleSide })), list.length);
      mesh.name = `Banner ${BANNER_TEXTS[t]}`; mesh.frustumCulled = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.userData.list = list; this.bannerMeshes.push(mesh); this.root.add(mesh);
    }
    const box = this.geo(new THREE.BoxGeometry(1, 1, 1)), all = [];
    for (const p of posts) all.push({ x: p.x, y: p.y + p.h / 2, z: p.z, yaw: 0, sx: .014, sy: p.h, sz: .014, color: p.gate ? 0xe9eef2 : 0x9aa6b2 });
    all.push(...this.plan.parts);
    const m = new THREE.InstancedMesh(box, this.mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .6, metalness: .2 })), Math.max(1, all.length));
    m.name = 'Banner posts, gate beams and viewing platforms';
    const qd = new THREE.Quaternion(), zAxis = new THREE.Vector3(0, 0, 1), dv = new THREE.Vector3(), col = new THREE.Color();
    all.forEach((p, i) => {
      const d = this._d; d.position.set(p.x, p.y, p.z);
      if (p.dir) { dv.set(...p.dir).normalize(); d.quaternion.copy(qd.setFromUnitVectors(zAxis, dv)); } else d.rotation.set(0, p.yaw || 0, 0);
      d.scale.set(p.sx, p.sy, p.sz); d.updateMatrix(); m.setMatrixAt(i, d.matrix); m.setColorAt(i, col.set(p.color));
    });
    m.count = all.length; m.frustumCulled = false; this.root.add(m);
    this.updateBanners(0);
  }

  updateBanners(t) {
    for (const mesh of this.bannerMeshes) {
      mesh.userData.list.forEach((b, i) => {
        const d = this._d, swing = Math.sin(t * 2.1 + b.sway) * .05 + Math.sin(t * 5.3 + b.sway * 2) * .015;
        d.position.set(b.x, b.y + b.bottom + b.h / 2 + (b.onGantry ? 0 : 0), b.z);
        d.rotation.set(Math.sin(t * 1.7 + b.sway) * .04, b.yaw + Math.PI + swing, 0, 'YXZ');
        // plane faces +Z; yaw is the direction toward the track. Face the track:
        d.rotation.y = b.yaw + swing;
        d.scale.set(b.w, b.h, 1); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  buildStickers() {
    const plane = this.geo(new THREE.PlaneGeometry(1, 1));
    this.stickerMeshes = [];
    for (let k = 0; k < DECAL_COUNT; k++) {
      const list = this.plan.stickers.filter(s => s.decal === k); if (!list.length) continue;
      const canvas = drawDecal(k), map = tex(canvas, this.textures);
      const material = this.mat(new THREE.MeshBasicMaterial({ map, color: map ? 0xffffff : 0xffd23f, transparent: true, alphaTest: .05, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      const mesh = new THREE.InstancedMesh(plane, material, list.length); mesh.name = `Sticker decal ${k}`; mesh.renderOrder = 5;
      list.forEach((s, i) => {
        const aspect = canvas ? canvas.width / canvas.height : 1, d = this._d;
        d.position.set(s.x, s.y, s.z); d.rotation.set(0, s.yaw, 0); d.rotateZ(s.roll);
        d.scale.set(s.size * aspect * (s.rect ? .8 : 1), s.size, 1); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true; mesh.frustumCulled = false; this.root.add(mesh); this.stickerMeshes.push(mesh);
    }
  }

  buildSignals() {
    const sig = this.plan.signals, box = this.geo(new THREE.BoxGeometry(1, 1, 1)), sphere = this.geo(new THREE.SphereGeometry(1, 10, 8));
    const post = new THREE.InstancedMesh(box, this.mat(new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: .7 })), sig.length * 2);
    post.name = 'Broken traffic light posts and housings';
    this.lamps = new THREE.InstancedMesh(sphere, this.mat(new THREE.MeshBasicMaterial({ color: 0xffffff })), sig.length * 3);
    this.lamps.name = 'Broken traffic light lamps'; this.lamps.frustumCulled = false;
    this.lampData = [];
    const base = new THREE.Matrix4(), local = new THREE.Matrix4(), d = this._d;
    sig.forEach((s, i) => {
      const root = new THREE.Object3D(); root.position.set(s.x, s.y + (s.rise ?? 0), s.z); root.rotation.set(0, s.yaw, s.lean); root.updateMatrix(); base.copy(root.matrix);
      const put = (mesh, idx, pos, scale) => { d.position.set(...pos); d.rotation.set(0, 0, 0); d.scale.set(...scale); d.updateMatrix();
        local.multiplyMatrices(base, d.matrix); mesh.setMatrixAt(idx, local); };
      put(post, i * 2, [0, .17, 0], [.014, .34, .014]);
      put(post, i * 2 + 1, [0, .41, 0], [.07, .17, .045]);
      for (let k = 0; k < 3; k++) { put(this.lamps, i * 3 + k, [0, .47 - k * .052, .03], [.018, .018, .012]); this.lampData.push({ dead: s.dead === k, period: s.period[k], seed: s.seed + k * 7.3, color: [0xff3030, 0xffc400, 0x35e06b][k] }); }
    });
    post.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true;
    this.lamps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(sig.length * 9), 3);
    this.lamps.instanceMatrix.needsUpdate = true; this.lampSlot = [...this.lampData];
    this.root.add(post, this.lamps); this.updateLamps(0);
  }

  updateLamps(t) {
    const c = new THREE.Color();
    this.lampData.forEach((l, i) => {
      // irregular blink: sum of two incommensurate square-ish waves; the dead lamp stays dark
      const on = !l.dead && (Math.sin(t * (3.1 / l.period) + l.seed) + Math.sin(t * 7.7 + l.seed * 1.9)) > -.35 && Math.sin(t * 1.3 + l.seed * 3.1) > -.7;
      c.set(l.color); if (!on) c.multiplyScalar(.07);
      this.lamps.setColorAt(i, c);
    });
    this.lamps.instanceColor.needsUpdate = true;
  }

  async load(baseUrl) {
    const [{ GLTFLoader }, { clone: cloneSkinned }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'), import('three/addons/utils/SkeletonUtils.js')]);
    if (this.disposed) return;
    const base = baseUrl ?? new URL(`${import.meta.env.BASE_URL}assets/props/`, document.baseURI).href;
    const loader = new GLTFLoader(), need = [...new Set(this.plan.props.map(p => p.model).concat(this.plan.overhead ? ['overhead'] : []))];
    const [spectator, ...glbs] = await Promise.all([loader.loadAsync(`${base}crowd/spectator.glb`).catch(() => null),
      ...need.map(name => loader.loadAsync(`${base}racing/${name}.glb`).then(g => [name, g]).catch(() => null))]);
    if (this.disposed) return;
    for (const entry of glbs) if (entry) this.addProps(entry[0], entry[1]);
    if (spectator) this.addCrowd(spectator, cloneSkinned);
    this.loaded = true;
  }

  addProps(name, gltf) {
    const list = this.plan.props.filter(p => p.model === name);
    if (name === 'overhead') list.push({ ...this.plan.overhead, model: 'overhead', gantry: true });
    if (!list.length) return;
    const scene = gltf.scene; scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const norm = new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z);
    const meshes = []; scene.traverse(o => { if (o.isMesh) meshes.push(o); });
    const count = list.length, m4 = new THREE.Matrix4(), place = new THREE.Matrix4(), rel = new THREE.Matrix4();
    for (const src of meshes) {
      let material = src.material;
      if (name.startsWith('billboard') && material.map) {          // swap the kit's fictional ad for our own banner art
        const art = tex(drawBanner(3), this.textures); if (art) { material = material.clone(); material.map = art; material.color.set(0xffffff); }
      }
      const inst = new THREE.InstancedMesh(src.geometry, material, count); inst.name = `Decor ${name}/${src.name}`;
      this.geometries.add(src.geometry); (Array.isArray(material) ? material : [material]).forEach(m => this.materials.add(m));
      rel.multiplyMatrices(norm, src.matrixWorld);
      list.forEach((p, i) => {
        const s = (p.gantry ? p.width / size.x : (p.height ?? size.y) / size.y);
        const d = this._d; d.position.set(p.x, p.y, p.z); d.rotation.set(0, p.yaw + (FRONT_FIX[name] ?? 0), 0); d.scale.setScalar(s); d.updateMatrix();
        place.copy(d.matrix); m4.multiplyMatrices(place, rel); inst.setMatrixAt(i, m4);
      });
      inst.instanceMatrix.needsUpdate = true; inst.frustumCulled = false; this.root.add(inst);
    }
  }

  addCrowd(gltf, cloneSkinned) {
    const clips = Object.fromEntries(gltf.animations.map(a => [a.name, a]));
    gltf.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(gltf.scene), h = box.getSize(new THREE.Vector3()).y || 1.8;
    const shared = new Map();                                     // one material per body colour
    for (const p of this.plan.crowd) {
      const root = cloneSkinned(gltf.scene), holder = new THREE.Group();
      root.traverse(o => { if (o.isMesh) {
        o.frustumCulled = false; o.castShadow = false;
        if (o.material?.name === 'M_Main') {
          if (!shared.has(p.color)) { const mm = o.material.clone(); mm.color.set(p.color); this.mat(mm); shared.set(p.color, mm); }
          o.material = shared.get(p.color);
        }
      } });
      const s = p.height / h; root.scale.setScalar(s); root.position.y = -box.min.y * s;
      holder.add(root); holder.position.set(p.x, p.y, p.z); holder.rotation.y = p.yaw; this.root.add(holder);
      const mixer = new THREE.AnimationMixer(root), clip = clips[p.clip] ?? clips.Idle_Loop;
      if (clip) { const a = mixer.clipAction(clip); a.timeScale = p.speed; a.play(); mixer.setTime(p.phase * clip.duration); }
      this.mixers.push(mixer); this.crowdActors.push({ holder, base: p.y, hop: p.hop, phase: p.phase * 6.28 });
    }
  }

  update(dt) {
    if (this.disposed) return;
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, .1) : 0;
    this.updateBanners(this.clock);
    this._lampAcc = (this._lampAcc ?? 0) + dt;
    if (this._lampAcc > .08) { this._lampAcc = 0; this.updateLamps(this.clock); }
    this._mixAcc = (this._mixAcc ?? 0) + dt;
    if (this._mixAcc >= 1 / 30) { for (const m of this.mixers) m.update(this._mixAcc); this._mixAcc = 0; }
    for (const a of this.crowdActors) if (a.hop) a.holder.position.y = a.base + Math.abs(Math.sin(this.clock * 5.5 + a.phase)) * .025;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const m of this.mixers) { m.stopAllAction(); m.uncacheRoot(m.getRoot()); }
    this.root.traverse(o => { o.skeleton?.dispose?.(); });
    this.root.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.root.clear(); this.mixers.length = 0; this.crowdActors.length = 0;
  }
}

// Kenney models: extra yaw so that the "front" faces the track (tuned from screenshots).
const FRONT_FIX = { grandStand: 0, grandStandCovered: 0, tent: 0, billboard: 0, billboardLow: 0, overhead: 0 };
