import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { ACTION, RaceActions } from '../src/race-actions.js';
await RAPIER.init();

function fixture(){
 const points=[];for(let x=0;x<60;x++)points.push([x,0,0]);for(let z=0;z<40;z++)points.push([60,0,z]);for(let x=60;x>0;x--)points.push([x,0,40]);for(let z=40;z>0;z--)points.push([0,0,z]);
 const course={laps:2,halfWidth:.9,points,spawns:[0,1,2,3].map(i=>({position:[i*.42,0,0],yaw:0}))};
 const vehicles=[0,1,2,3].map(index=>({index,poseVersion:0,motion:{speed:index?3:5},position:[0,0,0],yaw:0,getYaw(){return this.yaw;},getPosition(){return this.position;},getForwardSpeed(){return this.motion.speed;},getHorizontalSpeed(){return Math.abs(this.motion.speed);},getVelocity(){return [index?-3:5,0,0];}}));
 return {vehicles,actions:new RaceActions({scene:new THREE.Scene(),course,vehicles})};
}
const tick=(actions,pressed=false,running=true)=>actions.step(1/60,{running,playerIndex:0,actionPressed:pressed});
test('Space hop has bounded real target height and lands without automatic free boost',()=>{
 const {actions}=fixture();tick(actions,true);assert(actions.getState(0).airborne);
 let peak=0;for(let i=0;i<55;i++){tick(actions);peak=Math.max(peak,actions.getState(0).height);}
 const s=actions.getState(0);assert(peak>.25&&peak<.30);assert.equal(s.height,0);assert.equal(s.airborne,false);assert.equal(s.boostRemaining,0);actions.dispose();
});
test('one air action rolls then grants a landing reward; repeated air presses cannot multiply it',()=>{
 const {actions}=fixture();tick(actions,true);for(let i=0;i<8;i++)tick(actions);tick(actions,true);
 let roll=0;for(let i=0;i<28;i++){tick(actions,true);roll=Math.max(roll,Math.abs(actions.getState(0).roll));}
 const s=actions.getState(0);assert(roll>Math.PI);assert.equal(actions.stats.tricks,1);assert.equal(actions.stats.jumps,1);assert.equal(s.roll,0);assert.equal(s.airborne,false);assert(s.boostRemaining>0);assert.equal(s.combo,1);actions.dispose();
});
test('paused airtime freezes and recovery pose changes reset its action state',()=>{
 const {actions,vehicles}=fixture();tick(actions,true);for(let i=0;i<8;i++)tick(actions);
 const old=JSON.stringify(actions.getState(0));for(let i=0;i<45;i++)tick(actions,true,false);assert.equal(JSON.stringify(actions.getState(0)),old);
 vehicles[0].poseVersion++;tick(actions);assert.equal(actions.getState(0).airborne,false);assert.equal(actions.getState(0).height,0);
 actions.reset();assert.equal(actions.stats.jumps,0);actions.dispose();
});
test('D37.5 an obstacle tumble rolls once, returns upright quickly, and cannot chain-lock a racer',()=>{
 const {actions,vehicles}=fixture();vehicles[0].motion.speed=5;
 for(let i=0;i<20;i++)actions.beginTumble(vehicles[0],'obstacle',1);
 assert.equal(actions.stats.tumbles,1);assert.equal(actions.getState(0).tumbleCause,'obstacle');
 assert.equal(actions.getState(0).tumbleRemaining,.6);assert.equal(actions.getState(0).contactCooldown,1.6);
 let peak=0;for(let i=0;i<45;i++){tick(actions);peak=Math.max(peak,actions.getState(0).bounce);}
 assert(peak>.095&&peak<=.10);assert.equal(actions.getState(0).roll,0);assert.equal(actions.getState(0).bounce,0);assert.equal(actions.getState(0).tumbleRemaining,0);
 actions.beginTumble(vehicles[0],'obstacle',1);assert.equal(actions.stats.tumbles,1,'cooldown blocks a chain');actions.dispose();
});
test('a jumpable bump has a real matching mesh and launches at its crest without position writes',()=>{
 const {actions,vehicles}=fixture();assert(actions.bumps.length>0);const bump=actions.bumps[0],car=vehicles[0];
 const at=u=>{car.position=bump.start.clone().addScaledVector(bump.tangent,u).toArray();};
 at(bump.length/2-.04);tick(actions);at(bump.length/2+.02);const unchanged=[...car.position];tick(actions);
 assert(actions.getState(0).airborne);assert(actions.getState(0).bumpFlight);assert.equal(actions.stats.bumps,1);assert.deepEqual(car.position,unchanged);
 assert(actions.root.getObjectByName('Physical jumpable speed bump '+bump.id));actions.dispose();
});

test('D37.5 kart-to-kart contact never tumbles and never warps, at any speed or depth',()=>{
 for(const c of [{fast:3.0,slow:1.6,depth:.001},{fast:5.6,slow:-4,depth:.5},{fast:1,slow:0,depth:.05}]){
  const {actions,vehicles}=fixture();const [a,b]=vehicles;
  a.motion.speed=c.fast;b.motion.speed=c.slow;
  for(const car of [a,b])car.getVelocity=function(){return [this.motion.speed,0,0];};
  const before=vehicles.map(car=>[...car.position]);actions.onContact(a,b,{depth:c.depth});
  assert.equal(actions.stats.tumbles,0,JSON.stringify(c));
  assert.deepEqual(vehicles.map(car=>car.position),before,'contact must never warp a car');actions.dispose();
 }
});

test('D37.5 walls never tumble a kart, whatever the impact speed',()=>{
 const {actions,vehicles}=fixture(),car=vehicles[0];
 for(const [speedInto,time] of [[2,1],[3.4,2],[9,3]])assert.equal(actions.onWallImpact(car,{speedInto,time}),false);
 assert.equal(actions.stats.tumbles,0);actions.dispose();
});

test('overlapping food obstacles tumble at 3.0 m/s, bounce slower cars, reject airborne cars, and retain the obstacle cause',()=>{
 for(const speed of [2.99999,3.0]){
  const {actions,vehicles}=fixture(),car=vehicles[0],obstacle=actions.obstacles[0];assert(obstacle);
  car.position=obstacle.start.toArray();car.yaw=obstacle.yaw;car.motion.speed=speed;
  const before=[...car.position];const events=tick(actions);
  assert.equal(actions.stats.tumbles,speed===3.0?1:0);
  if(speed===3.0)assert(events.some(e=>e.type==='tumble'&&e.cause==='obstacle'&&e.vehicleIndex===0));
  assert.deepEqual(car.position,before);actions.dispose();
 }
 const {actions,vehicles}=fixture(),car=vehicles[0],obstacle=actions.obstacles[0];
 car.position=obstacle.start.clone().add(new THREE.Vector3(0,.2,0)).toArray();car.motion.speed=5;tick(actions);
 assert.equal(actions.stats.tumbles,0);
 car.position=obstacle.start.toArray();car.yaw=obstacle.yaw;
 assert.equal(actions.onWallImpact(car,{speedInto:5,time:1}),true);
 assert.equal(actions.getState(0).tumbleCause,'obstacle');actions.dispose();
});

test('requestHop queues a2.25m/s launch with hop/jump events and cannot bypass cooldown',()=>{
 const {actions}=fixture();assert.equal(actions.requestHop(2),true);
 const events=tick(actions);assert(events.some(e=>e.type==='hop'&&e.vehicleIndex===2));
 assert(events.some(e=>e.type==='jump'&&e.vehicleIndex===2));
 assert.equal(actions.getState(2).verticalSpeed,2.25);assert.equal(actions.getState(2).hopCooldown,.65);
 assert.equal(actions.requestHop(2),false);assert.equal(actions.requestHop(99),false);actions.dispose();
});

test('all AI trick after0.17s except AI2 on alternating laps, including a nonzero player index',()=>{
 for(const lap of [0,1]){
  const {actions}=fixture();const progresses=[0,1,2,3].map(()=>({completedLaps:lap}));
  for(let index=0;index<3;index++)assert(actions.requestHop(index));
  actions.step(1/60,{running:true,playerIndex:3,progresses});
  for(let i=0;i<10;i++)actions.step(1/60,{running:true,playerIndex:3,progresses});
  for(let index=0;index<3;index++)assert.equal(actions.getState(index).hasTrick,false);
  actions.step(1/60,{running:true,playerIndex:3,progresses});
  assert.equal(actions.getState(0).hasTrick,true);assert.equal(actions.getState(1).hasTrick,true);
  assert.equal(actions.getState(2).hasTrick,lap===0);actions.dispose();
 }
});

const stubModel=()=>{const g=new THREE.Group();g.add(new THREE.Mesh(new THREE.BoxGeometry(1,.5,1),new THREE.MeshStandardMaterial({color:0xcc5533})));return g;};
const loadCourse=()=>JSON.parse(readFileSync(new URL('../public/assets/bistro/course-d36.json',import.meta.url),'utf8'));
test('moving boxes swing +-(local half width - 0.20m) with a 3.2s period and phases 0/.25/.5/.75 on kinematic bodies',()=>{
 const course=loadCourse();
 const world=new RAPIER.World({x:0,y:-9.81,z:0});world.timestep=1/60;
 const actions=new RaceActions({course,vehicles:[],world,RAPIER});
 try{
  assert.deepEqual(actions.movers.map(m=>m.phase),[0,.25,.5,.75]);
  assert.equal(ACTION.moverPeriod,3.2);
  for(const m of actions.movers){
   const half=Math.min(actions.sample(m.s-.3).width,actions.sample(m.s).width,actions.sample(m.s+.3).width)/2;
   assert(Math.abs(m.amplitude-(half-.20))<1e-12);
   assert.deepEqual([m.width,m.length,m.height],[.22,.22,.16]);
   assert(!actions.inSpiral(m.s));
   for(const t of [0,.4,.8,1.6,2.4,3.2,5.1]){
    assert.ok(Math.abs(actions.moverOffset(m,t)-m.amplitude*Math.sin(2*Math.PI*(t/3.2+m.phase)))<1e-12);
    assert.ok(Math.abs(actions.moverOffset(m,t)-actions.moverOffset(m,t+3.2))<1e-9,'period 3.2s');
   }
   // A quarter period after the zero crossing the box is at full amplitude.
   assert.ok(Math.abs(Math.abs(actions.moverOffset(m,0.8-m.phase*3.2))-m.amplitude)<1e-12);
   assert.equal(m.rigid.bodyType(),RAPIER.RigidBodyType.KinematicPositionBased);
   assert.equal(m.collider.shape.type,RAPIER.ShapeType.Cuboid);
   const h=m.collider.shape.halfExtents;assert(Math.abs(h.x-.11)<1e-7&&Math.abs(h.y-.08)<1e-7&&Math.abs(h.z-.11)<1e-7);
   assert(actions.root.getObjectByName('Moving bread box '+m.id));
  }
  // Stepping moves the box and its kinematic body together (setNextKinematicTranslation).
  const m=actions.movers[0],before=m.start.clone();
  for(let i=0;i<48;i++){actions.step(1/60,{running:true,playerIndex:0,worldSeconds:(i+1)/60});world.step();}
  assert.ok(m.start.distanceTo(before)>.05,'box moved');
  const expected=m.base.clone().addScaledVector(m.right,actions.moverOffset(m,actions.clock));
  assert.ok(m.start.distanceTo(expected)<1e-9);
  const body=m.rigid.translation();assert.ok(Math.hypot(body.x-expected.x,body.z-expected.z)<2e-3,'rapier body follows the box');
  assert.ok(Math.abs(m.offset)<=m.amplitude+1e-12);
  actions.reset();assert.ok(Math.abs(m.offset-actions.moverOffset(m,0))<1e-12);
 }finally{actions.dispose();world.free();}
});

test('a moving box tumbles a fast car at its current position, like a static box',()=>{
 const {actions,vehicles}=fixture(),car=vehicles[0],mover=actions.movers[0];
 assert(mover,'fixture course has a moving box');
 actions.step(1/60,{running:true,playerIndex:0,worldSeconds:.9});
 car.position=mover.start.toArray();car.yaw=mover.yaw;car.motion.speed=3.0;
 const events=actions.step(1/60,{running:true,playerIndex:0,worldSeconds:.9+1/60});
 assert(events.some(e=>e.type==='tumble'&&e.cause==='obstacle'&&e.vehicleIndex===0));
 actions.dispose();
});

test('finished racers cannot start another tumble or hop, while an existing roll still finishes',()=>{
 const {actions,vehicles}=fixture();vehicles[0].motion.speed=5;actions.beginTumble(vehicles[0],'obstacle',1);
 const progresses=[{finishedAt:1},null,null,null];
 for(let i=0;i<36;i++)actions.step(1/60,{running:true,playerIndex:0,progresses});
 assert.equal(actions.getState(0).tumbleRemaining,0);assert.equal(actions.getState(0).roll,0);
 assert.equal(actions.requestHop(0),false);
 for(let i=0;i<70;i++)actions.step(1/60,{running:true,playerIndex:0,progresses});
 assert.equal(actions.beginTumble(vehicles[0],'obstacle',1),false);assert.equal(actions.stats.tumbles,1);
 actions.dispose();
});

// ---- D37.4 W3: obstacle bounce, blue ramps, big jump ramps, Kenney food models ----
test('an obstacle touch below 3.0 m/s bounces: speed x0.6, 0.06 m sideways-and-away push through the vehicle contact correction, no tumble',()=>{
 const {actions,vehicles}=fixture(),car=vehicles[0],obstacle=actions.obstacles[0];
 const pushes=[];car.applyContactCorrection=delta=>pushes.push(delta);
 car.position=obstacle.start.clone().addScaledVector(obstacle.tangent,-.2).toArray();car.yaw=obstacle.yaw;car.motion.speed=2.0;
 const events=tick(actions);
 assert.equal(actions.stats.tumbles,0);assert(events.some(e=>e.type==='obstacle-bounce'&&e.vehicleIndex===0));
 assert.ok(Math.abs(car.motion.speed-1.2)<1e-12,'speed x0.6');
 for(let i=0;i<5;i++)tick(actions);
 const total=pushes.reduce((sum,d)=>[sum[0]+d[0],sum[1]+d[2]],[0,0]);
 assert.ok(Math.abs(Math.hypot(...total)-.06)<1e-9,'pushed 0.06 m in total');
 assert.ok(Math.abs(total[0]*obstacle.right.x+total[1]*obstacle.right.z)>.04,'mostly sideways so a slow kart slides around the box');
 const away=[car.position[0]-obstacle.start.x,car.position[2]-obstacle.start.z];
 assert(total[0]*away[0]+total[1]*away[1]>0,'push points away from the obstacle');
 assert(pushes.every(d=>d[1]===0&&Math.hypot(d[0],d[2])<=.02+1e-12),'small per-step pushes');
 car.motion.speed=2.0;tick(actions);assert.equal(actions.stats.obstacleBounces,1,'bounce cooldown');
 actions.dispose();
 const second=fixture(),still=second.vehicles[0];still.position=second.actions.obstacles[0].start.toArray();still.motion.speed=0;
 tick(second.actions);assert.equal(second.actions.stats.obstacleBounces,0,'a stopped car is not bounced');second.actions.dispose();
});

test('food models fall back to the plain shapes when loading fails (no browser, rejection, throw or no result)',async()=>{
 for(const loadModel of [undefined,()=>Promise.reject(new Error('404')),()=>{throw new Error('sync');},()=>Promise.resolve(null)]){
  const actions=new RaceActions({course:loadCourse(),vehicles:[],loadModel});
  assert.deepEqual(await actions.ready,{flags:0,foods:0,movers:0});
  for(const o of actions.obstacles){assert.equal(o.mesh.visible,true);assert(!o.model);assert(actions.root.getObjectByName('Food obstacle '+o.id+' '+o.food));}
  for(const m of actions.movers){assert(!m.model);assert(m.fallback.every(part=>part.visible));}
  assert(actions.flagSlots.every(slot=>slot.fallback.visible));
  actions.dispose();
 }
});

test('loaded food models are scaled to 0.16-0.20 m, sit on the road, glow slightly and leave the colliders untouched',async()=>{
 const course=loadCourse(),world=new RAPIER.World({x:0,y:-9.81,z:0}),urls=[];
 const actions=new RaceActions({course,vehicles:[],world,RAPIER,loadModel:url=>{urls.push(url);return Promise.resolve(stubModel());}});
 try{
  assert.deepEqual(await actions.ready,{flags:actions.flagSlots.length,foods:14,movers:4});
  const wanted=new Set([...ACTION.staticFoods,...ACTION.moverFoods].map(n=>'food/'+n+'.glb'));if(actions.flagSlots.length)wanted.add('ramp/flagCheckersSmall.glb');
  assert.deepEqual(new Set(urls.map(u=>u.replace(/^.*assets\/props\//,''))),wanted,'each GLB is requested once');
  assert.equal(urls.length,wanted.size);
  for(const o of actions.obstacles){
   assert(o.model&&!o.mesh.visible);
   const box=new THREE.Box3().setFromObject(o.model),size=box.getSize(new THREE.Vector3());
   assert(size.y>=.08&&size.y<=.20+1e-6,`height ${size.y}`);
   assert(Math.max(size.x,size.z)<=.24*2**.5+1e-6,'visual footprint fits the 0.22 m collider (max width 0.24 m)');
   assert.ok(Math.abs(box.min.y-o.start.y)<1e-6,'base on the road');
   assert(Math.hypot(size.x,size.z)<=ACTION.foodMaxWidth*2**.5*2**.5+1e-6,"footprint stays near the 0.4 m cap (box is yawed)");
   assert.equal(o.collider.shape.type,o.food==='tomato'?RAPIER.ShapeType.Cylinder:RAPIER.ShapeType.Cuboid);
   const h=o.collider.shape.halfExtents;if(h)assert(Math.abs(h.x-.11)<1e-7&&Math.abs(h.y-.08)<1e-7&&Math.abs(h.z-.11)<1e-7);
  }
  const materials=[];actions.root.traverse(o=>{if(o.isMesh&&o.parent?.parent?.name.startsWith('Food model'))materials.push(o.material);});
  assert(materials.length>0&&materials.every(m=>m.emissiveIntensity===.08));
  for(const m of actions.movers){
   assert(m.model);assert(m.fallback.every(part=>!part.visible));
   if(m.food==='pizza-box'){assert(m.model.children.length>=3,'pizza boxes are stacked up to the collider height');assert.ok(Math.abs(m.visualHeight-.16)<1e-9);}
  }
  assert.deepEqual(actions.movers.map(m=>m.food),actions.movers.map((m,i)=>ACTION.moverFoods[i%2]),'loaf-round and pizza-box alternate');
  assert(actions.flagSlots.every(slot=>!slot.fallback.visible&&slot.model));
 }finally{actions.dispose();world.free();}
});

const realCourse=()=>JSON.parse(readFileSync(new URL('../public/assets/bistro/course-d36.json',import.meta.url)));
const stubVehicles=()=>[0,1,2,3].map(index=>({index,poseVersion:0,motion:{speed:2},position:[0,0,0],yaw:0,getYaw(){return this.yaw;},getPosition(){return this.position;},getForwardSpeed(){return this.motion.speed;},getHorizontalSpeed(){return Math.abs(this.motion.speed);},getVelocity(){return [0,0,0];}}));
test('D37.5 four full-width jump ramps (lane width - 20 mm) with JUMP gates, and one MEGA JUMP ramp ending at the helix crest',()=>{
 const course=realCourse(),actions=new RaceActions({scene:new THREE.Scene(),course,vehicles:stubVehicles()});
 assert.equal(actions.ramps.length,4);assert.equal(actions.bigRamps.length,0);
 for(const r of actions.ramps){assert.equal(r.offset,0);assert.ok(Math.abs(r.width-(Math.min(actions.sample(r.s-3).width,actions.sample(r.s).width,actions.sample(r.s+3).width)-.02))<1e-9);
  assert.equal(r.length,.70);assert.equal(r.height,.07);assert.ok(r.gate&&r.gate.getObjectByName('JUMP sign'));}
 const m=actions.megaRamp;assert.ok(m&&m.kind==='mega');
 let crest=655;for(let i=655;i<=835;i++)if(course.points[i][1]>course.points[crest][1])crest=i;
 assert.equal(m.crestIndex,crest);assert.ok(Math.abs(m.s+m.length-actions.metrics.cumulative[crest])<1e-9);
 assert.ok(m.width>1.1);assert.ok(m.gate.getObjectByName('MEGA JUMP sign'));
 for(const f of [...actions.ramps,...actions.bumps,...actions.obstacles,...actions.movers]){const i=actions.sample(f.s).index;assert.ok(i<655||i>835,`feature ${f.id} inside helix/descent at ${i}`);}
 actions.dispose();
});
test('D37.5 MEGA JUMP: everyone launches (forward >= 4.0 m/s, up 2.6 m/s), stays below the walls, AIs glide, landing boost 1.5 s',()=>{
 const course=realCourse(),vehicles=stubVehicles(),actions=new RaceActions({scene:new THREE.Scene(),course,vehicles}),m=actions.megaRamp;
 for(const index of [0,1]){
  const car=vehicles[index];car.motion.speed=2.0;const at=u=>{car.position=m.start.clone().addScaledVector(m.tangent,u).toArray();car.position[1]=actions.sample(m.s+Math.max(0,u)).position.y;};
  const progresses=[0,1,2,3].map(()=>({progressDistance:0,finishedAt:null}));
  let d=m.s+m.length-.04;progresses[index].progressDistance=d;at(m.length-.04);actions.step(1/60,{running:true,playerIndex:0,progresses});
  d=m.s+m.length+.02;progresses[index].progressDistance=d;at(m.length+.02);
  const ev=actions.step(1/60,{running:true,playerIndex:0,progresses,actionHeld:false});
  assert.ok(ev.some(e=>e.type==='bigjump'&&e.mega===true&&e.vehicleIndex===index));
  assert.ok(car.motion.speed>=4.0);assert.ok(Math.abs(actions.getState(index).verticalSpeed-2.6)<1e-9);
  let peak=0,landing=null,t=0;
  for(let i=0;i<300&&!landing;i++){d+=car.motion.speed/60;progresses[index].progressDistance=d;const e=actions.step(1/60,{running:true,playerIndex:0,progresses});t+=1/60;peak=Math.max(peak,actions.getState(index).height);landing=e.find(x=>x.type==='landing'&&x.vehicleIndex===index);}
  assert.ok(landing&&landing.mega===true,'lands');assert.ok(peak<0.56,`peak above floor ${peak}`);
  assert.ok(Math.abs(actions.getState(index).boostRemaining-1.5)<=1/60+1e-9);
  if(index===1){assert.ok(actions.stats.glides>=1,'AI glides');assert.ok(t>0.85,`AI glide airtime ${t}`);}
 }
 actions.dispose();
});
