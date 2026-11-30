const EPSILON = 1e-7;

const finitePoint = (point) => Array.isArray(point) && point.length >= 3 && point.slice(0, 3).every(Number.isFinite);
const xzDistance = (a, b) => Math.hypot(b[0] - a[0], b[2] - a[2]);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function validateCourse(course) {
  if (!course || typeof course !== 'object') throw new Error('course.json がオブジェクトではありません');
  if (course.laps !== 2) throw new Error('course.json の laps は2を指定してください');
  if (!Array.isArray(course.points) || course.points.length < 4 || !course.points.every(finitePoint)) {
    throw new Error('course.json points は地上位置の配列を4点以上指定してください');
  }
  if (!Number.isFinite(course.halfWidth) || course.halfWidth <= 0) throw new Error('course.json halfWidth が不正です');
  if (course.raceTrack?.laneWidths && (course.raceTrack.laneWidths.length !== course.points.length
    || !course.raceTrack.laneWidths.every(width => Number.isFinite(width) && width > 0))) {
    throw new Error('course.json laneWidths は各点の正の車線幅を指定してください');
  }
  if (course.gateHeightTolerance !== undefined && (!Number.isFinite(course.gateHeightTolerance) || course.gateHeightTolerance <= 0)) {
    throw new Error('course.json gateHeightTolerance が不正です');
  }
  if (!Array.isArray(course.spawns) || course.spawns.length !== 4) throw new Error('course.json spawns は4台分必要です');
  for (const spawn of course.spawns) {
    if (!spawn || !finitePoint(spawn.position) || !Number.isFinite(spawn.yaw)) throw new Error('course.json のspawn位置またはyawが不正です');
  }
  if (course.targetSpeeds !== undefined && (!Array.isArray(course.targetSpeeds)
    || course.targetSpeeds.length !== course.points.length
    || !course.targetSpeeds.every((speed) => Number.isFinite(speed) && speed > 0))) {
    throw new Error('course.json targetSpeeds は各点の正の有限速度を指定してください');
  }
  const metrics = courseMetrics(course);
  if (metrics.segmentLengths.some((length) => length < 0.25)) throw new Error('course.json に近接または重複したゲートがあります');
  return course;
}

export function courseMetrics(course) {
  const { points } = course;
  const count = points.length;
  const segmentLengths = points.map((point, index) => xzDistance(point, points[(index + 1) % count]));
  const cumulative = [0];
  for (const length of segmentLengths) cumulative.push(cumulative.at(-1) + length);
  const tangents = points.map((point, index) => {
    const before = points[(index - 1 + count) % count];
    const after = points[(index + 1) % count];
    let x = after[0] - before[0];
    let z = after[2] - before[2];
    const length = Math.hypot(x, z);
    if (length < EPSILON) {
      x = points[(index + 1) % count][0] - point[0];
      z = points[(index + 1) % count][2] - point[2];
    }
    const norm = Math.hypot(x, z) || 1;
    return [x / norm, 0, z / norm];
  });
  return { segmentLengths, cumulative, tangents, totalLength: cumulative.at(-1) };
}

function dotXZ(a, b) { return a[0] * b[0] + a[2] * b[2]; }

function projectionFraction(point, start, end) {
  const dx = end[0] - start[0];
  const dz = end[2] - start[2];
  const denom = dx * dx + dz * dz;
  return denom < EPSILON ? 0 : clamp(((point[0] - start[0]) * dx + (point[2] - start[2]) * dz) / denom, 0, 1);
}

export class RaceProgress {
  constructor(course, { laps = 2 } = {}) {
    validateCourse(course);
    this.course = course;
    this.laps = laps;
    this.metrics = courseMetrics(course);
    this.nextGateIndex = 1;
    this.completedLaps = 0;
    this.lastGateIndex = 0;
    this.progressDistance = 0;
    this.elapsed = 0;
    this.finishedAt = null;
    this.finishPlace = null;
  }

  stepTime(dt) {
    if (this.finishedAt === null && Number.isFinite(dt) && dt > 0) this.elapsed += Math.min(dt, 0.1);
  }

  update(previousPosition, currentPosition) {
    if (this.finishedAt !== null || !finitePoint(previousPosition) || !finitePoint(currentPosition)) return null;
    const movement = [currentPosition[0] - previousPosition[0], 0, currentPosition[2] - previousPosition[2]];
    const crossedGateIndices = [];
    let lastFraction = -Infinity;

    // A boosted kart can cross more than one nearby gate in one fixed step.
    // Each crossing must occur in course order and later along this same segment.
    for (let steps = 0; steps < this.course.points.length; steps += 1) {
      const gateIndex = this.nextGateIndex;
      const gate = this.course.points[gateIndex];
      const tangent = this.metrics.tangents[gateIndex];
      const before = dotXZ([previousPosition[0] - gate[0], 0, previousPosition[2] - gate[2]], tangent);
      const after = dotXZ([currentPosition[0] - gate[0], 0, currentPosition[2] - gate[2]], tangent);
      const forwardDistance = dotXZ(movement, tangent);
      if (before >= -EPSILON || after < -EPSILON || forwardDistance <= EPSILON) break;

      const fraction = clamp(before / (before - after), 0, 1);
      if (fraction <= lastFraction + EPSILON) break;
      const crossX = previousPosition[0] + movement[0] * fraction;
      const crossZ = previousPosition[2] + movement[2] * fraction;
      const right = [tangent[2], 0, -tangent[0]];
      const lateral = Math.abs((crossX - gate[0]) * right[0] + (crossZ - gate[2]) * right[2]);
      const halfWidth = this.course.raceTrack?.laneWidths?.[gateIndex] / 2 || this.course.halfWidth;
      if (lateral > halfWidth) break;
      const crossY = previousPosition[1] + (currentPosition[1] - previousPosition[1]) * fraction;
      if (this.course.gateHeightTolerance && Math.abs(crossY - gate[1]) > this.course.gateHeightTolerance) break;

      crossedGateIndices.push(gateIndex);
      lastFraction = fraction;
      this.lastGateIndex = gateIndex;
      if (gateIndex === 0) {
        this.completedLaps += 1;
        if (this.completedLaps >= this.laps) {
          this.finishedAt = this.elapsed;
          break;
        }
        this.nextGateIndex = 1;
      } else {
        this.nextGateIndex = (gateIndex + 1) % this.course.points.length;
      }
    }

    this.#updateDistance(currentPosition);
    return crossedGateIndices.length ? {
      gateIndex: crossedGateIndices.at(-1),
      crossedGateIndices,
      completedLaps: this.completedLaps,
      finished: this.finishedAt !== null,
    } : null;
  }

  #updateDistance(position) {
    if (this.finishedAt !== null) {
      this.progressDistance = this.laps * this.metrics.totalLength;
      return;
    }
    const count = this.course.points.length;
    const next = this.nextGateIndex;
    const startIndex = (next - 1 + count) % count;
    const start = this.course.points[startIndex];
    const end = this.course.points[next];
    const fraction = projectionFraction(position, start, end);
    const base = next === 0 ? this.metrics.totalLength : this.metrics.cumulative[next];
    const segmentStart = base - this.metrics.segmentLengths[startIndex];
    const segmentProgress = segmentStart + fraction * this.metrics.segmentLengths[startIndex];
    this.progressDistance = this.completedLaps * this.metrics.totalLength + segmentProgress;
  }

}

export function rankRacers(racers) {
  return [...racers].sort((a, b) => {
    const ar = a.progress;
    const br = b.progress;
    const aDone = ar.finishedAt !== null;
    const bDone = br.finishedAt !== null;
    if (aDone !== bDone) return aDone ? -1 : 1;
    if (aDone && ar.finishedAt !== br.finishedAt) return ar.finishedAt - br.finishedAt;
    return br.progressDistance - ar.progressDistance || ar.elapsed - br.elapsed;
  });
}

export function targetAlongCourse(course, progress, position, lookaheadMeters) {
  const { points } = course;
  const count = points.length;
  const next = progress.nextGateIndex;
  let segmentIndex = (next - 1 + count) % count;
  let fraction = projectionFraction(position, points[segmentIndex], points[next]);
  let remaining = Math.max(0, lookaheadMeters);
  for (let steps = 0; steps < count + 2; steps += 1) {
    const start = points[segmentIndex];
    const end = points[(segmentIndex + 1) % count];
    const length = xzDistance(start, end);
    const available = (1 - fraction) * length;
    if (remaining <= available || length < EPSILON) {
      const t = length < EPSILON ? 0 : clamp(fraction + remaining / length, 0, 1);
      return [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t, start[2] + (end[2] - start[2]) * t];
    }
    remaining -= available;
    segmentIndex = (segmentIndex + 1) % count;
    fraction = 0;
  }
  return [...points[next]];
}

export function safeRespawnPose(course, progress, distanceBehind = 0.08, bodyHeight = 0) {
  const index = progress.lastGateIndex;
  const gate = course.points[index];
  const tangent = progress.metrics.tangents[index];
  const position = [gate[0] - tangent[0] * distanceBehind, gate[1] + bodyHeight, gate[2] - tangent[2] * distanceBehind];
  const yaw = Math.atan2(-tangent[0], -tangent[2]);
  return { position, yaw, gateIndex: index };
}

export { finitePoint, xzDistance };
