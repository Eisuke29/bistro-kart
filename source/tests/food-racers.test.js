import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createFoodRacer } from '../src/food-racers.js';

const types=['croissant','macaron','baguette','coffee'];
test('all four food faces remain embedded in their actual food surfaces while animated',()=>{
 for(const type of types){
  const racer=createFoodRacer(type),body=racer.root.getObjectByName('food-body');
  const surfaces=body.children.filter(o=>o.isMesh&&o.material.name===`food-surface-${type}`);
  assert(surfaces.length>0);
  for(const mode of ['idle','race','celebrate']){
   racer.driver.setMode(mode);
   for(let i=0;i<40;i++)racer.update(1/60,{steer:Math.sin(i*.2),speed:7,boost:i>20});
   racer.root.updateMatrixWorld(true);
   for(const side of ['left','right']){
    const eye=body.getObjectByName('eye-'+side);
    const origin=body.localToWorld(new THREE.Vector3(eye.position.x,eye.position.y,-1));
    const direction=new THREE.Vector3(0,0,1).transformDirection(body.matrixWorld);
    const hits=new THREE.Raycaster(origin,direction).intersectObjects(surfaces,false);
    assert(hits.length,`${type}/${mode}/${side}: missing food face`);
    const surface=body.worldToLocal(hits[0].point.clone());
    assert(Math.abs((surface.z-eye.position.z)-.001)<.00015,`${type}/${mode}/${side}: detached eye`);
   }
  }
  racer.dispose();
 }
});

test('gloved hands keep contact with the actual turning rim under steering, lean and world movement',()=>{
 for(const type of types){
  const racer=createFoodRacer(type),rim=racer.root.getObjectByName('steering-rim');
  racer.root.position.set(12,2.4,-7);racer.root.rotation.set(0,.8,-.04);
  for(const steer of [-1,0,1]){
   racer.update(1/30,{steer,speed:8.8,boost:true});racer.root.updateMatrixWorld(true);
   for(const [side,sign]of [['left',-1],['right',1]]){
    const grip=rim.localToWorld(new THREE.Vector3(sign*.043,.0343,0));
    const hand=racer.root.getObjectByName('hand-'+side).getWorldPosition(new THREE.Vector3());
    assert(grip.distanceTo(hand)<.00001,`${type}/${side}: lost grip`);
   }
  }
  racer.dispose();
 }
});

test('animated food geometry stays finite and shares a 350mm tyre contact envelope',()=>{
 for(const type of types){
  const racer=createFoodRacer(type);
  const first=new THREE.Box3().setFromObject(racer.wheels[0]),last=new THREE.Box3().setFromObject(racer.wheels[1]);
  const tyres=first.union(last);assert(Math.abs(tyres.max.x-tyres.min.x-.35)<.0001);
  assert(Math.abs(tyres.min.y)<.0001);
  racer.update(.1,{steer:1,speed:8.8,boost:true});racer.root.updateMatrixWorld(true);
  racer.root.traverse(o=>{if(o.isMesh){assert(o.matrixWorld.elements.every(Number.isFinite));const p=o.geometry.attributes.position.array;assert(p.every(Number.isFinite));}});
  racer.dispose();
 }
});

// ---- D37 character acting -------------------------------------------------
const run=(racer,seconds,opts={})=>{const n=Math.round(seconds*60);for(let i=0;i<n;i++)racer.update(1/60,opts);};
const gripGap=(racer,side)=>{
 const rim=racer.root.getObjectByName('steering-rim');racer.root.updateMatrixWorld(true);
 const grip=rim.localToWorld(new THREE.Vector3((side==='left'?-1:1)*.043,.0343,0));
 return grip.distanceTo(racer.root.getObjectByName('hand-'+side).getWorldPosition(new THREE.Vector3()));
};

test('react priority: tumble > finish > trick > jump > others never get overwritten by a lower one',()=>{
 const r=createFoodRacer('croissant'),d=r.driver;run(r,.1);
 assert.equal(d.react('jump'),true);
 assert.equal(d.react('bump'),false);assert.equal(d.getState().reaction,'jump');
 assert.equal(d.react('trick'),true);assert.equal(d.getState().reaction,'trick');
 assert.equal(d.react('jump'),false);assert.equal(d.getState().reaction,'trick');
 assert.equal(d.react('tumble'),true);
 assert.equal(d.react('trick'),false);assert.equal(d.react('pickup'),false);assert.equal(d.getState().reaction,'tumble');
 run(r,1.1);assert.equal(d.getState().reaction,null);
 // finish outranks trick/jump/others, tumble still outranks finish
 d.setMode('celebrate');
 assert.equal(d.react('trick'),false);assert.equal(d.react('overtake'),false);
 assert.equal(d.react('tumble'),true);run(r,1.1);assert.equal(d.getState().finish,1);
 // landing ends the air pose even though it is lower priority
 const r2=createFoodRacer('macaron');r2.driver.react('trick');assert.equal(r2.driver.react('landing-nice'),true);
 assert.equal(r2.driver.getState().reaction,'landing-nice');
 r.dispose();r2.dispose();
});

test('setExpression(name, seconds) returns to normal after the time; mouth follows the expression',()=>{
 const r=createFoodRacer('baguette'),d=r.driver;
 for(const name of ['normal','happy','surprised','dizzy','determined','sad']){d.setExpression(name);run(r,.1);assert.equal(d.getState().effective,name);
  const visible=[];r.root.traverse(o=>{if(o.name.startsWith('mouth-')&&o.visible)visible.push(o.name);});assert.equal(visible.length,1);}
 d.setExpression('happy',.5);run(r,.3);assert.equal(d.getState().expression,'happy');
 run(r,.3);assert.equal(d.getState().expression,'normal');
 assert.throws(()=>d.setExpression('angry'));
 d.react('tumble');run(r,.2);assert.equal(d.getState().expression,'dizzy');run(r,1);assert.equal(d.getState().expression,'normal');
 r.dispose();
});

test('blinking lasts 0.12 s, recurs every 2.5-4.5 s and is deterministic per character',()=>{
 const a=createFoodRacer('coffee'),b=createFoodRacer('coffee'),c=createFoodRacer('croissant');
 let frames=0,maxRun=0,runLen=0;
 for(let i=0;i<60*40;i++){a.update(1/60);b.update(1/60);c.update(1/60);
  if(a.driver.getState().blinking){runLen++;}else{if(runLen){maxRun=Math.max(maxRun,runLen);frames++;}runLen=0;}}
 const sa=a.driver.getState(),sb=b.driver.getState(),sc=c.driver.getState();
 assert(sa.blinkStarts.length>=8);
 for(const g of sa.blinkGaps)assert(g>=2.5&&g<=4.5,`gap ${g}`);
 for(let i=1;i<sa.blinkStarts.length;i++){const gap=sa.blinkStarts[i]-sa.blinkStarts[i-1];assert(gap>=2.5-.02&&gap<=4.5+.02,`start gap ${gap}`);}
 assert(sa.blinkStarts[0]>=2.5-.02&&sa.blinkStarts[0]<=4.5+.02);
 assert(maxRun>=7&&maxRun<=9,`blink frames ${maxRun}`);
 assert.deepEqual(sa.blinkStarts,sb.blinkStarts);
 assert.notDeepEqual(sa.blinkStarts,sc.blinkStarts);
 // eyes actually close mid-blink
 const d=createFoodRacer('coffee');let min=1;for(let i=0;i<60*6;i++){d.update(1/60);min=Math.min(min,d.root.getObjectByName('eye-left').scale.y);}
 assert(min<.2);
 a.dispose();b.dispose();c.dispose();d.dispose();
});

test('arms leave the rim during a reaction and are exactly back on it within 0.25 s afterwards',()=>{
 for(const kind of ['jump','trick','tumble','pickup','landing-nice','bump']){
  const r=createFoodRacer('croissant'),d=r.driver;run(r,.1);
  assert(gripGap(r,'left')<1e-5);
  d.react(kind);
  let far=0;for(let i=0;i<30;i++){r.update(1/60,{steer:.3,speed:3});far=Math.max(far,gripGap(r,'left'),gripGap(r,'right'));}
  assert(far>.02,`${kind}: arms should visibly move (${far})`);
  const dur={jump:.8,trick:.8,tumble:1,pickup:.7,'landing-nice':.9,bump:.6}[kind];
  run(r,dur-.5+.25+.02,{steer:.3,speed:3});
  assert.equal(d.getState().reaction,null);
  assert(gripGap(r,'left')<1e-5&&gripGap(r,'right')<1e-5,`${kind}: arms not back on the rim`);
  r.dispose();
 }
});

test('finish performance loops per rank and the idle wave starts by itself; leaving the finish mode restores the rim grip',()=>{
 const seen=new Set();
 for(const rank of [1,2,3,4]){
  const r=createFoodRacer('macaron');r.driver.finish(rank);run(r,3.2);
  const s=r.driver.getState();assert.equal(s.finish,rank);seen.add(s.effective);
  assert(Math.max(gripGap(r,'left'),gripGap(r,'right'))>.02||rank===4,`rank ${rank} pose`);
  r.driver.setMode('idle');run(r,.3);assert.equal(r.driver.getState().finish,null);assert(gripGap(r,'left')<1e-5);
  r.dispose();
 }
 assert(seen.has('happy')&&seen.has('sad')&&seen.has('normal'));
 const w=createFoodRacer('baguette');let waved=false;
 for(let i=0;i<60*12;i++){w.update(1/60);if(w.driver.getState().reaction==='wave')waved=true;}
 assert(waved);w.dispose();
 const m=createFoodRacer('coffee');m.driver.select();run(m,.4);
 assert(Math.abs(Math.sin(m.root.rotation.y/2))>0.01);
 run(m,1.6);assert.equal(m.root.rotation.y,0);
 m.dispose();
});
