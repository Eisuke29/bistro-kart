import { vehicleBasis } from './vehicleAxes.js';

export const RACER_SCALE = 0.45;

export const ARCADE = Object.freeze({
  visualScale: RACER_SCALE,
  maxSpeed: 4.2,
  boostSpeed: 5.6,
  aiCatchupMax: 5.0,
  reverseSpeed: 1.3,
  accelerationBase: 5.0,
  accelerationTaper: 0.45,
  coastDeceleration: 1.8,
  brakeDeceleration: 8,
  steerAttack: 0.10,
  steerRelease: 0.08,
  steerHoldMin: 0.35,
  steerHoldSeconds: 0.35,
  yawRateLow: 1.5,
  yawRateHigh: 1.1,
  yawRateBoost: 1.0,
  yawLowSpeed: 1.4,
  yawFullSpeed: 0.4,
  turnSpeedFloor: 0.9,
  skin: 0.0009,
  halfWidth: 0.07875,
  halfHeight: 0.027,
  halfLength: 0.1215,
  centerHeight: 0.036,
  contactCorrection: 0.027,
});

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const approach = (value, target, amount) => value < target
  ? Math.min(target, value + amount) : Math.max(target, value - amount);
const wrapYaw = (yaw) => Math.atan2(Math.sin(yaw), Math.cos(yaw));
export const motionDt = (dt) => clamp(finite(dt), 0, 0.1);

export function createArcadeState(yaw = 0) {
  return { yaw: wrapYaw(finite(yaw)), speed: 0, steer: 0, heldDirection: 0, heldSeconds: 0, stopSeconds: 0, yawRate: 0 };
}

/** D37.4 long-press steering: 35% on the first frame, 100% after steerHoldSeconds (smoothstep). No argument = full effect. */
export function heldTurnAmount(heldSeconds) {
  if (heldSeconds === undefined) return 1;
  const t = clamp((Number.isNaN(heldSeconds) ? 0 : heldSeconds) / ARCADE.steerHoldSeconds, 0, 1);
  return t >= 1 ? 1 : ARCADE.steerHoldMin + (1 - ARCADE.steerHoldMin) * t * t * (3 - 2 * t);
}

// The optional object also accepts legacy (heldSeconds, { speed, boost }) callers.
export function steeringYawCap(speed = 0, options = {}) {
  const boost = typeof options === 'boolean' ? options : options.boost;
  if (boost) return ARCADE.yawRateBoost;
  const velocity = Math.abs(finite(typeof options === 'object' ? options.speed : undefined, finite(speed)));
  const t = clamp((velocity - ARCADE.yawLowSpeed) / (ARCADE.maxSpeed - ARCADE.yawLowSpeed), 0, 1);
  return ARCADE.yawRateLow + (ARCADE.yawRateHigh - ARCADE.yawRateLow) * t;
}

export function yawSpeedScale(speed) { return clamp(Math.abs(finite(speed)) / ARCADE.yawFullSpeed, 0, 1); }

/** Body-frame controls only: mouse/camera orientation is deliberately absent. */
export function advanceArcadeMotion(previous, controls = {}, dt, { boostActive = false, speedLimit, previewSpeed = Infinity, aiCatchup = false } = {}) {
  const state = { ...createArcadeState(previous?.yaw), ...previous };
  for (const key of ['yaw', 'speed', 'steer', 'heldDirection', 'heldSeconds', 'stopSeconds', 'yawRate']) state[key] = finite(state[key]);
  const step = motionDt(dt);
  if (!step) return { state, delta: [0, 0, 0] };

  const throttle = clamp(finite(controls.throttle), 0, 1);
  const brake = clamp(finite(controls.brake), 0, 1);
  const input = clamp(finite(controls.steer), -1, 1);
  const direction = Math.abs(input) > 0.025 ? Math.sign(input) : 0;
  state.heldSeconds = direction && direction === state.heldDirection ? state.heldSeconds + step : direction ? step : 0;
  state.heldDirection = direction;
  // Players ramp the steering effect over the first 0.35s of a held direction; AI (aiCatchup) always uses gain 1.
  const target = aiCatchup ? input : input * heldTurnAmount(state.heldSeconds);
  const release = !direction || (Math.sign(state.steer) === direction && Math.abs(target) < Math.abs(state.steer));
  state.steer = approach(state.steer, target, step / (release ? ARCADE.steerRelease : ARCADE.steerAttack));

  // D37.2: an AI's explicit catch-up limit may exceed maxSpeed (never above aiCatchupMax); players stay at max/boost.
  const maximum = boostActive ? ARCADE.boostSpeed
    : aiCatchup ? Math.max(ARCADE.maxSpeed, Math.min(ARCADE.aiCatchupMax, finite(speedLimit, ARCADE.maxSpeed))) : ARCADE.maxSpeed;
  let targetLimit = clamp(finite(speedLimit, maximum), 0, maximum);
  const turnAmount = Math.abs(state.steer);
  targetLimit = Math.min(targetLimit, maximum * (1 - (1 - ARCADE.turnSpeedFloor) * turnAmount));
  if (Number.isFinite(previewSpeed)) targetLimit = Math.min(targetLimit, Math.max(0, previewSpeed));

  const beforeSpeed = state.speed;
  if (brake > 0 && throttle === 0) {
    if (state.speed > 0) {
      state.speed = Math.max(0, state.speed - ARCADE.brakeDeceleration * brake * step);
      state.stopSeconds = 0;
    } else {
      state.stopSeconds += step;
      if (state.stopSeconds >= 0.10) state.speed = Math.max(-ARCADE.reverseSpeed, state.speed - ARCADE.accelerationBase * 0.55 * brake * step);
    }
  } else if (throttle > 0) {
    state.stopSeconds = 0;
    state.speed = state.speed < 0
      ? Math.min(0, state.speed + ARCADE.brakeDeceleration * throttle * step)
      : state.speed < targetLimit ? Math.min(targetLimit, state.speed
        + ARCADE.accelerationBase * (1 - ARCADE.accelerationTaper * state.speed / ARCADE.maxSpeed) * throttle * step) : state.speed;
  } else {
    state.stopSeconds = 0;
    state.speed = approach(state.speed, 0, ARCADE.coastDeceleration * step);
  }
  // Only an explicitly finite preview from the caller can add a course speed cap.
  if (state.speed > targetLimit) state.speed = Math.max(targetLimit, state.speed - ARCADE.brakeDeceleration * step);
  state.speed = clamp(state.speed, -ARCADE.reverseSpeed, maximum);
  const averageSpeed = (beforeSpeed + state.speed) * 0.5;
  state.yawRate = state.steer * steeringYawCap(averageSpeed, { boost: boostActive }) * yawSpeedScale(averageSpeed) * Math.sign(averageSpeed);
  const oldYaw = state.yaw;
  state.yaw = wrapYaw(oldYaw + state.yawRate * step);
  const heading = oldYaw + state.yawRate * step * 0.5;
  const { forward } = vehicleBasis(heading);
  return { state, delta: [forward.x * averageSpeed * step, 0, forward.z * averageSpeed * step] };
}

/** Full lane widths belong to route points; legacy courses use their fixed halfWidth. */
export function courseHalfWidthAt(course, segmentIndex, fraction = 0) {
  const count = course.points.length;
  const widths = course.raceTrack?.laneWidths;
  const fallback = course.halfWidth;
  const at = index => Number.isFinite(widths?.[index]) && widths[index] > 0 ? widths[index] * 0.5 : fallback;
  const index = ((segmentIndex % count) + count) % count;
  const t = clamp(finite(fraction), 0, 1);
  return at(index) + (at((index + 1) % count) - at(index)) * t;
}

/** Anticipate a narrowing only along the passed-gate route, including intermediate widths. */
export function courseHalfWidthAhead(course, sample, metrics, distance) {
  let index = sample.segmentIndex;
  let fraction = sample.fraction;
  let remaining = Math.max(0, finite(distance));
  let narrowest = courseHalfWidthAt(course, index, fraction);
  for (let steps = 0; steps < course.points.length && remaining > 0; steps += 1) {
    const length = metrics.segmentLengths[index];
    const travel = Math.min(remaining, length * (1 - fraction));
    fraction = Math.min(1, fraction + travel / Math.max(1e-9, length));
    narrowest = Math.min(narrowest, courseHalfWidthAt(course, index, fraction));
    remaining -= travel;
    if (fraction < 1) break;
    index = (index + 1) % course.points.length;
    fraction = 0;
  }
  return narrowest;
}

/** Project only near the last passed segment, never onto a nearby opposite lane. */
export function sampleLocalCourse(course, progress, position, { behind = 1.1, ahead = 2.4 } = {}) {
  if (!course?.points?.length || !progress?.metrics) return null;
  const points = course.points;
  const count = points.length;
  const start = ((progress.nextGateIndex - 1) % count + count) % count;
  const candidates = [start];
  let distance = 0;
  for (let offset = 1; offset < count && distance < behind; offset += 1) {
    const index = (start - offset + count) % count;
    distance += progress.metrics.segmentLengths[index];
    if (distance <= behind + 1e-7) candidates.push(index);
  }
  distance = progress.metrics.segmentLengths[start];
  for (let offset = 1; offset < count && distance < ahead; offset += 1) {
    const index = (start + offset) % count;
    candidates.push(index);
    distance += progress.metrics.segmentLengths[index];
  }
  let best = null;
  for (const index of candidates) {
    const a = points[index];
    const b = points[(index + 1) % count];
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const lengthSquared = dx * dx + dz * dz;
    const fraction = lengthSquared > 1e-9 ? clamp(((position[0] - a[0]) * dx + (position[2] - a[2]) * dz) / lengthSquared, 0, 1) : 0;
    const point = [a[0] + dx * fraction, a[1] + (b[1] - a[1]) * fraction, a[2] + dz * fraction];
    const offsetX = position[0] - point[0];
    const offsetZ = position[2] - point[2];
    const distance = Math.hypot(offsetX, offsetZ);
    if (best && distance >= best.distance) continue;
    const length = Math.sqrt(lengthSquared) || 1;
    const tangent = [dx / length, 0, dz / length];
    const right = [-tangent[2], 0, tangent[0]];
    best = { segmentIndex: index, fraction, position: point, tangent, right, distance, halfWidth: courseHalfWidthAt(course, index, fraction), lateral: offsetX * right[0] + offsetZ * right[2] };
  }
  return best;
}

/** Shape-cast move-and-slide; cast(position, delta) supplies a world-space normal. */
export function sweepAndSlide(start, delta, cast, iterations = 4) {
  const position = [...start];
  let remaining = delta.map((value) => finite(value));
  const hits = [];
  for (let iteration = 0; iteration < iterations && Math.hypot(...remaining) > 1e-8; iteration += 1) {
    const hit = cast(position, remaining);
    if (!hit || !Number.isFinite(hit.time_of_impact)) {
      for (let axis = 0; axis < 3; axis += 1) position[axis] += remaining[axis];
      break;
    }
    hits.push(hit);
    const fraction = clamp(hit.time_of_impact - 1e-5, 0, 1);
    for (let axis = 0; axis < 3; axis += 1) {
      position[axis] += remaining[axis] * fraction;
      remaining[axis] *= 1 - fraction;
    }
    const n = hit.normal1;
    const normal = [finite(n?.x), finite(n?.y), finite(n?.z)];
    const length = Math.hypot(...normal);
    if (length < 1e-8) break;
    for (let axis = 0; axis < 3; axis += 1) normal[axis] /= length;
    const into = remaining.reduce((sum, value, axis) => sum + value * normal[axis], 0);
    if (into < 0) for (let axis = 0; axis < 3; axis += 1) remaining[axis] -= normal[axis] * into;
    // A tiny outward nudge prevents the same grazing contact hiding a later wall.
    if (fraction < 1e-5) for (let axis = 0; axis < 3; axis += 1) position[axis] += normal[axis] * 1e-5;
  }
  return { position, displacement: position.map((value, axis) => value - start[axis]), hits };
}

/** SAT overlap for the actual yaw-only 157.5 x 243mm car footprints. */
export function carOverlap(a, b) {
  if (Math.abs(a.position[1] - b.position[1]) > ARCADE.halfHeight * 2) return null;
  const ab = [b.position[0] - a.position[0], b.position[2] - a.position[2]];
  const basisA = vehicleBasis(a.yaw);
  const basisB = vehicleBasis(b.yaw);
  const frame = (basis) => [[basis.right.x, basis.right.z], [basis.forward.x, basis.forward.z]];
  const axesA = frame(basisA);
  const axesB = frame(basisB);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
  let smallest = Infinity;
  let normal = null;
  for (const axis of [...axesA, ...axesB]) {
    const extent = (axes) => ARCADE.halfWidth * Math.abs(dot(axes[0], axis)) + ARCADE.halfLength * Math.abs(dot(axes[1], axis));
    const signedDistance = dot(ab, axis);
    const overlap = extent(axesA) + extent(axesB) + ARCADE.skin - Math.abs(signedDistance);
    if (overlap <= 0) return null;
    if (overlap < smallest) {
      smallest = overlap;
      const sign = signedDistance < 0 ? -1 : 1;
      normal = [axis[0] * sign, 0, axis[1] * sign];
    }
  }
  return { depth: smallest, normal };
}
