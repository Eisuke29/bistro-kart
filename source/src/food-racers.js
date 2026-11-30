import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// D34: metres, ground origin, forward -Z. Each racer owns its materials, so
// camera occlusion never fades a rival. One generated atlas is shared on GPU.
let atlas = null;
export function setFoodAtlas(texture) { atlas = texture; }
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const TYPES = ['croissant', 'macaron', 'baguette', 'coffee'];
const TILES = { croissant: [0, .5], macaron: [.5, .5], baguette: [0, 0], coffee: [.5, 0] };
const PALETTE = { croissant: 0xe9a34b, macaron: 0xe35e97, baguette: 0xe3b46b, coffee: 0xf4e7cf };
const clamp = THREE.MathUtils.clamp;

function tileUV(geometry, type) {
  const uv = geometry.attributes.uv;
  const [x, y] = TILES[type];
  const pad = .003;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, x + pad + uv.getX(i) * (.5 - 2 * pad), y + pad + uv.getY(i) * (.5 - 2 * pad));
  }
  return geometry;
}

function sweep(curve, radius, { segments = 64, radial = 12, axis = V(0, 0, 1), depth = 1 } = {}) {
  const pos = [], uv = [], indices = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    const n = axis.clone().cross(tangent).normalize();
    const b = tangent.clone().cross(n).normalize();
    const r = radius(t);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2;
      const q = p.clone().addScaledVector(n, Math.cos(a) * r).addScaledVector(b, Math.sin(a) * r * depth);
      pos.push(q.x, q.y, q.z); uv.push(t, j / radial);
      if (i < segments && j < radial) {
        const s = i * (radial + 1) + j;
        indices.push(s, s + 1, s + radial + 1, s + 1, s + radial + 2, s + radial + 1);
      }
    }
  }
  for (const end of [0, 1]) {
    const p = curve.getPoint(end), center = pos.length / 3, ring = end * segments * (radial + 1);
    pos.push(p.x,p.y,p.z); uv.push(end,.5);
    for(let j=0;j<radial;j++) {
      if(end)indices.push(center,ring+j,ring+j+1);else indices.push(center,ring+j+1,ring+j);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(indices); g.computeVertexNormals();
  return g;
}

function curve(points, closed = false) { return new THREE.CatmullRomCurve3(points.map(p => V(...p)), closed, 'centripetal'); }
function rounded(w, h, d, r = .008) { return new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 3, h / 3, d / 3)); }
function ellipsoid(x, y, z) { return new THREE.SphereGeometry(1, 24, 16).scale(x, y, z); }

// ---- D37 character acting: expressions, reactions, finish poses --------------
// Pure data/maths (no THREE state) so tests can inspect it directly.
export const EXPRESSIONS = ['normal', 'happy', 'surprised', 'dizzy', 'determined', 'sad'];
// ex/ey: eye scale, er: eye tilt (mirrored by side), by: brow lift [m], br: brow tilt (mirrored), spin: eye spin rad/s
const EXPR = {
  normal:     { ex: 1,    ey: 1,    er: 0,   by: 0,     br: 0,    spin: 0,  mouth: 'smile' },
  happy:      { ex: 1.05, ey: .38,  er: 0,   by: .004,  br: -.10, spin: 0,  mouth: 'grin' },
  surprised:  { ex: 1.25, ey: 1.45, er: 0,   by: .010,  br: 0,    spin: 0,  mouth: 'o' },
  dizzy:      { ex: 1.12, ey: 1.12, er: 0,   by: .001,  br: -.22, spin: 14, mouth: 'wavy' },
  determined: { ex: 1,    ey: .68,  er: .20, by: -.002, br: .40,  spin: 0,  mouth: 'flat' },
  sad:        { ex: 1,    ey: .82,  er: -.2, by: .003,  br: -.34, spin: 0,  mouth: 'frown' },
};
export const REACTION_PRIORITY = {
  tumble: 5, finish: 4, trick: 3, jump: 2,
  'landing-nice': 1, bump: 1, obstacle: 1, pickup: 1, overtake: 1, overtaken: 1,
  select: 1, poke0: 1, poke1: 1, poke2: 1, wave: 0,
};
const TAU = Math.PI * 2, REACH = .225, ARM_RETURN = .2; // arms always back on the rim <= 0.2 s (< 0.25 s spec)
const ease = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
const mulberry32 = (a) => () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const newPose = () => ({ l: null, r: null, legs: null, rx: 0, ry: 0, rz: 0, y: 0, spin: 0, rootSpin: 0 });
const both = (p, fn) => { p.l = fn(-1); p.r = fn(1); };
// Arm offsets are in the body frame, relative to the shoulder (+x = side outward, -z = forward).
const REACTIONS = {
  jump: { dur: .8, expr: [[0, 'happy']], pose(t, p) { both(p, (s) => [s * .07, .21 + .015 * Math.sin(t * 22), -.04]); p.y = .012 * Math.sin(Math.min(1, t / .8) * Math.PI); } },
  trick: { dur: .8, expr: [[0, 'happy']], pose(t, p) { both(p, (s) => [s * .225, .05 + .01 * Math.sin(t * 18), 0]); p.spin = TAU * ease(t / .8); p.y = .01; } },
  'landing-nice': { dur: .9, expr: [[0, 'happy']], pose(t, p) { p.r = [.09, .20 + .03 * Math.sin(t * 16), -.08]; p.rz = -.08; p.y = .008 * Math.sin(Math.min(1, t / .3) * Math.PI); } },
  tumble: { dur: 1, expr: [[0, 'dizzy']], pose(t, p) {
    const w = 8 * TAU * t, k = 1 - ease((t - .85) / .15);
    both(p, (s) => [s * (.14 + .07 * Math.sin(w + s * 1.3)) * k, .10 + .09 * Math.cos(w * 1.1 + s) * k, (-.05 + .06 * Math.sin(w + s * 2)) * k]);
    p.legs = (s) => [.05 * Math.sin(w + s * 1.7) * k, .06 * (1 + Math.sin(w * 1.2 + s)) * k, .04 * Math.cos(w + s) * k];
    p.rz = .16 * Math.sin(w) * k; p.rx = .1 * Math.sin(w * .7) * k;
  } },
  bump: { dur: .6, expr: [[0, 'surprised']], pose(t, p) { const k = Math.sin(Math.min(1, t / .6) * Math.PI); both(p, (s) => [s * .13, .12, .02]); p.rx = .34 * k; p.y = .006 * k; } },
  pickup: { dur: .7, expr: [[0, 'happy']], pose(t, p) { p.r = [.07 + .02 * Math.sin(t * 18), .20, -.06]; p.y = .006 * Math.sin(Math.min(1, t / .7) * Math.PI); } },
  overtake: { dur: .9, expr: [[0, 'happy']], pose(t, p) { p.ry = .5 * Math.sin(Math.min(1, t / .9) * Math.PI) ** .5; p.r = [.09, .17, -.1]; } },
  overtaken: { dur: 1.2, expr: [[0, 'surprised'], [.4, 'determined']], pose(t, p) { p.rx = t < .4 ? .16 : .0; both(p, () => null); } },
  wave: { dur: 1.4, expr: [[0, 'happy']], pose(t, p) { p.r = [.08 + .05 * Math.sin(t * 15), .19, -.02]; p.rz = -.05; } },
  select: { dur: 1.8, expr: [[0, 'happy']], pose(t, p) { p.rootSpin = t < .8 ? TAU * ease(t / .8) : 0; if (t >= .8) p.r = [.08 + .03 * Math.sin(t * 12), .20, -.04]; p.y = t < .8 ? .01 * Math.sin(t / .8 * Math.PI) : 0; } },
  poke0: { dur: 1.3, expr: [[0, 'surprised'], [.5, 'happy']], pose(t, p) { if (t < .5) { both(p, (s) => [s * .12, .13, .0]); p.rx = .22; p.y = .012; } else { p.r = [.07, .19, -.05]; p.y = .006 * Math.sin((t - .5) * 10); } } },
  poke1: { dur: 1.2, expr: [[0, 'happy']], pose(t, p) { p.rootSpin = t < .8 ? TAU * ease(t / .8) : 0; both(p, (s) => [s * .16, .08, 0]); } },
  poke2: { dur: 1.5, expr: [[0, 'dizzy'], [.8, 'happy']], pose(t, p) { p.rz = t < .8 ? .2 * Math.sin(t * 16) : 0; p.ry = t < .8 ? .3 * Math.sin(t * 11) : 0; if (t < .8) both(p, (s) => [s * .12, .12 + .04 * Math.sin(t * 14 + s), -.03]); } },
};
// Finish performance loops until the mode leaves celebrate/defeat.
const FINISH_EXPR = { 1: 'happy', 2: 'happy', 3: 'normal', 4: 'sad' };
function finishPose(rank, t, p) {
  if (rank === 1) { both(p, (s) => [s * (.08 + .03 * Math.sin(t * 9 + s)), .20 + .02 * Math.cos(t * 9), -.03]); p.y = .03 * Math.abs(Math.sin(t * Math.PI * 1.6)); p.rz = .05 * Math.sin(t * 7); }
  else if (rank === 2) { const c = .5 + .5 * Math.sin(t * TAU * 3); both(p, (s) => [s * (.015 + .035 * c), .02, -.17]); p.y = .005 * (1 - c); }
  else if (rank === 3) { both(p, (s) => [s * .17, -.02 + .03 * Math.sin(t * 3), -.06]); p.rz = .12 * Math.sin(t * 1.5); p.ry = .2 * Math.sin(t * 1.2); p.y = .008 * (1 + Math.sin(t * 3)); }
  else { p.rx = -.38; p.y = -.01; both(p, (s) => [s * .05, -.20, -.04]); p.rz = .03 * Math.sin(t * 1.5); }
}


export function createFoodRacer(type = 'croissant', { isPlayer = false } = {}) {
  if (!TYPES.includes(type)) throw new Error(`Unknown food racer: ${type}`);
  const root = new THREE.Group(); root.name = `food-racer-${type}`;
  root.userData.dimensions = { width: .350, length: .540, height: .405 };
  const materials = [], geometries = new Set();
  const material = (options) => {
    const m = new THREE.MeshStandardMaterial(options); materials.push(m); return m;
  };
  const food = material({ color: atlas ? 0xffffff : PALETTE[type], map: atlas, roughness: type === 'coffee' ? .30 : .55, metalness: 0, bumpMap: atlas, bumpScale: type === 'coffee' ? .0003 : .0014 });
  food.name = `food-surface-${type}`;
  const crust = material({ color: type === 'macaron' ? 0xbc3974 : type === 'coffee' ? 0xd3b99a : 0xa35b26, roughness: .62 });
  const butter = material({ color: type === 'macaron' ? 0xffe9d7 : 0xffd98e, roughness: .62 });
  const cloth = material({ color: 0x273a42, roughness: .84 });
  const stitch = material({ color: 0x6b858b, roughness: .9 });
  const glove = material({ color: 0xf4deab, roughness: .65 });
  const rubber = material({ color: 0x182329, roughness: .82 });
  const metal = material({ color: 0xb6cbd1, metalness: .76, roughness: .27 });
  const brass = material({ color: 0xddac55, metalness: .7, roughness: .32 });
  const black = material({ color: 0x221b19, roughness: .25 });
  const white = material({ color: 0xfffbeb, roughness: .17 });
  const coffee = material({ color: 0x351b13, roughness: .22 });
  const add = (parent, geometry, mat, position, rotation) => {
    geometries.add(geometry);
    const mesh = new THREE.Mesh(geometry, mat); mesh.castShadow = true; mesh.receiveShadow = true;
    if (position) mesh.position.set(...position);
    if (rotation) mesh.rotation.set(...rotation);
    parent.add(mesh); return mesh;
  };
  const fadd = (parent, geometry, position, rotation) => add(parent, tileUV(geometry, type), food, position, rotation);
  const tube = (parent, points, radius, mat, closed = false) => {
    const g=new THREE.TubeGeometry(curve(points, closed),Math.max(12,points.length*5),radius,7,closed);
    return add(parent,mat===food?tileUV(g,type):g,mat);
  };

  // Mechanical support lives inside the food hull; tyre contact is Y=0.
  add(root, rounded(.205, .027, .38), metal, [0, .061, 0]);
  for (const z of [-.165, .165]) add(root, new THREE.CylinderGeometry(.007, .007, .29, 8), metal, [0, .038, z], [0, 0, Math.PI / 2]);
  add(root, rounded(.14, .025, .15), cloth, [0, .1725, .035]);
  add(root, rounded(.14, .125, .028), cloth, [0, .224, .095], [-.16, 0, 0]);
  tube(root, [[-.055,.19,.079],[-.055,.26,.108],[.055,.26,.108],[.055,.19,.079]], .004, stitch);
  for (const x of [-.052, .052]) add(root, rounded(.043, .006, .07, .002), metal, [x, .041, -.205], [-.1, 0, 0]);

  // Distinct food hulls: the dominant silhouette is edible, not a decal.
  if (type === 'croissant') {
    const c = curve([[-.115,.094,-.218],[-.135,.10,-.09],[-.112,.108,.115],[0,.115,.207],[.112,.108,.115],[.135,.10,-.09],[.115,.094,-.218]]);
    fadd(root, sweep(c, t => .014 + .034 * Math.sin(Math.PI * t) ** .6, { axis: V(0,1,0), depth: .9 }));
    for (let i = 1; i <= 11; i++) {
      const t = i / 12, p = c.getPoint(t), tangent = c.getTangent(t), n = V(0,1,0).cross(tangent).normalize(), r = .014 + .034 * Math.sin(Math.PI*t)**.6;
      const ps = Array.from({length:17}, (_,j) => p.clone().addScaledVector(n, Math.cos(j/16*Math.PI*2)*r*1.008).addScaledVector(V(0,1,0), Math.sin(j/16*Math.PI*2)*r*.9).toArray());
      tube(root, ps, .0014, i%2 ? crust : butter);
    }
  } else if (type === 'macaron') {
    for (const y of [.093, .143]) fadd(root, ellipsoid(.153, .036, .245), [0,y,0]);
    add(root, ellipsoid(.15, .018, .235), butter, [0,.118,0]);
    for (let i = 0; i < 28; i++) {
      const a = i / 28 * Math.PI*2;
      add(root, ellipsoid(.012,.008,.012), butter, [Math.cos(a)*.144,.118,Math.sin(a)*.224]);
    }
  } else if (type === 'baguette') {
    fadd(root, ellipsoid(.132,.063,.252), [0,.113,0]);
    for (let i = 0; i < 5; i++) {
      const z=-.17+i*.08;
      tube(root,[[-.077,.153,z-.025],[0,.175,z],[.077,.153,z+.025]],.005,butter);
      tube(root,[[-.068,.159,z-.025],[0,.179,z],[.068,.159,z+.025]],.0018,crust);
    }
  } else {
    const pts = [[0,.062],[.110,.062],[.131,.076],[.148,.151],[.146,.170],[.137,.174],[.131,.157],[.115,.081],[0,.081]].map(p=>new THREE.Vector2(...p));
    const g = new THREE.LatheGeometry(pts,48); g.scale(1,1,1.63); fadd(root,g);
    add(root, new THREE.CylinderGeometry(.128,.128,.003,48).scale(1,1,1.63),coffee,[0,.157,0]);
    tube(root,[[.135,.156,.01],[.164,.151,.018],[.168,.103,.025],[.133,.095,.03]],.009,food);
    add(root,new THREE.TorusGeometry(.143,.006,8,48).rotateX(Math.PI/2).scale(1,1,1.63),brass,[0,.17,0]);
  }

  const wheels = [], wheelPivots = [];
  for (const z of [-.165,.165]) for (const side of [-1,1]) {
    const pivot = new THREE.Group(); pivot.position.set(side*.145,.038,z); root.add(pivot); wheelPivots.push(pivot);
    const wheel = new THREE.Group(); pivot.add(wheel); wheels.push(wheel);
    add(wheel,new THREE.CylinderGeometry(.038,.038,.060,24,1,true).rotateZ(Math.PI/2),rubber);
    for(const face of [-1,1]) {
      add(wheel,new THREE.RingGeometry(.023,.038,24).rotateY(face*Math.PI/2),rubber,[face*.030,0,0]);
      add(wheel,new THREE.CylinderGeometry(.024,.024,.002,20).rotateZ(Math.PI/2),brass,[face*.0278,0,0]);
      add(wheel,new THREE.CylinderGeometry(.009,.009,.004,12).rotateZ(Math.PI/2),metal,[face*.0275,0,0]);
      for(let j=0;j<5;j++) {
        const a=j*Math.PI*2/5;
        add(wheel,new THREE.SphereGeometry(.0024,6,4),metal,[face*.027,Math.sin(a)*.016,Math.cos(a)*.016]);
      }
    }
    for(const x of [-.021,0,.021]) add(wheel,new THREE.TorusGeometry(.0372,.0008,4,24).rotateY(Math.PI/2),cloth,[x,0,0]);
  }

  const steering = new THREE.Group(); steering.position.set(0,.204,-.1275); steering.rotation.x = -25*Math.PI/180; root.add(steering);
  const wheelTurn = new THREE.Group(); wheelTurn.name='steering-rim'; steering.add(wheelTurn);
  add(wheelTurn,new THREE.TorusGeometry(.055,.0048,8,32),rubber);
  add(wheelTurn,new THREE.CylinderGeometry(.009,.009,.012,10).rotateX(Math.PI/2),brass);
  for(const a of [-Math.PI/2,Math.PI/6,Math.PI*5/6]) tube(wheelTurn,[[0,0,0],[Math.cos(a)*.049,Math.sin(a)*.049,0]],.0035,metal);
  tube(root,[[0,.071,-.104],[0,.204,-.1275]],.006,metal);

  const driverRoot = new THREE.Group(); driverRoot.name = 'seated-food-driver'; root.add(driverRoot);
  const bodyPivot = new THREE.Group(); bodyPivot.position.set(0,.210,.040); driverRoot.add(bodyPivot);
  const foodGroup = new THREE.Group(); foodGroup.name='food-body'; foodGroup.position.y = -.325; bodyPivot.add(foodGroup);
  const foodMeshes = [];
  const bodyFood = (g,p,r) => { const m=fadd(foodGroup,g,p,r); foodMeshes.push(m); return m; };
  if(type==='croissant') {
    const c=curve([[-.125,.350,.012],[-.108,.415,0],[-.060,.455,0],[0,.464,0],[.060,.455,0],[.108,.415,0],[.125,.350,.012]]);
    bodyFood(sweep(c,t=>.014+.045*Math.sin(Math.PI*t)**.7,{depth:1.26}));
    const chest = curve([[0,.254,.008],[0,.288,.010],[0,.338,.002],[0,.389,-.003],[0,.418,0]]);
    bodyFood(sweep(chest,t=>.018+.050*Math.sin(Math.PI*t)**.55,{axis:V(1,0,0),depth:.88,segments:32}));
    for(let i=1;i<12;i++) {
      const t=i/12,p=c.getPoint(t),n=V(0,0,1).cross(c.getTangent(t)).normalize(),r=.014+.045*Math.sin(Math.PI*t)**.7;
      const ps=Array.from({length:17},(_,j)=>p.clone().addScaledVector(n,Math.cos(j/16*Math.PI*2)*r*1.004).addScaledVector(V(0,0,1),Math.sin(j/16*Math.PI*2)*r*1.265).toArray());
      tube(foodGroup,ps,.0013,i%3?crust:butter);
    }
    for(let i=0;i<5;i++) tube(foodGroup,[[-.045,.29+i*.022,-.023],[0,.30+i*.022,-.044],[.045,.29+i*.022,-.023]],.0016,butter);
  } else if(type==='macaron') {
    bodyFood(ellipsoid(.139,.133,.041),[0,.385,-.033]);
    bodyFood(ellipsoid(.139,.133,.041),[0,.385,.033]);
    const g=ellipsoid(.134,.126,.028); add(foodGroup,g,butter,[0,.385,0]); foodMeshes.push(foodGroup.children.at(-1));
    for(let i=0;i<32;i++) {const a=i/32*Math.PI*2; add(foodGroup,ellipsoid(.008,.008,.013),butter,[Math.cos(a)*.13,.385+Math.sin(a)*.124,0]);}
  } else if(type==='baguette') {
    bodyFood(ellipsoid(.091,.134,.075),[0,.385,0]);
    for(let i=0;i<4;i++) {
      const y=.292+i*.058;
      tube(foodGroup,[[-.054,y-.008,-.048],[-.014,y+.01,-.073],[.051,y+.022,-.054]],.006,butter);
      tube(foodGroup,[[-.05,y-.008,-.053],[-.014,y+.01,-.075],[.047,y+.021,-.059]],.0015,crust);
    }
  } else {
    const pts=[[0,.251],[.075,.251],[.091,.271],[.102,.496],[.100,.518],[.089,.518],[.087,.496],[.072,.272],[0,.272]].map(p=>new THREE.Vector2(...p));
    bodyFood(new THREE.LatheGeometry(pts,48));
    add(foodGroup,new THREE.CylinderGeometry(.089,.089,.004,48),coffee,[0,.500,0]);
    add(foodGroup,new THREE.TorusGeometry(.097,.006,10,48).rotateX(Math.PI/2),butter,[0,.512,0]);
    const handle=tube(foodGroup,[[.096,.459,0],[.132,.458,0],[.135,.370,0],[.091,.354,0]],.010,food); foodMeshes.push(handle);
    tube(foodGroup,[[-.028,.505,-.006],[.015,.506,-.025],[.038,.506,.006],[0,.506,.029],[-.025,.506,.004],[.009,.506,-.008]],.004,butter);
  }

  // Ray/surface construction: every eye, eyelid, nose and lip is embedded in
  // the ACTUAL food mesh. Its local transform follows the food, never world.
  const ray = new THREE.Raycaster();
  const frontZ = (x,y) => {
    root.updateMatrixWorld(true);
    const origin=foodGroup.localToWorld(V(x,y,-1));
    const dir=V(0,0,1).transformDirection(foodGroup.matrixWorld);
    ray.set(origin,dir);
    const hits=ray.intersectObjects(foodMeshes,false);
    if(!hits.length) throw new Error(`Face anchor misses ${type} at ${x},${y}`);
    return foodGroup.worldToLocal(hits[0].point.clone()).z;
  };
  const eyes=[], brows=[];
  const face=new THREE.Group(); face.name='face-expression'; foodGroup.add(face); // never merged: mouths swap by visibility
  for(const side of [-1,1]) {
    const x=side*.032,y=.430,z=frontZ(x,y);
    const eye=new THREE.Group(); eye.name=side<0?'eye-left':'eye-right'; eye.position.set(x,y,z-.001); foodGroup.add(eye); eyes.push(eye); eye.userData.side=side;
    add(eye,ellipsoid(.014,.019,.006),crust,[0,0,.001]);
    add(eye,ellipsoid(.011,.015,.009),black,[0,0,-.001]);
    add(eye,ellipsoid(.0036,.0045,.0018),white,[-.003,.004,-.009]);
    add(eye,ellipsoid(.0014,.0018,.001),white,[.003,-.004,-.009]);
    // Brow = own pivot group at its centre so it can lift and tilt per expression.
    const byc=.453, bz=frontZ(x,byc)-.001;
    const bg=new THREE.Group(); bg.name=side<0?'brow-left':'brow-right'; bg.position.set(x,byc,bz); foodGroup.add(bg); brows.push({group:bg,side,y:byc});
    const brow=[];
    for(let i=0;i<6;i++){const bx=x-.015+i*.006,by=byc+Math.sin(i/5*Math.PI)*.004;brow.push([bx-x,by-byc,frontZ(bx,by)-.001-bz]);}
    tube(bg,brow,.0022,crust);
  }
  add(foodGroup,ellipsoid(.006,.006,.007),crust,[0,.411,frontZ(0,.411)-.001]);
  const mouths={};
  const makeMouth=(name,build)=>{const g=new THREE.Group();g.name='mouth-'+name;g.visible=false;face.add(g);build(g);mouths[name]=g;};
  const mouthLine=(g,halfW,yFn,radius)=>{const pts=[];for(let i=0;i<13;i++){const u=i/12,x=(u*2-1)*halfW,y=yFn(u);pts.push([x,y,frontZ(x,y)-.0007]);}tube(g,pts,radius,black);};
  makeMouth('smile',g=>mouthLine(g,.020,u=>.395-.006*Math.sin(u*Math.PI),.0025));
  makeMouth('grin',g=>{mouthLine(g,.027,u=>.400-.014*Math.sin(u*Math.PI),.003);add(g,ellipsoid(.021,.007,.004),black,[0,.392,frontZ(0,.392)-.0016]);});
  makeMouth('o',g=>add(g,ellipsoid(.0085,.0115,.004),black,[0,.392,frontZ(0,.392)-.0015]));
  makeMouth('wavy',g=>mouthLine(g,.022,u=>.393+.004*Math.sin(u*Math.PI*3),.0025));
  makeMouth('flat',g=>mouthLine(g,.015,()=>.393,.0027));
  makeMouth('frown',g=>mouthLine(g,.019,u=>.390+.007*Math.sin(u*Math.PI),.0025));
  mouths.smile.visible=true;
  for(const side of [-1,1]) {const x=side*.049,y=.408;add(foodGroup,ellipsoid(.009,.004,.0018),butter,[x,y,frontZ(x,y)-.001]);}

  // Arms/legs have numerical two-bone IK: food anchors move with breathing,
  // hands follow the actual turning rim and shoes remain on the pedals.
  const limbs=[];
  for(const side of [-1,1]) {
    const arm=new THREE.Group(), leg=new THREE.Group(); driverRoot.add(arm,leg);
    const makeLimb=(parent,radius)=>({
      upper:add(parent,new THREE.CylinderGeometry(radius,radius*1.06,1,10),cloth),
      lower:add(parent,new THREE.CylinderGeometry(radius*.88,radius,1,10),cloth),
      joint:add(parent,new THREE.SphereGeometry(radius*1.1,12,8),cloth),
      cuff:add(parent,new THREE.SphereGeometry(radius*1.08,12,8),stitch),
    });
    const hand=new THREE.Group();hand.name=side<0?'hand-left':'hand-right';driverRoot.add(hand);
    add(hand,rounded(.024,.030,.021,.007),glove);
    for(let i=0;i<3;i++) add(hand,new THREE.CapsuleGeometry(.0036,.014,3,5),glove,[-.007+i*.007,-.001,-.011],[Math.PI*.36,0,0]);
    add(hand,new THREE.CapsuleGeometry(.0045,.013,3,6),glove,[side*-.013,.001,-.004],[0,0,side*-.6]);
    const boot=new THREE.Group();boot.position.set(side*.052,.044,-.207);driverRoot.add(boot);
    add(boot,rounded(.035,.043,.067,.009),cloth,[0,.025,-.006]);
    add(boot,rounded(.038,.009,.073,.003),rubber,[0,.0045,-.008]);
    for(let j=0;j<3;j++)add(boot,rounded(.023,.002,.002,.0005),stitch,[0,.038,-.020-j*.006]);
    limbs.push({side,arm:makeLimb(arm,.012),leg:makeLimb(leg,.016),hand,boot});
  }
  const setBone=(mesh,a,b)=>{
    mesh.position.copy(a).add(b).multiplyScalar(.5);
    mesh.quaternion.setFromUnitVectors(V(0,1,0),b.clone().sub(a).normalize());
    mesh.scale.y=a.distanceTo(b);
  };
  function solve(limb,a,b,length,pole) {
    const delta=b.clone().sub(a), distance=clamp(delta.length(),.001,length*2-.0001), d=delta.normalize();
    let bend=pole.clone().addScaledVector(d,-pole.dot(d));
    if(bend.lengthSq()<1e-8)bend=V(0,0,-1);bend.normalize();
    const joint=a.clone().addScaledVector(d,distance*.5).addScaledVector(bend,Math.sqrt(Math.max(0,length*length-distance*distance*.25)));
    setBone(limb.upper,a,joint);setBone(limb.lower,joint,b);limb.joint.position.copy(joint);
    limb.cuff.position.copy(a).lerp(joint,.14);limb.cuff.scale.set(1,.45,1);
  }

  const shadowMat = new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{opacity:{value:.27}},vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 vUv;uniform float opacity;void main(){float a=1.-smoothstep(.1,.5,length(vUv-.5));gl_FragColor=vec4(.08,.07,.05,a*opacity);}'});
  materials.push(shadowMat);
  const shadow=add(root,new THREE.PlaneGeometry(.44,.65),shadowMat,[0,.003,0],[-Math.PI/2,0,0]);shadow.castShadow=false;
  shadow.name='contact-shadow';

  // ---- acting state (D37 §7) -------------------------------------------------
  const rng=mulberry32(TYPES.indexOf(type)*7919+13);
  const blink={t:-1,next:2.5+2*rng(),starts:[],gaps:[]};
  const expr={name:'normal',remaining:null};
  const exprNow={...EXPR.normal};
  let cur=null;            // active reaction {type,def,t,idx}
  let finishOn=false, finishRank=null, finishT=0;
  let boostHold=0, waveClock=0, nextWave=3+3*rng(), idleW=0;
  let rootAngleWas=0;
  const armW={'-1':0,'1':0}; let legW=0;
  const lean={x:0,y:0,z:0,by:0};
  const setExpression=(name,seconds)=>{
    if(!EXPR[name])throw new Error(`Unknown expression: ${name}`);
    expr.name=name;expr.remaining=seconds>0?seconds:null;
  };
  const runTimeline=()=>{
    const tl=cur.def.expr;
    while(cur.idx<tl.length&&cur.t>=tl[cur.idx][0]){
      const next=tl[cur.idx+1];
      setExpression(tl[cur.idx][1],(next?next[0]:cur.def.dur)-tl[cur.idx][0]);
      cur.idx++;
    }
  };
  const finishRankNow=()=>finishRank??(driver.mode==='celebrate'?1:4);
  function react(kind){
    if(kind==='boost'){boostHold=.25;return true;}  // call every frame while boosting
    const def=REACTIONS[kind];
    if(!def)return false;
    const prio=REACTION_PRIORITY[kind];
    if(kind==='landing-nice'&&cur&&(cur.type==='jump'||cur.type==='trick'))cur=null; // touching down ends the air pose
    if(finishOn&&prio<REACTION_PRIORITY.finish)return false;
    if(cur&&REACTION_PRIORITY[cur.type]>prio)return false;
    cur={type:kind,def,t:0,idx:0};
    runTimeline();
    return true;
  }
  const driver={
    root:driverRoot,mode:'idle',activeAction:null,
    setMode(mode){
      if(mode===this.mode)return;
      const was=this.mode;this.mode=mode;
      if(mode==='celebrate'||mode==='defeat'){
        if(!finishOn){finishOn=true;finishT=0;if(cur&&REACTION_PRIORITY[cur.type]<REACTION_PRIORITY.finish)cur=null;}
      }else if(was==='celebrate'||was==='defeat'||mode==='idle'){
        finishOn=false;finishRank=null;cur=null;
        if(mode==='idle'){expr.name='normal';expr.remaining=null;boostHold=0;}
      }
    },
    setExpression,react,
    finish(rank){finishRank=Math.min(4,Math.max(1,rank|0||4));this.setMode(finishRank===1?'celebrate':'defeat');},
    setFinishRank(rank){finishRank=Math.min(4,Math.max(1,rank|0||4));},
    setBoost(on){if(on)boostHold=.25;},
    select(){return react('select');},
    poke(){this.pokeCount=(this.pokeCount||0);const ok=react('poke'+(this.pokeCount%3));if(ok)this.pokeCount++;return ok;},
    clearReaction(){cur=null;},
    getState(){return {
      expression:expr.name,effective:effectiveExpr(),reaction:cur?cur.type:null,reactionTime:cur?cur.t:0,
      finish:finishOn?finishRankNow():null,armWeights:[armW['-1'],armW['1']],legWeight:legW,
      blinkStarts:blink.starts.slice(),blinkGaps:blink.gaps.slice(),blinking:blink.t>=0,boost:boostHold>0,
    };},
    update(){},
  };
  function effectiveExpr(){
    if(expr.name!=='normal')return expr.name;
    if(finishOn)return FINISH_EXPR[finishRankNow()];
    if(boostHold>0)return 'determined';
    return 'normal';
  }
  const slew=(v,target,dt,rate)=>v<target?Math.min(target,v+dt*rate):Math.max(target,v-dt*rate);
  const Y_AXIS=V(0,1,0), NEUTRAL_Q=new THREE.Quaternion();
  let time=0, wheelAngle=0;
  const trail=new THREE.Group();root.add(trail);
  const pMat=material({color:0xffc450,emissive:0xff6500,emissiveIntensity:1.2,transparent:true,opacity:.8,depthWrite:false});
  for(let i=0;i<8;i++)add(trail,new THREE.OctahedronGeometry(.009),pMat,[(i%2?1:-1)*.1,.06,.24+i*.025]);
  function update(dt,{steer=0,speed=0,boost=false,enabled=true}={}) {
    const d=Math.min(.1,Math.max(0,dt||0));
    time+=d; wheelAngle-=speed*(dt||0)/.038;
    wheels.forEach((w,i)=>{w.rotation.x=wheelAngle;wheelPivots[i].rotation.y=i<2?steer*.42:0;});
    wheelTurn.rotation.z=-steer*.45;

    // timers: expression, boost hold, reaction, finish loop, idle wave
    if(expr.remaining!==null){expr.remaining-=d;if(expr.remaining<=0){expr.name='normal';expr.remaining=null;}}
    if(boost)boostHold=Math.max(boostHold,.25);
    const boosting=boostHold>0;
    boostHold=Math.max(0,boostHold-d);
    if(finishOn)finishT+=d;
    if(cur){cur.t+=d;runTimeline();if(cur.t>=cur.def.dur)cur=null;}
    if(driver.mode==='idle'&&!cur&&!finishOn){
      waveClock+=d;
      if(waveClock>=nextWave){waveClock=0;nextWave=6;react('wave');}
    }
    idleW=slew(idleW,driver.mode==='idle'&&!finishOn?1:0,d,4);

    // blink: deterministic per character, 0.12 s every 2.5-4.5 s
    if(blink.t>=0){blink.t+=d;if(blink.t>=.12)blink.t=-1;}
    else if(time>=blink.next){
      blink.t=0;blink.starts.push(time);
      const gap=2.5+2*rng();blink.gaps.push(gap);blink.next=time+gap;
    }
    const blinkK=blink.t>=0?Math.max(.12,Math.abs(blink.t-.06)/.06):1;

    // expression -> eyes / brows / mouth
    const eff=effectiveExpr(),E=EXPR[eff],ek=d>0?1-Math.exp(-d*22):1;
    for(const k of ['ex','ey','er','by','br','spin'])exprNow[k]+= (E[k]-exprNow[k])*ek;
    for(const eye of eyes){
      const s=eye.userData.side;
      eye.scale.set(exprNow.ex,exprNow.ey*blinkK,1);
      eye.rotation.z=s*exprNow.er+(exprNow.spin>.5?time*exprNow.spin*(s<0?1:-1):0);
    }
    for(const b of brows){b.group.position.y=b.y+exprNow.by;b.group.rotation.z=b.side*exprNow.br;}
    for(const name in mouths)mouths[name].visible=name===E.mouth;

    // pose: reaction > finish loop > idle
    const pose=newPose();
    if(cur)cur.def.pose(cur.t,pose);
    else if(finishOn)finishPose(finishRankNow(),finishT,pose);
    else if(driver.mode==='idle'){pose.y=.022*Math.sin(time*TAU*1.2);pose.rz=.02*Math.sin(time*TAU*.6);}
    pose.y*=cur||finishOn?1:idleW;

    const celebrating=driver.mode==='celebrate';
    const breathing=1+.004*Math.sin(time*3.2);
    foodGroup.scale.y=breathing;foodGroup.position.y=-.325*breathing;
    const lk=d>0?1-Math.exp(-d*20):1;
    lean.x+=((boosting?-.20:0)+pose.rx-lean.x)*lk;
    lean.y+=(pose.ry-lean.y)*lk;
    lean.z+=((-steer*.045)+pose.rz+(celebrating&&!cur?Math.sin(time*7)*.02:0)-lean.z)*lk;
    lean.by+=(pose.y-lean.by)*lk;
    bodyPivot.rotation.x=lean.x;
    bodyPivot.rotation.z=lean.z;
    bodyPivot.rotation.y=lean.y+pose.spin;
    bodyPivot.position.y=.210+lean.by;
    const rootAngle=pose.rootSpin;
    if(rootAngle!==0||rootAngleWas!==0)root.rotation.y=rootAngle;
    rootAngleWas=rootAngle;

    root.updateMatrixWorld(true);
    const bodyYaw=bodyPivot.rotation.y;
    legW=slew(legW,pose.legs?1:0,d,1/ARM_RETURN);
    for(const limb of limbs) {
      const shoulderX=type==='baguette'?.067:type==='coffee'?.085:.105;
      const shoulder=root.worldToLocal(foodGroup.localToWorld(V(limb.side*shoulderX,.440,-.020)));
      const grip=root.worldToLocal(wheelTurn.localToWorld(V(limb.side*.043,.0343,0)));
      const offset=limb.side<0?pose.l:pose.r;
      const key=String(limb.side);
      // Arm weight slews linearly; it always reaches 0 (= exactly on the rim) within ARM_RETURN seconds.
      armW[key]=slew(armW[key],offset?1:0,d,1/ARM_RETURN);
      if(offset)limb.reach=V(...offset);
      const hand=grip.clone();
      if(armW[key]>0&&limb.reach){
        const o=limb.reach.clone();if(o.length()>REACH)o.setLength(REACH);
        o.applyAxisAngle(Y_AXIS,bodyYaw);
        hand.lerp(shoulder.clone().add(o),ease(armW[key]));
      }
      solve(limb.arm,shoulder,hand,.120,V(limb.side,-.2,.05));
      limb.hand.position.copy(hand);
      limb.hand.quaternion.copy(steering.quaternion).multiply(wheelTurn.quaternion);
      if(armW[key]>0)limb.hand.quaternion.slerp(NEUTRAL_Q,ease(armW[key])*.6);
      const hip=root.worldToLocal(foodGroup.localToWorld(V(limb.side*.048,.325,0)));
      const ankle=V(limb.side*.052,.080,-.195),bootBase=V(limb.side*.052,.044,-.207);
      if(pose.legs)limb.legOff=V(...pose.legs(limb.side));
      if(legW>0&&limb.legOff){const o=limb.legOff.clone().multiplyScalar(ease(legW));ankle.add(o);limb.boot.position.copy(bootBase).add(o);}
      else limb.boot.position.copy(bootBase);
      solve(limb.leg,hip,ankle,.145,V(limb.side*.2,.5,-.7));
    }
    trail.visible=boosting&&enabled;
    trail.children.forEach((p,i)=>{p.position.z=.26+((time*1.8+i*.06)%.5);p.position.y=.06+Math.sin(time*13+i)*.018;p.rotation.x=time*4+i;});
  }
  // Merge static decorative meshes per material without changing joint nodes.
  // Food/face stay separate while testing their actual surface attachment.
  function mergeStatic(group) {
    const buckets=new Map();
    for(const child of [...group.children])if(child.isMesh&&!child.isSkinnedMesh&&child.material!==shadowMat){
      child.updateMatrix();const g=child.geometry.clone().applyMatrix4(child.matrix);geometries.add(g);
      const list=buckets.get(child.material)||[];list.push({g,mesh:child});buckets.set(child.material,list);
    }
    for(const [mat,list]of buckets)if(list.length>1){
      const inputs=list.map(x=>{if(!x.g.index)return x.g;const g=x.g.toNonIndexed();geometries.add(g);return g;});
      const g=mergeGeometries(inputs,false);if(!g)continue;
      list.forEach(x=>group.remove(x.mesh));add(group,g,mat);
    }
  }
  // Wheels are animated groups; their many bolts/treads can batch safely.
  wheels.forEach(mergeStatic);
  mergeStatic(foodGroup);
  mergeStatic(root);
  limbs.forEach(limb=>{mergeStatic(limb.hand);mergeStatic(limb.boot);});
  const setPlayer=(value)=>{root.userData.isPlayer=!!value;};setPlayer(isPlayer);
  update(0);
  root.userData.faceAnchors = eyes.map(e=>e.position.toArray());
  root.userData.foodType=type;
  return {root,wheels,driver,update,setPlayer,dispose(){geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());root.removeFromParent();}};
}
