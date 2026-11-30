import * as THREE from 'three';
import { vehicleBasis } from './vehicleAxes.js';
import { ARCADE, motionDt } from './arcade-motion.js';

const LOOK_LIMIT = 140 * Math.PI / 180;
const YAW_TIME = 0.14;
const HEIGHT_TIME = 0.10;
const MIN_CAMERA_DISTANCE = 0.55; // wall avoidance never brings the camera closer than this to the car
const MAX_LIFT = 0.35;
const LIFT_TIME = 0.08;
const wrapYaw = yaw => Math.atan2(Math.sin(yaw), Math.cos(yaw));

/** D37.5: walls between the chase camera and the kart are drawn see-through (25% dither), never the camera pulled in. */
export const OCCLUSION_UNIFORMS = {
  uOccCam: { value: new THREE.Vector3() },
  uOccCar: { value: new THREE.Vector3() },
  uOccOn: { value: 0 },
};
export const OCCLUSION_RADIUS = 0.20;

export function applyOcclusionFade(material) {
  if (!material || material.userData.occlusionFade) return material;
  material.userData.occlusionFade = true;
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous?.call(material, shader, renderer);
    Object.assign(shader.uniforms, OCCLUSION_UNIFORMS);
    shader.vertexShader = `varying vec3 vOccWorld;
${shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
  vec4 occW = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    occW = instanceMatrix * occW;
  #endif
  vOccWorld = (modelMatrix * occW).xyz;`)}`;
    shader.fragmentShader = `uniform vec3 uOccCam;
uniform vec3 uOccCar;
uniform float uOccOn;
varying vec3 vOccWorld;
${shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  if (uOccOn > 0.5) {
    vec3 occAB = uOccCar - uOccCam;
    float occT = clamp(dot(vOccWorld - uOccCam, occAB) / max(dot(occAB, occAB), 1e-6), 0.0, 1.0);
    float occD = length(vOccWorld - (uOccCam + occAB * occT));
    if (occD < ${OCCLUSION_RADIUS.toFixed(2)} && occT < 0.97 && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y) * 2.0, 4.0) > 0.5) discard;
  }`)}`;
  };
  material.customProgramCacheKey = () => 'occlusion-fade';
  material.needsUpdate = true;
  return material;
}

export class FollowCamera {
  constructor(camera) {
    this.camera = camera;
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.lookIdleSeconds = 0;
    this.collisionProbe = null;
    this.goal = new THREE.Vector3();
    this.lookTarget = new THREE.Vector3();
    this._distance = null;
    this._snap = true;
    this._vehicle = null;
    this._poseVersion = null;
    this._mode = null;
    this._fade = 1;
    this._followYaw = 0;
    this._yawVelocity = 0;
    this._height = 0;
    this._lift = 0;
    this.camera.fov = 62;
    this.camera.updateProjectionMatrix();
  }

  setCollisionProbe(probe) { this.collisionProbe = probe; }
  resetLook() {
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.lookIdleSeconds = 0;
    this._snap = true;
  }

  snap() { this._snap = true; }

  /** Put the camera straight behind the vehicle at its race position with no smoothing (countdown start). */
  snapBehind(vehicle, mode = 'race') {
    this.resetLook();
    this.update(vehicle, { mode: mode === 'countdown' ? 'countdown' : 'race', dt: 1 / 60 });
  }

  update(vehicle, { mode = 'race', lookDelta = { x: 0, y: 0 }, dt = 1 / 60 } = {}) {
    const step = motionDt(dt);
    const changedVehicle = this._vehicle !== vehicle;
    const changedPose = this._poseVersion !== vehicle.poseVersion;
    const snap = this._snap || changedVehicle || changedPose || this._mode !== mode;
    if (changedVehicle) this._vehicle?.setCameraFade?.(1);
    this._vehicle = vehicle;
    this._poseVersion = vehicle.poseVersion;
    this._mode = mode;
    const position = vehicle.root.position;
    const yaw = vehicle.getYaw();
    if (snap) {
      this._followYaw = yaw;
      this._yawVelocity = 0;
      this._height = position.y;
      this._lift = 0;
    } else {
      // Exact critically damped integration, with wrapped angular error.
      const target = this._followYaw + wrapYaw(yaw - this._followYaw);
      const error = this._followYaw - target;
      const omega = 1 / YAW_TIME;
      const decay = Math.exp(-omega * step);
      const velocityTerm = this._yawVelocity + omega * error;
      this._followYaw = target + (error + velocityTerm * step) * decay;
      this._yawVelocity = (this._yawVelocity - omega * velocityTerm * step) * decay;
      this._height += (position.y - this._height) * (1 - Math.exp(-step / HEIGHT_TIME));
    }

    const chase = mode === 'race' || mode === 'countdown';
    if (chase) {
      const look = mode === 'race' ? lookDelta : { x: 0, y: 0 };
      const dx = Number.isFinite(look.x) ? look.x : 0;
      const dy = Number.isFinite(look.y) ? look.y : 0;
      if (dx || dy) {
        this.lookYaw = THREE.MathUtils.clamp(this.lookYaw - dx * 0.0025, -LOOK_LIMIT, LOOK_LIMIT);
        this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - dy * 0.0022, -0.18, 0.30);
        this.lookIdleSeconds = 0;
      } else {
        this.lookIdleSeconds += step;
        if (this.lookIdleSeconds > 0.65) {
          this.lookYaw = THREE.MathUtils.damp(this.lookYaw, 0, 4, step);
          this.lookPitch = THREE.MathUtils.damp(this.lookPitch, 0, 4, step);
        }
      }
      const basis = vehicleBasis(this._followYaw + this.lookYaw);
      const forward = new THREE.Vector3(basis.forward.x, 0, basis.forward.z);
      const speed = vehicle.getHorizontalSpeed?.() ?? vehicle.speedMps ?? 0;
      const boom = 0.95 + 0.18 * THREE.MathUtils.clamp(Math.abs(speed) / ARCADE.maxSpeed, 0, 1);
      this.lookTarget.copy(position).addScaledVector(forward, 0.9);
      this.lookTarget.y = this._height + 0.07 + this.lookPitch * 0.55;
      this.goal.copy(position).addScaledVector(forward, -boom);
      this.goal.y = this._height + 0.42 - this.lookPitch * 0.45 + this._lift;
    } else {
      const basis = vehicleBasis(yaw);
      const forward = new THREE.Vector3(basis.forward.x, 0, basis.forward.z);
      const right = new THREE.Vector3(basis.right.x, 0, basis.right.z);
      this.lookTarget.copy(position);
      this.lookTarget.y += 0.09;
      const distance = 0.18 / (2 * 0.55 * Math.tan(THREE.MathUtils.degToRad(62 / 2)));
      const rise = 0.055;
      const horizontal = Math.sqrt(distance * distance - rise * rise);
      this.goal.copy(position).addScaledVector(forward, horizontal * Math.cos(0.18))
        .addScaledVector(right, horizontal * Math.sin(0.18));
      this.goal.y += 0.09 + rise;
    }

    const offset = this.goal.clone().sub(this.lookTarget);
    const desiredDistance = offset.length();
    const direction = offset.clone().normalize();
    let allowedDistance = desiredDistance;
    // D37.5: the race/countdown camera is always third person at the full boom; occluding walls dither instead.
    if (!chase && this.collisionProbe && desiredDistance > 0.01) {
      // Five parallel rays approximate a small camera sphere with no render-mesh raycasts.
      const right = new THREE.Vector3().crossVectors(direction, new THREE.Vector3(0, 1, 0)).normalize();
      const up = new THREE.Vector3().crossVectors(right, direction).normalize();
      for (const proxy of [new THREE.Vector3(), right.clone().multiplyScalar(0.03), right.clone().multiplyScalar(-0.03), up.clone().multiplyScalar(0.03), up.clone().multiplyScalar(-0.03)]) {
        const origin = this.lookTarget.clone().add(proxy);
        const hit = this.collisionProbe(origin, direction, desiredDistance);
        if (Number.isFinite(hit)) allowedDistance = Math.min(allowedDistance, Math.max(0.18, hit - 0.015));
      }
    }
    let wantLift = 0;
    if (false) {
      // Camera-to-car distance for a boom length d along `direction`.
      const toCar = new THREE.Vector3().copy(position).sub(this.lookTarget);
      const along = toCar.dot(direction);
      const perpSq = Math.max(0, toCar.lengthSq() - along * along);
      const carDistance = (d) => Math.sqrt(perpSq + (d - along) * (d - along));
      if (carDistance(allowedDistance) < MIN_CAMERA_DISTANCE || allowedDistance < along) {
        wantLift = MAX_LIFT;
        // The car sits behind the look target, so the camera never shrinks past 0.55m behind the car (and rises up to 0.35m instead).
        const spread = Math.sqrt(Math.max(0, MIN_CAMERA_DISTANCE * MIN_CAMERA_DISTANCE - perpSq));
        allowedDistance = THREE.MathUtils.clamp(along + spread, allowedDistance, desiredDistance);
      }
    }
    this._lift = snap ? wantLift : this._lift + (wantLift - this._lift) * (1 - Math.exp(-step / LIFT_TIME));
    if (snap || this._distance === null) this._distance = allowedDistance;
    else this._distance = THREE.MathUtils.damp(this._distance, allowedDistance, allowedDistance < this._distance ? 32 : 5, step);
    this._distance = Math.min(this._distance, allowedDistance);
    this.goal.copy(this.lookTarget).addScaledVector(direction, this._distance);
    this.camera.position.copy(this.goal);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.lookTarget);
    const fov = 62 + (mode === 'race' && vehicle.boostActive ? 7 : 0);
    const nextFov = snap ? fov : THREE.MathUtils.damp(this.camera.fov, fov, 7, step);
    if (Math.abs(nextFov - this.camera.fov) > 0.001) { this.camera.fov = nextFov; this.camera.updateProjectionMatrix(); }
    const distanceFromVehicle = this.camera.position.distanceTo(position);
    OCCLUSION_UNIFORMS.uOccCam.value.copy(this.camera.position);
    OCCLUSION_UNIFORMS.uOccCar.value.set(position.x, position.y + 0.08, position.z);
    OCCLUSION_UNIFORMS.uOccOn.value = chase ? 1 : 0;
    const fade = false && distanceFromVehicle < 0.20
      ? THREE.MathUtils.lerp(0.15, 1, THREE.MathUtils.clamp((distanceFromVehicle - 0.10) / 0.10, 0, 1)) : 1;
    this._fade = snap ? fade : THREE.MathUtils.damp(this._fade, fade, 15, step);
    vehicle.setCameraFade?.(this._fade > 0.999 ? 1 : this._fade);
    this._snap = false;
  }
}
