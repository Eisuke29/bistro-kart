// D37.4 W2 演出エフェクト。Points 1本（最大800粒・加算合成）＋衝撃リング用の小さな Mesh プール。
// ここは「見た目だけ」。物理・当たり判定・ゲーム状態には一切触らない。
// 座標は全部ワールド座標の [x, y, z]（地面 = 車の中心 y - halfHeight）。
import * as THREE from 'three';

export const MAX_PARTICLES = 800;
export const NEAR_DISTANCE = 8; // AI の演出はカメラからこの距離（m）以内だけ
const MAX_RINGS = 8;
const SHAPE = { soft: 0, star: 1, bean: 2, square: 3 };
const TAU = Math.PI * 2;

/** 4 つの形（ソフト円・星・豆・紙片）を横に並べた 256x64 のアトラスを 1 枚の CanvasTexture で作る。 */
function makeAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const ctx = canvas.getContext('2d');
  // 0: ソフト円
  let g = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  // 1: 星（まわりにやわらかい光）
  g = ctx.createRadialGradient(96, 32, 0, 96, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(64, 0, 64, 64);
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? 27 : 11, a = -Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(96 + Math.cos(a) * r, 32 + Math.sin(a) * r);
  }
  ctx.closePath(); ctx.fillStyle = '#fff'; ctx.fill();
  // 2: コーヒー豆（楕円＋中央の割れ目。加算合成では暗い所が透けるので割れ目になる）
  ctx.save(); ctx.translate(160, 32); ctx.rotate(-0.6);
  ctx.beginPath(); ctx.ellipse(0, 0, 17, 25, 0, 0, TAU); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.beginPath(); ctx.moveTo(0, -22); ctx.bezierCurveTo(-9, -8, 9, 8, 0, 22);
  ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = 4; ctx.stroke();
  ctx.restore();
  // 3: 紙片
  ctx.fillStyle = '#fff'; ctx.fillRect(192 + 14, 14, 36, 36);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter; texture.generateMipmaps = false;
  return texture;
}

const VERTEX = `
attribute float aSize; attribute float aShape; attribute float aRot; attribute float aMix; attribute vec4 aColor;
uniform float uScale;
varying vec4 vColor; varying float vShape; varying float vRot; varying float vMix;
void main() {
  vMix = aMix; vColor = aColor; vShape = aShape; vRot = aRot;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aColor.a <= 0.002 ? 0.0 : clamp(aSize * uScale / max(0.05, -mv.z), 1.0, 220.0);
}`;
const FRAGMENT = `
uniform sampler2D uMap;
varying vec4 vColor; varying float vShape; varying float vRot; varying float vMix;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float c = cos(vRot), s = sin(vRot);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) discard;
  vec4 t = texture2D(uMap, vec2((vShape + p.x) * 0.25, 1.0 - p.y));
  // mix=1 は純粋な加算（光）、mix=0 は通常のアルファ合成（土煙・破片）。明るい街でも見えるよう中間も使う。
  float a = vColor.a * t.a;
  gl_FragColor = vec4(vColor.rgb * t.rgb * a, a * (1.0 - vMix));
}`;

const rand = (a, b) => a + Math.random() * (b - a);
const GROUND = 0.09; // 車の中心から地面までの高さ（半高さ）

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.camera = null;
    this.viewHeight = 720;
    const n = MAX_PARTICLES;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n);        // 残り秒（0 以下 = 空き）
    this.maxLife = new Float32Array(n).fill(1);
    this.size0 = new Float32Array(n); this.size1 = new Float32Array(n);
    this.gravity = new Float32Array(n); this.drag = new Float32Array(n);
    this.spin = new Float32Array(n);
    this.base = new Float32Array(n * 4);    // r g b a（初期値）
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aColor = new THREE.BufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    this.aShape = new THREE.BufferAttribute(new Float32Array(n), 1);
    this.aRot = new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
    this.aMix = new THREE.BufferAttribute(new Float32Array(n), 1);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.aPos);
    geometry.setAttribute('aColor', this.aColor);
    geometry.setAttribute('aSize', this.aSize);
    geometry.setAttribute('aShape', this.aShape);
    geometry.setAttribute('aRot', this.aRot);
    geometry.setAttribute('aMix', this.aMix);
    this.uniforms = { uMap: { value: makeAtlas() }, uScale: { value: 600 } };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, toneMapped: false,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'D37 particles'; this.points.frustumCulled = false; this.points.renderOrder = 20;
    scene.add(this.points);
    this.cursor = 0;
    this.alive = 0;
    // 衝撃リング（地面に平らな輪が広がる）
    this.ringGeometry = new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2);
    this.rings = [];
    for (let i = 0; i < MAX_RINGS; i += 1) {
      const mesh = new THREE.Mesh(this.ringGeometry, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false }));
      mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 21;
      scene.add(mesh);
      this.rings.push({ mesh, life: 0, maxLife: 1, r0: 0.1, r1: 1 });
    }
    this.followers = [];   // 時間つきの継続演出（横転の星・トリックのスパーク・紙吹雪）
    this.accum = new Map(); // 車ごとの粒の発生端数
    this.shakeAmp = 0; this.shakeLeft = 0; this.shakeTime = 0;
    this.shakeVec = new THREE.Vector3();
    this.tmp = new THREE.Vector3();
  }

  get activeCount() { return this.alive; }

  setCamera(camera, viewHeight) {
    this.camera = camera;
    if (viewHeight) this.viewHeight = viewHeight;
    // 粒の大きさ（m）→ ピクセル：画面高さ / (2 tan(fov/2))
    this.uniforms.uScale.value = this.viewHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
  }

  /** プレイヤーは常に出す。それ以外はカメラから 8m 以内だけ。 */
  near(pos, force = false) {
    if (force) return true;
    if (!this.camera) return false;
    const c = this.camera.position;
    return Math.hypot(pos[0] - c.x, pos[1] - c.y, pos[2] - c.z) <= NEAR_DISTANCE;
  }

  /** 粒を 1 つ出す。800 を超えたら一番古い所から上書き。 */
  emit(shape, p, v, life, size0, size1, rgb, alpha = 1, gravity = 0, drag = 0, spin = 0, mix = 0.65) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    if (this.life[i] <= 0) this.alive += 1;
    this.life[i] = life; this.maxLife[i] = life;
    this.pos[i * 3] = p[0]; this.pos[i * 3 + 1] = p[1]; this.pos[i * 3 + 2] = p[2];
    this.vel[i * 3] = v[0]; this.vel[i * 3 + 1] = v[1]; this.vel[i * 3 + 2] = v[2];
    this.size0[i] = size0; this.size1[i] = size1;
    this.gravity[i] = gravity; this.drag[i] = drag; this.spin[i] = spin;
    this.base[i * 4] = rgb[0]; this.base[i * 4 + 1] = rgb[1]; this.base[i * 4 + 2] = rgb[2]; this.base[i * 4 + 3] = alpha;
    this.aShape.array[i] = SHAPE[shape] ?? 0; this.aShape.needsUpdate = true;
    this.aRot.array[i] = Math.random() * TAU;
    this.aMix.array[i] = mix; this.aMix.needsUpdate = true;
  }

  ring(p, r0, r1, life, rgb, opacity = 0.9) {
    const r = this.rings.find((x) => x.life <= 0) ?? this.rings[0];
    r.life = life; r.maxLife = life; r.r0 = r0; r.r1 = r1; r.opacity = opacity;
    r.mesh.position.set(p[0], p[1], p[2]);
    r.mesh.material.color.setRGB(rgb[0], rgb[1], rgb[2]);
    r.mesh.visible = true; r.mesh.scale.setScalar(r0); r.mesh.material.opacity = opacity;
  }

  shake(amp = 0.04, duration = 0.15) { this.shakeAmp = amp; this.shakeLeft = duration; this.shakeDur = duration; }

  // ---------------- 演出 ----------------
  /** ジャンプ：踏み切りの土煙（地面から左右に広がる）。 */
  jumpDust(p, yaw) {
    const g = [p[0], p[1] - GROUND + 0.02, p[2]];
    for (let i = 0; i < 14; i += 1) {
      const a = rand(0, TAU), s = rand(0.15, 0.5);
      this.emit('soft', g, [Math.cos(a) * s, rand(0.05, 0.25), Math.sin(a) * s], rand(0.4, 0.7), 0.05, 0.16, [0.8, 0.7, 0.55], 0.6, -0.1, 2.2, 0, 0.05);
    }
  }

  /** 空中の星の軌跡（毎フレーム呼ぶ。dt で発生量を決める）。 */
  starTrail(key, p, dt) {
    const n = this.#rate(key, 26, dt);
    for (let i = 0; i < n; i += 1) {
      this.emit('star', [p[0] + rand(-0.04, 0.04), p[1] + rand(-0.03, 0.05), p[2] + rand(-0.04, 0.04)], [rand(-0.1, 0.1), rand(0.0, 0.15), rand(-0.1, 0.1)], rand(0.35, 0.6), 0.075, 0.02, [1, rand(0.8, 0.95), 0.4], 0.95, 0, 1, rand(-6, 6));
    }
  }

  /** トリック：車のまわりを回るスパーク（0.5 秒）。 */
  trickSparks(getPos) { this.followers.push({ kind: 'spin', t: 0, dur: 0.5, getPos, acc: 0 }); }

  /** 着地：地面に広がる土煙リング。nice は金色（粒＋リング）。 */
  landing(p, gold) {
    const g = [p[0], p[1] - GROUND + 0.02, p[2]];
    const col = gold ? [1, 0.82, 0.3] : [0.82, 0.72, 0.57];
    const n = gold ? 26 : 20;
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * TAU + rand(-0.1, 0.1), s = rand(0.5, 0.9);
      this.emit(gold && i % 2 ? 'star' : 'soft', g, [Math.cos(a) * s, rand(0.04, 0.18), Math.sin(a) * s], rand(0.35, 0.65), gold ? 0.07 : 0.07, gold ? 0.04 : 0.2, col, gold ? 0.95 : 0.7, 0, 2.4, 0, gold ? 0.6 : 0.05);
    }
    if (gold) this.ring([g[0], g[1] + 0.01, g[2]], 0.08, 0.7, 0.45, [1, 0.8, 0.25], 0.9);
  }

  /** 壁ヒット：火花。normal は壁から車へ向かう向き（無ければ前後の向きで代用）。 */
  wallSparks(p, normal, power = 1) {
    const n = Math.round(10 + 14 * Math.min(1, power));
    const nx = normal?.[0] ?? 0, nz = normal?.[2] ?? 0;
    const g = [p[0] - nx * 0.1, p[1] - GROUND + 0.07, p[2] - nz * 0.1];
    for (let i = 0; i < n; i += 1) {
      const s = rand(0.6, 1.8);
      this.emit('soft', g, [nx * s + rand(-0.6, 0.6), rand(0.2, 1.1), nz * s + rand(-0.6, 0.6)], rand(0.2, 0.45), 0.04, 0.012, [1, rand(0.7, 0.95), 0.35], 1, -3.2, 0.8);
    }
  }

  /** 横転：頭上を回る星を 1 秒。getPos は毎フレーム最新の車位置を返す。 */
  tumbleStars(getPos) { this.followers.push({ kind: 'stars', t: 0, dur: 1.0, getPos, acc: 0 }); }

  /** 障害物ヒット：食品の破片風（色とりどりの小片が弾ける）。 */
  debris(p) {
    const palette = [[1, 0.35, 0.25], [1, 0.85, 0.3], [0.95, 0.95, 0.85], [0.5, 0.9, 0.45], [1, 0.6, 0.2], [0.9, 0.5, 0.65]];
    for (let i = 0; i < 22; i += 1) {
      const a = rand(0, TAU), s = rand(0.5, 1.5);
      this.emit(i % 3 ? 'square' : 'soft', [p[0], p[1] - GROUND + 0.1, p[2]], [Math.cos(a) * s, rand(0.9, 2.0), Math.sin(a) * s], rand(0.5, 0.9), 0.045, 0.03, palette[i % palette.length], 1, -5.5, 0.3, rand(-8, 8), 0.1);
    }
  }

  /** コーヒー取得：豆と光のバースト＋衝撃リング。 */
  coffee(p) {
    const c = [p[0], p[1] + 0.02, p[2]];
    for (let i = 0; i < 18; i += 1) {
      const a = rand(0, TAU), s = rand(0.5, 1.4);
      this.emit('bean', c, [Math.cos(a) * s, rand(0.8, 1.9), Math.sin(a) * s], rand(0.7, 1.1), 0.075, 0.05, [1, 0.62, 0.3], 1, -4.2, 0.4, rand(-9, 9));
    }
    for (let i = 0; i < 14; i += 1) {
      const a = rand(0, TAU), s = rand(0.3, 0.9);
      this.emit('star', c, [Math.cos(a) * s, rand(0.3, 1.1), Math.sin(a) * s], rand(0.5, 0.9), 0.08, 0.02, [1, 0.88, 0.45], 1, -1.2, 0.8, rand(-4, 4));
    }
    this.emit('soft', c, [0, 0.1, 0], 0.5, 0.25, 0.9, [1, 0.75, 0.35], 0.6);
    this.ring([p[0], p[1] - GROUND + 0.05, p[2]], 0.08, 1.0, 0.5, [1, 0.72, 0.3], 0.95);
    this.ring([p[0], p[1] - GROUND + 0.1, p[2]], 0.05, 0.65, 0.35, [1, 0.95, 0.7], 0.8);
  }

  /** ブースト：車の後ろに炎と火花の尾（毎フレーム）。 */
  boostTrail(key, p, yaw, speed, dt) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw); // 進行方向
    const base = [p[0] - fx * 0.13, p[1] - GROUND + 0.075, p[2] - fz * 0.13];
    const flames = this.#rate(key + ':f', 90, dt);
    for (let i = 0; i < flames; i += 1) {
      const k = Math.random();
      this.emit('soft', [base[0] + rand(-0.025, 0.025), base[1] + rand(-0.015, 0.02), base[2] + rand(-0.025, 0.025)],
        [-fx * (0.7 + k) + rand(-0.12, 0.12), rand(-0.02, 0.15), -fz * (0.7 + k) + rand(-0.12, 0.12)], rand(0.22, 0.4),
        0.2, 0.06, k < 0.5 ? [1, 0.5, 0.1] : [1, 0.85, 0.3], 1, 0, 2, 0, 0.9);
    }
    const sparks = this.#rate(key + ':s', 26, dt);
    for (let i = 0; i < sparks; i += 1) {
      this.emit('star', base, [-fx * rand(0.6, 1.6) + rand(-0.5, 0.5), rand(0.1, 0.8), -fz * rand(0.6, 1.6) + rand(-0.5, 0.5)], rand(0.3, 0.55),
        0.045, 0.012, [1, 0.9, 0.5], 1, -2.6, 0.6, rand(-8, 8));
    }
  }

  /** ゴール：画面の前にふわっと降る紙吹雪（1.4 秒発生）。 */
  confetti() { this.followers.push({ kind: 'confetti', t: 0, dur: 1.4, getPos: null, acc: 0 }); }

  #rate(key, perSecond, dt) {
    const v = (this.accum.get(key) ?? 0) + perSecond * dt;
    const n = Math.floor(v);
    this.accum.set(key, v - n);
    return n;
  }

  // ---------------- 毎フレーム ----------------
  update(dt) {
    if (dt <= 0) return;
    // 継続演出
    for (const f of this.followers) {
      f.t += dt;
      const p = f.getPos?.();
      if (f.kind === 'stars' && p) {
        const n = this.#rate('tumble' + f.t.toFixed(0) + f.dur + (f.id ??= Math.random()), 80, dt);
        for (let i = 0; i < n; i += 1) {
          const a = f.t * 11 + (i * TAU) / Math.max(1, n);
          this.emit('star', [p[0] + Math.cos(a) * 0.12, p[1] + 0.2 + Math.sin(f.t * 5) * 0.015, p[2] + Math.sin(a) * 0.12], [0, 0, 0], 0.26, 0.085, 0.045, [1, 0.88, 0.3], 1, 0, 0, 6);
        }
      } else if (f.kind === 'spin' && p) {
        for (let i = 0; i < 3; i += 1) {
          const a = f.t * 20 + (i * TAU) / 3, h = 0.04 + 0.2 * (f.t / f.dur);
          this.emit('star', [p[0] + Math.cos(a) * 0.14, p[1] + h, p[2] + Math.sin(a) * 0.14], [-Math.sin(a) * 0.5, 0.15, Math.cos(a) * 0.5], 0.28, 0.07, 0.015, i % 2 ? [1, 0.95, 0.5] : [0.6, 0.9, 1], 1, 0, 1.2, 8);
        }
      } else if (f.kind === 'confetti' && this.camera) {
        const cam = this.camera, fwd = this.tmp.set(0, 0, -1).applyQuaternion(cam.quaternion);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        const n = this.#rate('confetti', 110, dt);
        const hues = [[1, 0.35, 0.3], [1, 0.85, 0.3], [0.4, 0.9, 0.7], [0.5, 0.7, 1], [1, 0.6, 0.85]];
        for (let i = 0; i < n; i += 1) {
          const d = rand(0.7, 1.8), w = rand(-0.9, 0.9) * d * 0.6;
          this.emit(i % 4 === 0 ? 'star' : 'square', [cam.position.x + fwd.x * d + right.x * w, cam.position.y + rand(0.35, 0.7), cam.position.z + fwd.z * d + right.z * w],
            [rand(-0.2, 0.2), rand(-0.1, 0.3), rand(-0.2, 0.2)], rand(1.6, 2.6), 0.04, 0.035, hues[i % hues.length], 1, -0.55, 0.5, rand(-5, 5));
        }
      }
    }
    this.followers = this.followers.filter((f) => f.t < f.dur);
    // 粒
    let alive = 0;
    const colors = this.aColor.array, sizes = this.aSize.array, rots = this.aRot.array;
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      if (this.life[i] <= 0) { if (colors[i * 4 + 3] !== 0) colors[i * 4 + 3] = 0; continue; }
      this.life[i] -= dt;
      if (this.life[i] <= 0) { colors[i * 4 + 3] = 0; continue; }
      alive += 1;
      const k = 1 - this.life[i] / this.maxLife[i]; // 0→1
      const damp = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= damp; this.vel[i * 3 + 2] *= damp;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * damp + this.gravity[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      rots[i] += this.spin[i] * dt;
      sizes[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * k;
      const fade = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85; // すっと立ち上がって消える
      colors[i * 4] = this.base[i * 4]; colors[i * 4 + 1] = this.base[i * 4 + 1]; colors[i * 4 + 2] = this.base[i * 4 + 2];
      colors[i * 4 + 3] = this.base[i * 4 + 3] * Math.max(0.0001, fade);
    }
    this.alive = alive;
    this.aPos.needsUpdate = true; this.aColor.needsUpdate = true; this.aSize.needsUpdate = true; this.aRot.needsUpdate = true;
    // リング
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.mesh.visible = false; continue; }
      const k = 1 - r.life / r.maxLife, e = 1 - (1 - k) * (1 - k);
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      r.mesh.material.opacity = r.opacity * (1 - k);
    }
    // カメラ揺れ
    this.shakeTime += dt;
    if (this.shakeLeft > 0) this.shakeLeft = Math.max(0, this.shakeLeft - dt);
  }

  /** カメラに足す揺れ（カメラ座標系の x/y）。呼び出し側が次フレームの前に必ず引いて戻す。 */
  shakeOffset(camera) {
    if (this.shakeLeft <= 0) return this.shakeVec.set(0, 0, 0);
    const a = this.shakeAmp * (this.shakeLeft / this.shakeDur);
    this.shakeVec.set(Math.sin(this.shakeTime * 95) * a, Math.cos(this.shakeTime * 120) * a, 0).applyQuaternion(camera.quaternion);
    return this.shakeVec;
  }

  /** 画面遷移用：粒・リング・継続演出・揺れを即座に消す。 */
  clear() {
    this.life.fill(0); this.alive = 0;
    this.aColor.array.fill(0); this.aColor.needsUpdate = true;
    for (const r of this.rings) { r.life = 0; r.mesh.visible = false; }
    this.followers = []; this.accum.clear();
    this.shakeLeft = 0; this.shakeVec.set(0, 0, 0);
  }

  dispose() {
    this.scene.remove(this.points);
    this.points.geometry.dispose(); this.material.dispose(); this.uniforms.uMap.value.dispose();
    for (const r of this.rings) { this.scene.remove(r.mesh); r.mesh.material.dispose(); }
    this.ringGeometry.dispose();
  }
}
