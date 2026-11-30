import * as THREE from 'three';
import { courseMetrics } from './race.js';

const MARKER_SPACING = 8;
const LOOKAHEAD_DISTANCE = 50;
const UPDATE_DISTANCE = 0.5;

const NEAR_COLOR = new THREE.Color(0xff6b35);
const FAR_COLOR = new THREE.Color(0xffce6b);
const MARKER_MATERIAL_COLOR = new THREE.Color(0xffcd75);

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function sampleCourse(course, metrics, distance) {
  const { points } = course;
  const count = points.length;
  const arc = ((distance % metrics.totalLength) + metrics.totalLength) % metrics.totalLength;
  let segment = 0;

  while (segment < count - 1 && arc >= metrics.cumulative[segment + 1]) segment += 1;

  const start = points[segment];
  const end = points[(segment + 1) % count];
  const length = metrics.segmentLengths[segment];
  const fraction = length > 0 ? (arc - metrics.cumulative[segment]) / length : 0;
  const dx = end[0] - start[0];
  const dz = end[2] - start[2];
  const tangentLength = Math.hypot(dx, dz) || 1;

  return {
    position: [
      start[0] + dx * fraction,
      start[1] + (end[1] - start[1]) * fraction,
      start[2] + dz * fraction,
    ],
    tangent: [dx / tangentLength, 0, dz / tangentLength],
  };
}

function makeChevron(yBase, yTip, width, thickness) {
  const shape = new THREE.Shape();
  shape.moveTo(-width / 2, yBase);
  shape.lineTo(0, yTip);
  shape.lineTo(width / 2, yBase);
  shape.lineTo(width / 2 - thickness, yBase);
  shape.lineTo(0, yTip - thickness);
  shape.lineTo(-width / 2 + thickness, yBase);
  shape.closePath();
  return shape;
}

function createChevronGeometry() {
  const width = 0.65;
  const shapeLength = 0.46;
  const separation = 0.08;
  const rearBase = -separation / 2 - shapeLength;
  const rearTip = -separation / 2;
  const frontBase = separation / 2;
  const frontTip = separation / 2 + shapeLength;
  const shapes = [
    makeChevron(rearBase, rearTip, width, 0.09),
    makeChevron(frontBase, frontTip, width, 0.09),
  ];
  const geometry = new THREE.ShapeGeometry(shapes);
  // ShapeGeometry starts in XY with +Z normals. This maps its forward +Y to -Z
  // and its normal to +Y, so the chevrons face upward in the course plane.
  geometry.rotateX(-Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

function createStartFinishStripe(course, tangent) {
  const width = Math.min(4, course.halfWidth * 2);
  const length = 0.42;
  const columns = 8;
  const rows = 2;
  const lateralX = -tangent[2];
  const lateralZ = tangent[0];
  const center = course.points[0];
  const positions = [];
  const colors = [];
  const black = new THREE.Color(0x242321);
  const cream = new THREE.Color(0xf3ead7);

  const pushVertex = (across, along, color) => {
    positions.push(
      center[0] + lateralX * across + tangent[0] * along,
      center[1] + 0.035,
      center[2] + lateralZ * across + tangent[2] * along,
    );
    colors.push(color.r, color.g, color.b);
  };

  for (let row = 0; row < rows; row += 1) {
    const along0 = -length / 2 + (length * row) / rows;
    const along1 = -length / 2 + (length * (row + 1)) / rows;
    for (let column = 0; column < columns; column += 1) {
      const across0 = -width / 2 + (width * column) / columns;
      const across1 = -width / 2 + (width * (column + 1)) / columns;
      const color = (row + column) % 2 === 0 ? cream : black;

      // With lateral = (-tz, tx), this order gives each triangle a +Y normal.
      pushVertex(across0, along0, color);
      pushVertex(across1, along0, color);
      pushVertex(across1, along1, color);
      pushVertex(across0, along0, color);
      pushVertex(across1, along1, color);
      pushVertex(across0, along1, color);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();

  const material = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  return new THREE.Mesh(geometry, material);
}

export class CourseMarkers {
  constructor(course) {
    this.course = course;
    this.metrics = courseMetrics(course);
    if (!(this.metrics.totalLength > 0) || !Number.isFinite(this.metrics.totalLength)) {
      throw new Error('CourseMarkers requires a course with positive finite length');
    }

    this.root = new THREE.Group();
    this.root.name = 'CourseMarkers';
    this.root.visible = false;

    this.markerGeometry = createChevronGeometry();
    this.markerMaterial = new THREE.MeshBasicMaterial({
      color: 0xffcd75,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });

    this.markerArcDistances = [];
    for (let distance = 0; distance < this.metrics.totalLength; distance += MARKER_SPACING) {
      this.markerArcDistances.push(distance);
    }

    this.markerMesh = new THREE.InstancedMesh(
      this.markerGeometry,
      this.markerMaterial,
      this.markerArcDistances.length,
    );
    this.markerMesh.name = 'CourseChevronInstances';
    this.markerMesh.frustumCulled = false;
    this.root.add(this.markerMesh);

    const firstSample = sampleCourse(course, this.metrics, 0);
    this.startFinishStripe = createStartFinishStripe(course, firstSample.tangent);
    this.startFinishStripe.name = 'StartFinishStripe';
    this.root.add(this.startFinishStripe);

    this._dummy = new THREE.Object3D();
    this._instanceColor = new THREE.Color();
    this._lastProgressDistance = null;
    this._lastEnabled = null;
    this._disposed = false;
  }

  update(progressDistance, enabled = true) {
    if (this._disposed) return;

    const progress = Number.isFinite(progressDistance) ? progressDistance : 0;
    const enabledFlag = Boolean(enabled);
    this.root.visible = enabledFlag;
    const shouldUpdate = this._lastProgressDistance === null
      || Math.abs(progress - this._lastProgressDistance) >= UPDATE_DISTANCE
      || enabledFlag !== this._lastEnabled;
    if (!shouldUpdate) return;

    const loopProgress = ((progress % this.metrics.totalLength) + this.metrics.totalLength)
      % this.metrics.totalLength;
    for (let index = 0; index < this.markerArcDistances.length; index += 1) {
      const arcDistance = this.markerArcDistances[index];
      const ahead = (arcDistance - loopProgress + this.metrics.totalLength) % this.metrics.totalLength;
      const isVisible = enabledFlag && ahead <= LOOKAHEAD_DISTANCE;
      const sample = sampleCourse(this.course, this.metrics, arcDistance);
      const yaw = Math.atan2(-sample.tangent[0], -sample.tangent[2]);

      this._dummy.position.set(sample.position[0], sample.position[1] + 0.032, sample.position[2]);
      this._dummy.rotation.set(0, yaw, 0);
      this._dummy.scale.setScalar(isVisible ? 1 : 0);
      this._dummy.updateMatrix();
      this.markerMesh.setMatrixAt(index, this._dummy.matrix);

      const blend = clamp01(ahead / LOOKAHEAD_DISTANCE);
      this._instanceColor.copy(NEAR_COLOR).lerp(FAR_COLOR, blend);
      this._instanceColor.r /= MARKER_MATERIAL_COLOR.r;
      this._instanceColor.g /= MARKER_MATERIAL_COLOR.g;
      this._instanceColor.b /= MARKER_MATERIAL_COLOR.b;
      this.markerMesh.setColorAt(index, this._instanceColor);
    }

    this.markerMesh.instanceMatrix.needsUpdate = true;
    if (this.markerMesh.instanceColor) this.markerMesh.instanceColor.needsUpdate = true;
    this._lastProgressDistance = progress;
    this._lastEnabled = enabledFlag;
  }

  dispose() {
    if (this._disposed) return;
    this.markerGeometry.dispose();
    this.markerMaterial.dispose();
    this.startFinishStripe.geometry.dispose();
    this.startFinishStripe.material.dispose();
    this.root.clear();
    this._disposed = true;
  }
}
