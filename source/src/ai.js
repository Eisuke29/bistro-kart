import { vehicleBasis } from './vehicleAxes.js';
import { ARCADE, clamp, steeringYawCap, yawSpeedScale } from './arcade-motion.js';

export const AI_SPEED_FACTORS = Object.freeze([0.80, 0.84, 0.88]);
export const AI_SPEEDS = Object.freeze(AI_SPEED_FACTORS.map(factor => factor * (ARCADE?.maxSpeed ?? 6.0)));
export const AI_SPEED_CAP = 4.4;
export const AI_REACTION_DELAYS = Object.freeze([0.15, 0.30, 0.45]);
export const LANE_COLUMN_FACTORS = Object.freeze([-0.70, -0.233, 0.233, 0.70]);
export const AI_SIDE_CLEARANCE = 0.171;
export const AI_LATERAL_SPEED = 0.55;
export const AI_WALL_MARGIN = 0.17; // car half width 0.079m + 0.09m run-off
export const AI_DECISION_INTERVAL = 1.2;
export const AI_COLUMN_PERIOD = 3.5;
export function laneColumns(halfWidth = 0.45) {
  const width = Number.isFinite(halfWidth) && halfWidth > 0 ? halfWidth : 0.45;
  return LANE_COLUMN_FACTORS.map(factor => factor * width);
}
// Kept for existing debug clients; runtime uses the local-width helper above.
export const LANE_COLUMNS = Object.freeze(laneColumns());
const COLUMN_SEQUENCE = [0, 1, 3, 2];

/**
 * D37.5 pack controller (upstream design). AIs ride in fixed slots around the player and match the player's pace:
 *   cap = playerSpeed(0.5s smoothed) + 0.8 * (slot - gap), gap = AI progress - player progress [m]
 *   slots = [-1.2, +0.8, +2.2] m; clamp to [floor, 4.6]; floor = 0 when more than 0.5 m past its slot, else 0.6.
 *   Final 40 m of the race for the player: fixed honest speeds [3.8, 3.95, 4.1] so skill decides the finish.
 */
export const AI_PACK_SLOTS = Object.freeze([-1.2, 0.8, 2.2]);
export const AI_PACK_GAIN = 0.8;
export const AI_PACK_MAX = 5.0;
export const AI_FINAL_STRETCH = 40;
export const AI_FINAL_SPEEDS = Object.freeze([3.8, 3.95, 4.1]);
export function packSpeedCap({ aiIndex = 0, signedGap = 0, playerSpeed = 0, playerRemaining = Infinity } = {}) {
  const i = clamp(Math.round(aiIndex), 0, 2);
  if (playerRemaining <= AI_FINAL_STRETCH) return AI_FINAL_SPEEDS[i];
  const slot = AI_PACK_SLOTS[i];
  const floor = signedGap > slot + 0.5 ? 0 : 0.6;
  return clamp(Math.max(0, playerSpeed) + AI_PACK_GAIN * (slot - signedGap), floor, AI_PACK_MAX);
}

export function adaptiveSpeedCap(base, signedGap) {
  const factor = signedGap > 1.5 ? 1 - 0.40 * clamp((signedGap - 1.5) / 5, 0, 1)
    : signedGap < -1.5 ? 1 + 0.20 * clamp((-signedGap - 1.5) / 5, 0, 1) : 1;
  return Math.min(AI_SPEED_CAP, base * factor);
}

export function createAIState(index, aiIndex = 0, halfWidth = 0.45) {
  const column = clamp(index, 0, 3);
  return { column, desiredColumn: column, side: laneColumns(halfWidth)[column], speedCap: AI_SPEEDS[aiIndex] ?? AI_SPEEDS[1],
    lastDecision: -Infinity, sequenceStep: 0, nextSequenceAt: (AI_REACTION_DELAYS[aiIndex] ?? 0.30) + AI_COLUMN_PERIOD,
    reacting: true, avoidingObstacle: false, obstacleAvoidances: 0, hopNeeded: false };
}

const blocksSide = (feature, side, distance) => feature.along >= 0 && feature.along <= distance
  // D37.5: margin = kart half width (78.75 mm) + 60 mm, so a column that merely grazes the box counts as blocked.
  && Math.abs((feature.lateral ?? feature.offset ?? 0) - side) < (feature.halfWidth ?? (feature.width ?? 0.22) * 0.5) + ARCADE.halfWidth + 0.06;

export function columnIsSafe(column, traffic, halfWidth = 0.45, taper = 1, obstacles = []) {
  if (column < 0 || column >= LANE_COLUMNS.length || !Number.isInteger(column)) return false;
  const side = laneColumns(halfWidth)[column] * taper;
  return !traffic.some(other => Math.abs(other.along) <= 0.45 && Math.abs(other.lateral - side) < AI_SIDE_CLEARANCE)
    && !obstacles.some(obstacle => blocksSide(obstacle, side, 2.5));
}

/** Persistent column decisions and speed-only adaptation; no pose/progress writes. */
export function advanceAIPlan(previous, { index, aiIndex, elapsed, signedGap, traffic = [], obstacles = [], ramps = [], curvature = 0, halfWidth = 0.45, sideLimit = Infinity, dt, playerSpeed, playerRemaining }) {
  const state = { ...previous };
  const base = AI_SPEEDS[aiIndex] ?? AI_SPEEDS[1];
  const delay = AI_REACTION_DELAYS[aiIndex] ?? 0.30;
  const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
  const targetCap = Number.isFinite(playerSpeed) ? packSpeedCap({ aiIndex, signedGap, playerSpeed, playerRemaining }) : adaptiveSpeedCap(base, signedGap);
  state.speedCap += (targetCap - state.speedCap) * (1 - Math.exp(-step / 0.4));
  state.avoidingObstacle = false;
  state.hopNeeded = false;
  state.reacting = elapsed + 1e-8 < delay;
  if (state.reacting) return state;
  if (elapsed >= state.nextSequenceAt) {
    state.sequenceStep += 1;
    let sequenceIndex = (index + state.sequenceStep) % COLUMN_SEQUENCE.length;
    if (COLUMN_SEQUENCE[sequenceIndex] === state.column) sequenceIndex = (sequenceIndex + 1) % COLUMN_SEQUENCE.length;
    state.desiredColumn = COLUMN_SEQUENCE[sequenceIndex];
    state.nextSequenceAt += AI_COLUMN_PERIOD * (1 + Math.floor((elapsed - state.nextSequenceAt) / AI_COLUMN_PERIOD));
  }
  const columns = laneColumns(halfWidth);
  // D37 columns are exact local-half-width factors, including on bends.
  const taper = 1;
  if (aiIndex === 0 || aiIndex === 2) {
    const ramp = ramps.filter(entry => entry.along >= 0 && entry.along <= 12).sort((a, b) => a.along - b.along)[0];
    if (ramp) state.desiredColumn = columns.reduce((best, side, column) =>
      Math.abs(side - (ramp.lateral ?? ramp.offset ?? 0)) < Math.abs(columns[best] - (ramp.lateral ?? ramp.offset ?? 0)) ? column : best, 0);
  }
  const safeColumns = columns.map((side, column) => column).filter(column => columnIsSafe(column, traffic, halfWidth, taper, obstacles));
  const blocked = obstacles.some(obstacle => blocksSide(obstacle, columns[state.column], 2.5));
  if (blocked && safeColumns.length) {
    // Pass the obstacle on the side the car is already on; never sweep sideways through it.
    const blocker = obstacles.filter(obstacle => blocksSide(obstacle, columns[state.column], 2.5)).sort((a, b) => a.along - b.along)[0];
    const sideOfBlocker = Math.sign(state.side - (blocker.lateral ?? blocker.offset ?? 0)) || Math.sign(columns[state.column] - (blocker.lateral ?? blocker.offset ?? 0)) || 1;
    const sameSide = safeColumns.filter(column => Math.sign(columns[column] - (blocker.lateral ?? blocker.offset ?? 0)) === sideOfBlocker);
    const chosen = (sameSide.length ? sameSide : safeColumns).sort((a, b) => Math.abs(columns[a] - state.side) - Math.abs(columns[b] - state.side) || a - b)[0];
    if (chosen !== state.column) {
      state.column = chosen; state.lastDecision = elapsed; state.avoidingObstacle = true;
      state.obstacleAvoidances = (state.obstacleAvoidances ?? 0) + 1;
    }
  } else if (elapsed - state.lastDecision >= AI_DECISION_INTERVAL && Math.abs(state.side - columns[state.column]) < 0.015) {
    const leader = traffic.some(other => other.along >= 0.25 && other.along <= 1.6 && Math.abs(other.lateral - state.side) < AI_SIDE_CLEARANCE);
    const desiredDirection = Math.sign(state.desiredColumn - state.column);
    const preferred = desiredDirection || aiPreferredSide(index);
    const adjacent = [state.column + preferred, state.column - preferred];
    const chosen = leader ? adjacent.find(column => safeColumns.includes(column))
      : desiredDirection && safeColumns.includes(state.column + desiredDirection) ? state.column + desiredDirection : undefined;
    if (Number.isInteger(chosen)) { state.column = chosen; state.lastDecision = elapsed; }
  }
  // No safe column, or a moving box (faster sideways than the 0.55m/s lane change) about to reach the car's side: hop it.
  // D37.5: also hop any box still in the car's own path within 0.6 m (a late lane change cannot clear it) so an AI never wedges.
  state.hopNeeded = obstacles.some(obstacle => ['bump', 'obstacle'].includes(obstacle.kind)
    && ((blocksSide(obstacle, state.side, 0.9) && (!safeColumns.length || (obstacle.moving && obstacle.lead === 0)))
      || (obstacle.kind === 'obstacle' && blocksSide(obstacle, state.side, 0.6))));
  // Keep the car body off a narrowing wall: the column is the wish, sideLimit the geometry.
  const limit = Math.max(0.05, sideLimit);
  const target = clamp(columns[state.column] * taper, -limit, limit);
  state.side += clamp(target - state.side, -AI_LATERAL_SPEED * step, AI_LATERAL_SPEED * step);
  return state;
}

/** Pure pursuit expressed as yaw rate, fitted to the same arcade steering cap. */
export function purePursuitSteer(yaw, position, target, forwardSpeed, { heldSeconds = ARCADE?.holdFull ?? 0, boost = false, boostActive = boost } = {}) {
  if (![yaw, ...position, ...target, forwardSpeed].every(Number.isFinite)) return 0;
  const { forward, right } = vehicleBasis(yaw);
  const dx = target[0] - position[0];
  const dz = target[2] - position[2];
  const localRight = dx * right.x + dz * right.z;
  const localForward = dx * forward.x + dz * forward.z;
  const distanceSquared = dx * dx + dz * dz;
  if (distanceSquared < 1e-8) return 0;
  if (localForward < -0.05) return Math.sign(-localRight || 1);
  const speed = Math.max(0.45, Math.abs(forwardSpeed));
  const rate = -2 * speed * localRight / Math.max(0.09, distanceSquared);
  const available = (steeringYawCap?.(heldSeconds, { speed, boost: boostActive }) ?? 2.6) * Math.max(0.35, yawSpeedScale(speed));
  return clamp(rate / available, -1, 1);
}

export function aiLookahead(speed) { return clamp(0.45 + Math.max(0, speed) * 0.22, 0.6, 2.1); }

export const AI_CURVE = Object.freeze({ lateralMargin: 0.85, smoothingMeters: 0.6, minSpeed: 1.6, brakeDeceleration: 6.0, previewMeters: 12 });

/** Largest speed v with v*kappa <= 0.85*steeringYawCap(v); Infinity on near-straight sections. */
export function curvatureSpeed(kappa) {
  const k = Math.abs(kappa);
  if (!Number.isFinite(k) || k < 1e-3) return Infinity;
  const excess = (v) => v * k - AI_CURVE.lateralMargin * steeringYawCap(undefined, { speed: v, boost: false });
  let low = 0;
  let high = 100;
  if (excess(high) <= 0) return Infinity;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (excess(mid) <= 0) low = mid; else high = mid;
  }
  return low;
}

const curveProfiles = new WeakMap();
function pointCurvature(points, i) {
  const n = points.length;
  const a = points[(i - 1 + n) % n], b = points[i], c = points[(i + 1) % n];
  const ab = Math.hypot(b[0] - a[0], b[2] - a[2]), bc = Math.hypot(c[0] - b[0], c[2] - b[2]), ac = Math.hypot(c[0] - a[0], c[2] - a[2]);
  const cross = Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]));
  return ab * bc * ac > 1e-12 ? 2 * cross / (ab * bc * ac) : 0;
}

/** Per-point curve speed from raceTrack.curvatures (1/m) or a 3-point circle, max-smoothed over +-0.6m. */
export function curveSpeedProfile(course) {
  const cached = curveProfiles.get(course);
  if (cached) return cached;
  const { points } = course;
  const n = points.length;
  const given = course.raceTrack?.curvatures;
  const kappa = points.map((_, i) => Number.isFinite(given?.[i]) ? Math.abs(given[i]) : pointCurvature(points, i));
  const seg = points.map((p, i) => Math.hypot(points[(i + 1) % n][0] - p[0], points[(i + 1) % n][2] - p[2]));
  const smoothed = kappa.map((value, i) => {
    let best = value;
    for (const direction of [1, -1]) {
      let distance = 0;
      for (let step = 1; step < n; step += 1) {
        const j = ((i + direction * step) % n + n) % n;
        distance += direction > 0 ? seg[(j - 1 + n) % n] : seg[j];
        if (distance > AI_CURVE.smoothingMeters) break;
        best = Math.max(best, kappa[j]);
      }
    }
    return best;
  });
  const profile = smoothed.map(curvatureSpeed);
  curveProfiles.set(course, profile);
  return profile;
}

/** Curvature-based speed with a 6 m/s2 braking preview over 12 m; targetSpeeds are not used. */
export function speedWithBrakingPreview(course, progress, position, horizon = AI_CURVE.previewMeters, maximum = ARCADE.maxSpeed) {
  const { points } = course;
  const count = points.length;
  const profile = curveSpeedProfile(course);
  const next = progress.nextGateIndex;
  const start = (next - 1 + count) % count;
  const a = points[start];
  const b = points[next];
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const lengthSquared = dx * dx + dz * dz;
  const fraction = lengthSquared > 1e-9
    ? clamp(((position[0] - a[0]) * dx + (position[2] - a[2]) * dz) / lengthSquared, 0, 1) : 0;
  const startSpeed = Math.min(profile[start], maximum);
  const nextSpeed = Math.min(profile[next], maximum);
  let desired = Math.min(maximum, startSpeed + (nextSpeed - startSpeed) * fraction);
  const lengthAt = (index) => Math.hypot(points[(index + 1) % count][0] - points[index][0], points[(index + 1) % count][2] - points[index][2]);
  let distance = lengthAt(start) * (1 - fraction);
  let gate = next;
  for (let steps = 0; steps < count && distance <= horizon; steps += 1) {
    const limit = Math.min(profile[gate], maximum);
    desired = Math.min(desired, Math.sqrt(limit * limit + 2 * AI_CURVE.brakeDeceleration * distance));
    distance += lengthAt(gate);
    gate = (gate + 1) % count;
  }
  // The 1.6 m/s curve floor never overrides a lower pack cap (an AI waiting for the player may stop).
  return Math.min(maximum, Math.max(desired, AI_CURVE.minSpeed));
}

export function controlsForSpeed(speed, targetSpeed) {
  if (!Number.isFinite(speed) || !Number.isFinite(targetSpeed)) return { throttle: 0, brake: 0 };
  const delta = Math.max(0, targetSpeed) - Math.max(0, speed);
  return {
    throttle: delta > 0.04 ? clamp(delta / 0.85, 0.08, 1) : 0,
    brake: delta < -0.16 ? clamp(-delta / 1.25, 0.12, 1) : 0,
  };
}

export function aiPreferredSide(index) {
  // Fixed integer hash: a restart always produces the same traffic choices.
  const seed = (Math.imul(index + 11, 1664525) + 1013904223) >>> 0;
  return seed & 1 ? 1 : -1;
}
