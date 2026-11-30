import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const ANIMATION_PRIORITY = {
  race: [/driv/i, /sit/i, /ride/i, /idle/i],
  idle: [/idle/i, /sit/i, /driv/i, /ride/i],
  celebrate: [/dance/i, /celebrat/i, /victory/i, /idle/i, /sit/i],
  defeat: [/defeat/i, /idle/i, /sit/i],
};

function chooseClip(clips, mode) {
  const list = clips || [];
  const priorities = ANIMATION_PRIORITY[mode] || ANIMATION_PRIORITY.idle;
  return priorities.map((pattern) => list.find((clip) => pattern.test(clip.name))).find(Boolean)
    || list[0]
    || null;
}

function scaleToHeight(root, targetHeight = 1.34) {
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const size = bounds.getSize(new THREE.Vector3());
  if (!(size.y > 0.05) || !Number.isFinite(size.y)) throw new Error('ドライバーGLBの高さを計算できません');
  const scale = Math.min(1, targetHeight / size.y);
  root.scale.multiplyScalar(scale);
  root.position.y -= bounds.min.y * scale;
}

export class DriverRig {
  constructor(gltf, seatGroup) {
    this.root = cloneSkinned(gltf.scene);
    const contract = gltf.scene.userData.driverContract;
    if (contract && typeof contract === 'object') {
      if (Number.isFinite(contract.scale) && contract.scale > 0) this.root.scale.multiplyScalar(contract.scale);
    } else {
      scaleToHeight(this.root);
      this.root.position.y += 0.04;
    }
    seatGroup.add(this.root);
    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = new Map();
    this.clips = gltf.animations || [];
    this.upperBody = this.#findUpperBody();
    this.appliedLean = new THREE.Quaternion();
    this.activeAction = null;
    this.mode = null;
    this.setMode('idle', 0);
  }

  #findUpperBody() {
    const candidates = /^(spine_0?[23]?|spine|chest|upper.?body|torso)$/i;
    let result = null;
    this.root.traverse((object) => {
      if (!result && object.isBone && candidates.test(object.name)) result = object;
    });
    return result;
  }

  setMode(mode, fade = 0.25) {
    if (this.mode === mode) return;
    this.mode = mode;
    const clip = chooseClip(this.clips, mode);
    if (!clip) return;
    let action = this.actions.get(clip);
    if (!action) {
      action = this.mixer.clipAction(clip);
      this.actions.set(clip, action);
    }
    // A completed fade disables an action and leaves its effective weight zero.
    // Restore cached actions before reusing them after changing driver/phase.
    action.reset();
    action.enabled = true;
    action.setEffectiveTimeScale(1);
    action.setEffectiveWeight(1);
    action.play();
    if (this.activeAction && this.activeAction !== action) {
      if (fade > 0) this.activeAction.crossFadeTo(action, fade, true);
      else this.activeAction.stop();
    }
    this.activeAction = action;
  }

  update(dt, { steer = 0, boost = false, enabled = true } = {}) {
    if (!enabled || dt <= 0) return;
    if (this.upperBody) this.upperBody.quaternion.multiply(this.appliedLean.clone().invert());
    this.mixer.update(dt);
    if (this.upperBody) {
      const lean = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -THREE.MathUtils.clamp(steer, -1, 1) * 0.11 - (boost ? 0.045 : 0), 'XYZ'));
      this.upperBody.quaternion.multiply(lean);
      this.appliedLean.copy(lean);
    }
  }
}

export function createSeatGroup(parent, driverGltf = null) {
  const seat = new THREE.Group();
  seat.name = 'seat';
  seat.position.set(0, 0.23, -0.12);
  const contract = driverGltf?.scene?.userData?.driverContract;
  if (contract && typeof contract === 'object') {
    const offset = contract.seatOffset;
    if (Array.isArray(offset) && offset.length >= 3 && offset.slice(0, 3).every(Number.isFinite)) {
      seat.position.add(new THREE.Vector3(offset[0], offset[1], offset[2]));
    } else if (offset && [offset.x, offset.y, offset.z].every(Number.isFinite)) {
      seat.position.add(new THREE.Vector3(offset.x, offset.y, offset.z));
    }
  }
  parent.add(seat);
  return seat;
}
