import * as THREE from 'three';
import { applyOcclusionFade } from './camera.js';
import { RaceDecor } from './decor.js';

const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const point = p => new THREE.Vector3(p[0], p[1], p[2]);

function geometry(positions, indices, colors) {
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (indices) result.setIndex(indices);
  if (colors) result.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  result.computeVertexNormals();
  result.computeBoundingSphere();
  return result;
}

function ribbon(left, right, bottom, { lower = 0, upper = 0, includeTop = true } = {}) {
  // A closed extrusion with shared vertices at each join. The identical triangles
  // are used for both the visible band and its Rapier collider.
  const positions = [], indices = [], n = left.length;
  for (let i = 0; i < n; i++) {
    const a = left[i], b = right[i], base = typeof bottom === 'number' ? bottom : bottom[i];
    positions.push(a[0], a[1] + upper, a[2], b[0], b[1] + upper, b[2],
      a[0], base + lower, a[2], b[0], base + lower, b[2]);
  }
  const a0 = left[0], a1 = left[1], b1 = right[1];
  const upward = (a1[2] - a0[2]) * (b1[0] - a0[0]) - (a1[0] - a0[0]) * (b1[2] - a0[2]) > 0;
  const face = (a, b, c, d) => upward ? indices.push(a, b, c, a, c, d) : indices.push(a, c, b, a, d, c);
  for (let i = 0; i < n; i++) {
    const a = i * 4, b = ((i + 1) % n) * 4;
    if (includeTop) face(a, b, b + 1, a + 1);
    face(a + 2, b + 2, b, a);
    face(a + 1, b + 1, b + 3, a + 3);
    face(a + 2, a + 3, b + 3, b + 2);
  }
  return geometry(positions, indices);
}

function arrowGeometry() {
  // Local forward is -Z, matching vehicleBasis. This is paint, not an obstacle.
  const p = [[-.045, .003, .22], [.045, .003, .22], [.045, .003, -.02],
    [.16, .003, -.02], [0, .003, -.25], [-.16, .003, -.02], [-.045, .003, -.02]];
  return geometry(p.flat(), [0, 1, 2, 0, 2, 6, 6, 2, 3, 6, 3, 4, 6, 4, 5]);
}

function gridTexture() {
  // CanvasTexture in the browser; identical procedural pixels for Node geometry QA.
  let canvas;
  if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    context.fillStyle = '#c9e1df'; context.fillRect(0, 0, 64, 64);
    context.strokeStyle = '#315862'; context.lineWidth = 3;
    context.beginPath();
    for (let k = 0; k <= 64; k += 16) { context.moveTo(k, 0); context.lineTo(k, 64); context.moveTo(0, k); context.lineTo(64, k); }
    context.stroke();
  } else {
    const pixels = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const line = x % 16 < 3 || y % 16 < 3, i = (y * 64 + x) * 4;
      pixels.set(line ? [49, 88, 98, 255] : [201, 225, 223, 255], i);
    }
    canvas = { width: 64, height: 64, data: pixels };
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** Physical Bistro street circuit; metres, positions at pavement floor. */
export class RaceTrack {
  constructor({ scene, RAPIER, world, course, ...options }) {
    const data = course?.raceTrack;
    if (!data || data.schemaVersion !== 1 || !Array.isArray(data.leftBoundary)
      || data.leftBoundary.length !== course.points.length
      || data.rightBoundary?.length !== course.points.length) {
      throw new Error('RaceTrack requires raceTrack schemaVersion 1 and matching boundary arrays');
    }
    this.scene = scene;
    this.world = world;
    this.RAPIER = RAPIER;
    this.course = course;
    this.data = data;
    this.root = new THREE.Group();
    this.root.name = 'Physical Bistro street circuit';
    this.clock = 0;
    this.disposed = false;
    this.geometries = new Set();
    this.materials = new Set();
    this.textures = new Set();
    this.colliders = [];
    this._dummy = new THREE.Object3D();
    this._matrix = new THREE.Matrix4();
    this._color = new THREE.Color();
    this.arcs = data.arcDistances;
    this.length = this.arcs.at(-1);
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.body.userData = { kind: 'race-track', schemaVersion: 1 };

    const asphalt = this.material({ color: 0x39424b, roughness: .96, metalness: .03 });
    const steel = this.material({ color: 0x8296a2, roughness: .48, metalness: .52 });
    const grid = gridTexture(); this.textures.add(grid);
    const screen = this.material({ color: 0x86bdc2, map: grid, roughness: .52,
      metalness: .12, transparent: true, opacity: .35, depthWrite: false, side: THREE.DoubleSide });
    const kerb = this.material({ color: 0xffffff, roughness: .85 });
    const paint = this.material({ color: 0xffd45e, roughness: .8, polygonOffset: true,
      polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const cream = this.material({ color: 0xd4d0bf, roughness: .8 });
    for (const m of [steel, screen, kerb, cream]) applyOcclusionFade(m);
    const bottoms = course.points.map((p, i) => (data.elevatedSpans ?? []).some(span =>
      i >= span.startIndex && this.arcs[i] <= (span.descentEndArcM ?? span.endArcM)) ? p[1] - .04
      : data.pavementBottoms?.[i] ?? Math.min(p[1] - .035, data.sourceGround?.[i]?.[0] ?? p[1] - .06));
    this.mesh(ribbon(data.leftBoundary, data.rightBoundary, bottoms), asphalt, 'Raised asphalt with visible side faces', true);

    const n = course.points.length;
    this.tangents = course.points.map((p, i) => {
      const before = course.points[(i - 1 + n) % n], after = course.points[(i + 1) % n];
      return new THREE.Vector3(after[0] - before[0], 0, after[2] - before[2]).normalize();
    });
    this.createBarriers(steel, screen, kerb);
    const pillars = (data.pillars ?? []).map(p => ({ position: point(p.position).addScaledVector(UP, p.height / 2),
      scale: [p.width, p.height, p.depth] }));
    this.instances(new THREE.BoxGeometry(1, 1, 1), cream, pillars, 'Physical elevated road support pillars');
    for (const p of pillars) this.boxCollider(p, 'track-pillar');
    // The retained pillars stand outside the lane. A slab-thickness seat spans
    // their original cap to the slab edge; its width is the existing pillar width.
    const seats = (data.pillars ?? []).map(p => {
      const q = this.sample(p.arcM), i = q.index, next = (i + 1) % n;
      const fraction = (p.arcM - this.arcs[i]) / (this.arcs[i + 1] - this.arcs[i]);
      const base = point(p.position);
      const edges = ['leftBoundary', 'rightBoundary'].map(side => point(data[side][i]).lerp(point(data[side][next]), fraction));
      const edge = edges.sort((a, b) => a.distanceToSquared(base) - b.distanceToSquared(base))[0];
      const dx = base.x - edge.x, dz = base.z - edge.z;
      return { position: base.clone().lerp(edge, .5).setY(p.position[1] + p.height + .02),
        yaw: Math.atan2(dx, dz), scale: [p.width, .04, Math.hypot(dx, dz) + p.depth] };
    });
    this.instances(new THREE.BoxGeometry(1, 1, 1), cream, seats, 'Physical slab seats joining retained support pillars');
    for (const seat of seats) this.boxCollider(seat, 'track-support-seat');

    const arrowSamples = [];
    for (let s = 2.5; s < this.length; s += 5) arrowSamples.push(this.sample(s));
    this.instances(arrowGeometry(), paint, arrowSamples.map(q => ({
      position: q.position, yaw: q.yaw, scale: [1, 1, 1],
    })), 'Forward arrows at 5 metre intervals');
    this.createStart(cream, steel);
    this.createBoards(cream);
    this.createFlags(steel);
    this.createPickups();
    // D37.4 W4: visual-only decoration (no colliders); skipped when explicitly disabled.
    this.decor = options.decor === false ? null : new RaceDecor({ course, root: this.root, loadAssets: options.decorAssets });
    if (scene) scene.add(this.root);
  }

  material(options, basic = false) {
    const value = basic ? new THREE.MeshBasicMaterial(options) : new THREE.MeshStandardMaterial(options);
    this.materials.add(value);
    return value;
  }

  boxCollider(entry, kind, metadata = {}) {
    const [x, y, z] = entry.scale;
    const quaternion = entry.quaternion ?? new THREE.Quaternion().setFromAxisAngle(UP, entry.yaw ?? 0);
    const collider = this.world.createCollider(this.RAPIER.ColliderDesc.cuboid(x / 2, y / 2, z / 2)
      .setTranslation(entry.position.x, entry.position.y, entry.position.z)
      .setRotation(quaternion).setFriction(.28).setRestitution(0), this.body);
    collider.userData = { kind, ...metadata };
    this.colliders.push(collider);
    return collider;
  }

  createBarriers(steel, screen, kerb) {
    const count = this.course.points.length;
    const inside = [], solid = [], panels = [], topRails = [], posts = [];
    const cube = new THREE.BoxGeometry(1, 1, 1);
    for (const [side, sign, width, defaultHeight] of [
      ['leftBoundary', -1, this.data.barrier.insideWidth, .30],
      ['rightBoundary', 1, this.data.barrier.outsideWidth, .60],
    ]) {
      const edge = this.data[side];
      const centers = edge.map((p, i) => point(p).add(new THREE.Vector3(-this.tangents[i].z, 0, this.tangents[i].x).multiplyScalar(sign * width / 2)));
      for (let i = 0; i < count; i++) {
        const elevated = (this.data.elevatedSpans ?? []).some(span => i >= span.startIndex
          && this.arcs[i] <= (span.descentEndArcM ?? span.endArcM));
        const outside = side === 'rightBoundary' || elevated;
        const height = outside ? .60 : defaultHeight;
        const a = centers[i], b = centers[(i + 1) % count], direction = b.clone().sub(a);
        const length = direction.length();
        direction.normalize();
        const across = new THREE.Vector3().crossVectors(UP, direction).normalize();
        const upright = new THREE.Vector3().crossVectors(direction, across).normalize();
        const quaternion = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, upright, direction));
        const middle = a.clone().lerp(b, .5);
        const segment = (bottom, h) => ({ position: middle.clone().addScaledVector(upright, bottom + h / 2),
          quaternion, scale: [width, h, length + .02] });
        const whole = segment(0, height);
        this.boxCollider(whole, 'track-barrier', { side, index: i, height, wallRole: outside ? 'outside' : 'median', overlapM: .02 });
        if (!outside) inside.push({ ...whole, color: Math.floor(this.arcs[i] / .55) % 2 ? 0xd95646 : 0xd4d0bf });
        else {
          solid.push({ ...segment(0, .18), color: Math.floor(this.arcs[i] / .55) % 2 ? 0xd95646 : 0xd4d0bf });
          panels.push(segment(.18, .42));
          topRails.push(segment(.582, .018));
        }
      }
      for (let s = 0; s < this.length; s += 1.2) {
        let i = 0;
        while (i < count - 1 && this.arcs[i + 1] <= s) i++;
        if (side === 'leftBoundary' && !(this.data.elevatedSpans ?? []).some(span => i >= span.startIndex
          && this.arcs[i] <= (span.descentEndArcM ?? span.endArcM))) continue;
        const fraction = (s - this.arcs[i]) / (this.arcs[i + 1] - this.arcs[i]);
        posts.push({ position: centers[i].clone().lerp(centers[(i + 1) % count], fraction).addScaledVector(UP, .3),
          yaw: Math.atan2(-this.tangents[i].x, -this.tangents[i].z), scale: [width, .6, .024] });
      }
    }
    this.instances(cube, kerb, inside, 'Opaque 300mm physical median');
    this.instances(cube, kerb, solid, 'Opaque 180mm outside wall bases');
    this.instances(cube, screen, panels, 'Transparent 420mm grid safety panels');
    this.instances(cube, steel, topRails, 'Visible safety screen top rails');
    this.instances(cube, steel, posts, 'Visible safety screen upright posts at 1.2m');
  }

  mesh(value, material, name, physical = false) {
    this.geometries.add(value);
    const mesh = new THREE.Mesh(value, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.root.add(mesh);
    if (physical) {
      const vertices = new Float32Array(value.getAttribute('position').array);
      const indices = new Uint32Array(value.index.array);
      const collider = this.world.createCollider(this.RAPIER.ColliderDesc.trimesh(vertices, indices)
        .setFriction(.28).setRestitution(0), this.body);
      collider.userData = { kind: name.includes('asphalt') ? 'track-floor' : 'track-barrier', name };
      this.colliders.push(collider);
    }
    return mesh;
  }

  instances(value, material, transforms, name) {
    this.geometries.add(value);
    const result = new THREE.InstancedMesh(value, material, transforms.length);
    result.name = name;
    transforms.forEach((entry, i) => {
      this._dummy.position.copy(entry.position);
      if (entry.quaternion) this._dummy.quaternion.copy(entry.quaternion);
      else this._dummy.rotation.set(0, entry.yaw || 0, 0);
      this._dummy.scale.set(...(entry.scale || [1, 1, 1]));
      this._dummy.updateMatrix();
      result.setMatrixAt(i, this._dummy.matrix);
      if (entry.color !== undefined) result.setColorAt(i, this._color.set(entry.color));
    });
    result.instanceMatrix.needsUpdate = true;
    if (result.instanceColor) result.instanceColor.needsUpdate = true;
    result.computeBoundingSphere();
    this.root.add(result);
    return result;
  }

  sample(distance) {
    const s = ((distance % this.length) + this.length) % this.length;
    let lo = 0, hi = this.arcs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.arcs[mid] <= s) lo = mid; else hi = mid; }
    const a = this.course.points[lo], b = this.course.points[(lo + 1) % this.course.points.length];
    const f = (s - this.arcs[lo]) / (this.arcs[lo + 1] - this.arcs[lo]);
    const position = point(a).lerp(point(b), f);
    const tangent = point(b).sub(point(a)); tangent.y = 0; tangent.normalize();
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x);
    const width = this.data.laneWidths ? this.data.laneWidths[lo]
      + (this.data.laneWidths[(lo + 1) % this.course.points.length] - this.data.laneWidths[lo]) * f
      : (this.data.laneWidth ?? this.course.halfWidth * 2);
    return { position, tangent, right, yaw: Math.atan2(-tangent.x, -tangent.z), index: lo, width };
  }

  createStart(cream, steel) {
    const q = this.sample(0), transforms = [];
    for (let row = 0; row < 2; row++) for (let col = 0; col < 8; col++) {
      const p = q.position.clone().addScaledVector(q.right, -q.width / 2 + (col + .5) * q.width / 8)
        .addScaledVector(q.tangent, (row - .5) * .13); p.y += .004;
      transforms.push({ position: p, yaw: q.yaw, scale: [q.width / 8, .004, .13], color: (row + col) % 2 ? 0x252a30 : 0xfff1d2 });
    }
    const checker = this.material({ color: 0xffffff, roughness: .9 });
    this.instances(new THREE.BoxGeometry(1, 1, 1), checker, transforms, 'Start finish checker stripe');
    const pillars = [-1, 1].map(sign => ({ position: q.position.clone().addScaledVector(q.right, sign * (q.width / 2 + .24)).addScaledVector(UP, .46), yaw: q.yaw, scale: [.045, .92, .045] }));
    this.instances(new THREE.BoxGeometry(1, 1, 1), steel, pillars, 'Start arch outside track barriers');
    const banner = this.material({ color: 0xf2b93e, roughness: .75 });
    this.instances(new THREE.BoxGeometry(1, 1, 1), banner, [{ position: q.position.clone().addScaledVector(UP, .94), yaw: q.yaw, scale: [q.width + .52, .16, .045] }], 'Golden festival start arch');
    const pennants = [];
    for (let i = 0; i < 9; i++) pennants.push({ position: q.position.clone().addScaledVector(q.right, (i - 4) * .145).addScaledVector(UP, .91), yaw: q.yaw, scale: [.08, .08, .055], color: i % 2 ? 0xd95646 : 0xd4d0bf });
    this.instances(new THREE.ConeGeometry(.5, 1, 3), checker, pennants, 'Start arch pennants');
  }

  createBoards(cream) {
    const candidates = [];
    for (let i = 2; i < this.course.points.length - 2; i++) {
      if (this.data.curvatures[i] > .24 && this.data.curvatures[i] >= this.data.curvatures[i - 1]
        && this.data.curvatures[i] >= this.data.curvatures[i + 1]
        && (!candidates.length || this.arcs[i] - candidates.at(-1) > 7)) candidates.push(this.arcs[i]);
    }
    const boards = [], chevrons = [], stands = [];
    for (const s of candidates) {
      const q = this.sample(s - 2), turn = this.sample(s + .6).tangent.clone().cross(this.sample(s - .6).tangent).y;
      const p = q.position.clone().addScaledVector(q.right, q.width / 2 + .22).addScaledVector(UP, .30);
      boards.push({ position: p, yaw: q.yaw, scale: [.28, .18, .035] });
      stands.push({ position: p.clone().addScaledVector(UP, -.15), yaw: q.yaw, scale: [.025, .30, .025] });
      const marker = p.clone().addScaledVector(q.tangent, -.021);
      chevrons.push({ position: marker, yaw: q.yaw, scale: [turn < 0 ? 1 : -1, 1, 1] });
    }
    this.instances(new THREE.BoxGeometry(1, 1, 1), cream, boards, 'Corner warning boards before bends');
    this.instances(new THREE.BoxGeometry(1, 1, 1), cream, stands, 'Corner board posts outside lane');
    const red = this.material({ color: 0xd95646, roughness: .8, side: THREE.DoubleSide });
    const shape = new THREE.Shape();
    shape.moveTo(.045, .065); shape.lineTo(-.055, 0); shape.lineTo(.045, -.065);
    shape.lineTo(.075, -.035); shape.lineTo(.020, 0); shape.lineTo(.075, .035); shape.closePath();
    this.instances(new THREE.ShapeGeometry(shape), red, chevrons, 'Directional red corner chevrons');
  }

  createFlags(steel) {
    const poles = [], flags = [];
    const colors = [0xe4aa39, 0xd95646, 0x63b9b0, 0xd4d0bf];
    let k = 0;
    for (let s = 10; s < this.length; s += 35) {
      const q = this.sample(s), p = q.position.clone().addScaledVector(q.right, q.width / 2 + .37);
      poles.push({ position: p.clone().addScaledVector(UP, .34), yaw: q.yaw, scale: [.018, .68, .018] });
      flags.push({ position: p.clone().addScaledVector(UP, .58).addScaledVector(q.right, .09), yaw: q.yaw, scale: [.18, .14, .008], color: colors[k++ % colors.length] });
    }
    this.instances(new THREE.BoxGeometry(1, 1, 1), steel, poles, 'Food festival flag poles outside track');
    const fabric = this.material({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide });
    this.instances(new THREE.BoxGeometry(1, 1, 1), fabric, flags, 'Festival pennants');
  }

  createPickups() {
    // D37.5: 18 coffees (every other authored spot). 72 kept the player boosted almost all lap, so the AI pack could never stay close.
    const spots = [...new Set(this.data.pickups.map(p => p.arcM))].sort((a, b) => a - b);
    const keep = new Set(spots.filter((_, i) => i % 2 === 0));
    this.pickups = this.data.pickups.filter(p => keep.has(p.arcM)).map((entry, index) => ({ ...entry, index, available: true, readyAt: 0 }));
    const bean = this.material({ color: 0x8d472c, emissive: 0x4e210d, emissiveIntensity: .45, roughness: .5 });
    const cup = this.material({ color: 0xffe3a3, emissive: 0x61451c, emissiveIntensity: .22, roughness: .3 });
    const glow = this.material({ color: 0xffcf55, transparent: true, opacity: .78, depthWrite: false }, true);
    const count = this.pickups.length, initial = this.pickups.map(p => ({ position: point(p.position), scale: [0, 0, 0] }));
    this.beanMesh = this.instances(new THREE.SphereGeometry(1, 12, 8), bean, initial, 'Coffee bean pickup tokens');
    this.cupMesh = this.instances(new THREE.CylinderGeometry(.045, .032, .08, 12), cup, initial, 'Coffee cup pickup tokens');
    this.handleMesh = this.instances(new THREE.TorusGeometry(.028, .008, 5, 10), cup, initial, 'Cup token handles');
    this.ringMesh = this.instances(new THREE.TorusGeometry(.12, .009, 5, 20), glow, initial, 'Pickup gold rings');
    this.pickupMeshes = [this.beanMesh, this.cupMesh, this.handleMesh, this.ringMesh];
    for (const mesh of this.pickupMeshes) { mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.frustumCulled = false; }
    void count;
    this.update(0);
  }

  /** D37.4: doubles the coffee pickups. Extra pairs sit midway between the authored pairs,
   * only on straight, wide, non-elevated stretches. Collection / boost logic is untouched. */
  extraPickups() {
    const authored = this.data.pickups, spots = [...new Set(authored.map(p => p.arcM))].sort((a, b) => a - b);
    const extra = [], n = this.course.points.length;
    const stretch = (arc, back, fwd) => {
      for (let a = arc - back; a <= arc + fwd; a += .5) {
        const q = this.sample(a), i = q.index;
        if (this.data.curvatures[i] > .14 || q.width < 1.0 || (this.data.elevatedSpans ?? []).some(sp => i >= sp.startIndex
          && this.arcs[i] <= (sp.descentEndArcM ?? sp.endArcM) + 1)) return false;
      }
      return true;
    };
    spots.forEach((arc, k) => {
      const next = spots[k + 1] ?? (spots[0] + this.length), mid = (arc + next) / 2 % this.length;
      if (!stretch(mid, 1, 1)) return;
      const q = this.sample(mid), lateral = Math.min(.28, Math.max(.1, q.width / 2 - .3));
      [['bean', -1], ['cup', 1]].forEach(([kind, sign]) => {
        const p = q.position.clone().addScaledVector(q.right, sign * lateral);
        extra.push({ id: `coffee-x${k}${kind[0]}`, position: [p.x, p.y, p.z], arcM: mid, lateralM: sign * lateral, kind,
          radiusM: authored[0].radiusM, respawnSeconds: authored[0].respawnSeconds });
      });
    });
    void n;
    return extra;
  }

  update(dt) {
    if (this.disposed) return;
    this.decor?.update(dt);
    if (Number.isFinite(dt) && dt > 0) this.clock += dt;
    const dummy = this._dummy;
    for (const p of this.pickups) {
      if (!p.available && this.clock >= p.readyAt) p.available = true;
      const y = p.position[1] + .22 + Math.sin(this.clock * 2.6 + p.index * 1.7) * .025;
      const yaw = this.clock * 1.6 + p.index;
      const apply = (mesh, visible, scale, offset = [0, 0, 0], rotation = [0, yaw, 0]) => {
        dummy.position.set(p.position[0] + offset[0], y + offset[1], p.position[2] + offset[2]);
        dummy.rotation.set(...rotation);
        dummy.scale.set(...(p.available && visible ? scale : [0, 0, 0]));
        dummy.updateMatrix(); mesh.setMatrixAt(p.index, dummy.matrix);
      };
      apply(this.beanMesh, p.kind === 'bean', [.043, .064, .032]);
      apply(this.cupMesh, p.kind === 'cup', [1, 1, 1]);
      apply(this.handleMesh, p.kind === 'cup', [1, 1, 1], [.05 * Math.cos(yaw), 0, -.05 * Math.sin(yaw)]);
      apply(this.ringMesh, true, [1, 1, 1], [0, -.13, 0], [-Math.PI / 2, 0, 0]);
    }
    for (const mesh of this.pickupMeshes) mesh.instanceMatrix.needsUpdate = true;
  }

  tryCollect(position, timeSeconds) {
    if (this.disposed) return false;
    const x = Array.isArray(position) ? position[0] : position?.x;
    const y = Array.isArray(position) ? position[1] : position?.y;
    const z = Array.isArray(position) ? position[2] : position?.z;
    if (![x, y, z].every(Number.isFinite)) return false;
    if (Number.isFinite(timeSeconds)) this.clock = Math.max(this.clock, timeSeconds);
    for (const p of this.pickups) {
      if (!p.available && this.clock >= p.readyAt) p.available = true;
      if (p.available && Math.abs(y - p.position[1]) < .35
        && Math.hypot(x - p.position[0], z - p.position[2]) <= p.radiusM) {
        p.available = false; p.readyAt = this.clock + p.respawnSeconds;
        this.update(0);
        return true;
      }
    }
    return false;
  }

  reset() {
    if (this.disposed) return;
    this.clock = 0;
    for (const p of this.pickups) { p.available = true; p.readyAt = 0; }
    this.update(0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.decor?.dispose();
    this.root.removeFromParent();
    if (this.body && this.world.getRigidBody(this.body.handle)) this.world.removeRigidBody(this.body);
    this.colliders.length = 0;
    for (const value of this.geometries) value.dispose();
    for (const value of this.materials) value.dispose();
    for (const value of this.textures) value.dispose();
    this.root.clear();
    this.pickups.length = 0;
  }
}
