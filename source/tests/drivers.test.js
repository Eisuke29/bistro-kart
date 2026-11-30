import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DriverRig } from '../src/drivers.js';

test('cached sitting/driving actions restore their weight after repeated selection', () => {
  const root = new THREE.Group();
  root.userData.driverContract = { scale: 1, seatOffset: [0, 0, 0] };
  const hip = new THREE.Bone();
  hip.name = 'Hips';
  root.add(hip);
  const makeClip = (name, height) => new THREE.AnimationClip(name, 1, [
    new THREE.VectorKeyframeTrack('Hips.position', [0, 1], [0, height, 0, 0, height, 0]),
  ]);
  const rig = new DriverRig({ scene: root, animations: [makeClip('Sitting_Idle_Loop', .12), makeClip('Driving_Loop', .21)] }, new THREE.Group());
  const bone = rig.root.getObjectByName('Hips');
  for (let cycle = 0; cycle < 4; cycle += 1) {
    for (const [mode, height] of [['idle', .12], ['race', .21]]) {
      rig.setMode(mode, .1);
      for (let frame = 0; frame < 20; frame += 1) rig.update(1 / 60);
      assert.ok(Math.abs(bone.position.y - height) < 1e-5, `${mode} after selection ${cycle}`);
      assert.ok(rig.activeAction.getEffectiveWeight() > .99);
      assert.ok(rig.activeAction.enabled);
    }
  }
});
