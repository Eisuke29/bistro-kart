import * as THREE from 'three';
import { courseMetrics } from './race.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ARCADE, clamp } from './arcade-motion.js';

export const ACTION = Object.freeze({gravity:9,hopVelocity:2.25,rampVelocity:2.0,hopCooldown:.65,trickBoost:.9,ringBoost:.25,
  tumbleDuration:.6,tumbleCooldown:1.6,tumbleRecovery:.15,tumbleSpeedFactor:.55,
  rampWidth:.42,rampLength:.70,rampHeight:.07,rampMinSpeed:1.2,bumpWidth:.30,bumpLength:1.20,bumpHeight:.03,bumpVelocity:1.8,
  obstacleWidth:.22,obstacleLength:.22,obstacleHeight:.16,
  rampCount:4,bumpCount:6,obstacleCount:14,moverCount:4,obstacleOffsets:Object.freeze([.35,0,-.35]),
  obstacleSpacing:5,obstacleStraight:.06,moverStraight:.045,rampClearance:4,oppositeClearance:.45,
  moverMargin:.20,moverMinAmplitude:.20,moverPeriod:3.2,moverPhases:Object.freeze([0,.25,.5,.75]),
  tumbleCarRelative:1.4,tumbleCarSpeed:3.0,tumbleWallSpeed:3.4,tumbleObstacleSpeed:3.0,
  obstacleBounceSpeed:.6,obstaclePush:.06,obstaclePushStep:.02,obstacleBounceCooldown:.25,
  bigCount:0,megaLength:.9,megaHeight:.10,megaVelocity:2.6,megaMinForward:4.0,megaBoost:1.5,megaSearch:Object.freeze([655,835]),bigWidth:.60,bigLength:1.6,bigHeight:.16,bigVelocity:2.4,glideGravity:2.5,bigBoost:1.2,bigStraight:.04,
  bigClearanceBehind:6,bigClearanceAhead:6,bigMinSeparation:30,
  foodHeightMin:.16,foodHeightMax:.20,foodMaxWidth:.24,foodEmissive:.08,
  staticFoods:Object.freeze(['tomato','cheese','watermelon','donut-sprinkles','burger','pineapple','cake']),
  moverFoods:Object.freeze(['loaf-round','pizza-box'])});
export const RAMP_COLORS=Object.freeze({body:0x2f7de1,border:0xffffff,arrow:0xffd21f});
export const FOOD_FALLBACK_COLORS=Object.freeze({tomato:0xde3930,cheese:0xffd447,watermelon:0x3fa34d,'donut-sprinkles':0xf2a0c0,burger:0xc98a3c,pineapple:0xf2c43a,cake:0xfff1d0,'loaf-round':0xf28a2e,'pizza-box':0xd8a35e});
const MODEL_ROOT='assets/props/';
const LAYOUT_CACHE=new WeakMap(),LAYOUT_TRIALS=120;
/** Absolute URL of a bundled prop GLB, or null outside a browser (then the plain fallback shapes stay). */
export function propUrl(path){
  if(typeof document==='undefined')return null;
  try{return new URL(MODEL_ROOT+path,new URL(import.meta.env.BASE_URL,document.baseURI)).href;}catch{return null;}
}
function defaultLoadModel(url){
  if(!url||typeof document==='undefined')return Promise.reject(new Error('no browser'));
  return new GLTFLoader().loadAsync(url).then(gltf=>gltf.scene);
}
const v=(p)=>new THREE.Vector3(...p);
const smooth=t=>{const u=clamp(t,0,1);return u*u*(3-2*u);};
const wrap=(value,length)=>((value%length)+length)%length;

/** Space jump + air trick + landing reward. No pose, yaw or race-progress writes. */
export class RaceActions {
  constructor({scene,RAPIER,world,course,vehicles,loadModel=defaultLoadModel}) {
    this.scene=scene;this.RAPIER=RAPIER;this.world=world;this.course=course;this.vehicles=vehicles;
    this.metrics=courseMetrics(course);this.root=new THREE.Group();this.root.name='D37 jump and obstacle course';
    this.geometries=[];this.materials=[];this.events=[];this.clock=0;this.disposed=false;
    this.body=world&&RAPIER?world.createRigidBody(RAPIER.RigidBodyDesc.fixed()):null;
    this.loadModelFn=loadModel;this.modelPromises=new Map();this.loadedModels=new Set();
    this.layoutFeatures();
    this.megaRamp=this.chooseMega();
    this.features=[...this.ramps,...this.bumps,...this.bigRamps,...(this.megaRamp?[this.megaRamp]:[])];this.makeCourse();this.updateMovers(0);scene?.add(this.root);this.reset();
    this.ready=this.loadModels();
  }
  sample(s) {
    const arcs=this.metrics.cumulative,n=this.course.points.length,total=this.metrics.totalLength,d=wrap(s,total);
    let lo=0,hi=n;while(hi-lo>1){const m=(lo+hi)>>1;if(arcs[m]<=d)lo=m;else hi=m;}
    const a=this.course.points[lo],b=this.course.points[(lo+1)%n],t=(d-arcs[lo])/this.metrics.segmentLengths[lo];
    const tangent=v(b).sub(v(a));tangent.y=0;tangent.normalize();
    const p=v(a).lerp(v(b),t),right=new THREE.Vector3(-tangent.z,0,tangent.x);
    const widths=this.course.raceTrack?.laneWidths;
    const width=widths?THREE.MathUtils.lerp(widths[lo],widths[(lo+1)%n],t):this.course.halfWidth*2;
    return {position:p,tangent,right,yaw:Math.atan2(-tangent.x,-tangent.z),index:lo,width};
  }
  distance(a,b){const d=Math.abs(a-b)%this.metrics.totalLength;return Math.min(d,this.metrics.totalLength-d);}
  // D37.5: the helix climb (661-743) and the MEGA JUMP descent (to 835) carry no other features.
  inSpiral(s){const index=this.sample(s).index;return index>=ACTION.megaSearch[0]&&index<=ACTION.megaSearch[1];}
  straightAt(s,limit,wholeWindow=false){
    const a=this.sample(s-3),c=this.sample(s+3);
    if(Math.acos(clamp(a.tangent.dot(c.tangent),-1,1))/6>limit)return false;
    // Opposing bends can have identical end tangents: also check the authored
    // curvature at the actual placement point, rather than accepting its bend.
    const curvatures=this.course.raceTrack?.curvatures;
    if(curvatures&&Math.abs(curvatures[this.sample(s).index])>limit)return false;
    if(wholeWindow&&curvatures)for(let index=a.index;index<=c.index;index++)if(Math.abs(curvatures[index])>limit)return false;
    return true;
  }
  *candidateSites(first,spacing){
    for(let target=first;target<this.metrics.totalLength-15;target+=spacing)
      for(let shift=0;shift<=16;shift+=2)for(const sign of shift?[1,-1]:[1])yield target+shift*sign;
    // Deterministic fallback to actual course gates when a preferred site is curved.
    yield* this.metrics.cumulative.slice(0,-1);
  }
  /** True if a feature spanning [s, s+length] is closer than the clearance to a big ramp (6 m behind, 8.5 m of landing zone ahead). */
  nearBig(s,length){return (this.bigRamps??[]).some(b=>s+length+ACTION.bigClearanceBehind>b.s&&s<b.s+b.length+ACTION.bigClearanceAhead);}
  /** The two longest straight runs (whole run straight, not in the spiral): each {start,end} is the range of valid ramp start distances. */
  bigRuns(){
    const total=this.metrics.totalLength,runs=[];let start=null,last=null;
    for(let s=15;s<=total-15;s+=1){
      const good=!this.inSpiral(s)&&!this.inSpiral(s+ACTION.bigLength)&&this.straightAt(s,ACTION.bigStraight,true)&&this.sample(s).width>=.85;
      if(good){if(start===null)start=s;last=s;}
      else if(start!==null){runs.push({start,end:last});start=null;}
    }
    if(start!==null)runs.push({start,end:last});
    runs.sort((a,b)=>(b.end-b.start)-(a.end-a.start)||a.start-b.start);
    const chosen=[];
    for(const run of runs){if(chosen.length===ACTION.bigCount)break;if(chosen.every(c=>this.distance((c.start+c.end)/2,(run.start+run.end)/2)>=ACTION.bigMinSeparation))chosen.push(run);}
    return chosen;
  }
  /** D37.5 MEGA JUMP: full-width launch ramp ending exactly at the helix crest (highest point between indices 655-835). */
  chooseMega(){
    const pts=this.course.points,[lo,hi]=ACTION.megaSearch;if(pts.length<=hi)return null;
    let crest=lo;for(let i=lo;i<=hi;i++)if(pts[i][1]>pts[crest][1])crest=i;
    const sc=this.metrics.cumulative[crest],l=ACTION.megaLength,s=sc-l,b=this.sample(s),width=Math.min(b.width,this.sample(sc).width)-.02;
    return {id:'mega',kind:'mega',s,offset:0,width,length:l,height:ACTION.megaHeight,crestIndex:crest,
      start:b.position.clone(),tangent:b.tangent,right:b.right,yaw:b.yaw,grade:(this.sample(s+l).position.y-b.position.y)/l};
  }
  /** Big ramps at the given start distances (default: centre of each run), centred in the lane. */
  chooseBigRamps(runs,positions){
    return runs.map((run,i)=>{
      const s=positions?.[i]??Math.round((run.start+run.end)/2),b=this.sample(s),l=ACTION.bigLength;
      return {id:'big-'+i,kind:'bigramp',s,offset:0,width:ACTION.bigWidth,length:l,height:ACTION.bigHeight,runLength:run.end-run.start,
        start:b.position.clone(),tangent:b.tangent,right:b.right,yaw:b.yaw,grade:(this.sample(s+l).position.y-b.position.y)/l};
    });
  }
  /**
   * Ramps, bumps, boxes and big ramps share the few straights of a short course. Start with both big ramps in the middle of
   * their runs and slide them (nearest-to-centre first, 1 m steps, never within 3 m of the end of the run) until the whole 7/6/14/4 set fits. Deterministic and cached.
   */
  layoutFeatures(){
    const runs=this.bigRuns(),centre=runs.map(run=>Math.round((run.start+run.end)/2));
    const build=positions=>{
      this.bigRamps=this.chooseBigRamps(runs,positions);this.ramps=this.chooseRamps();this.bumps=this.chooseBumps();this.movers=this.chooseMovers();this.obstacles=this.chooseObstacles();
      return (this.ramps.length===ACTION.rampCount)+(this.bumps.length===ACTION.bumpCount)+this.obstacles.length+this.movers.length;
    };
    const full=ACTION.obstacleCount+ACTION.moverCount+2;
    const cached=LAYOUT_CACHE.get(this.course.points);
    if(cached){build(cached);return;}
    let best=null,bestScore=-1;
    const steps=run=>{const out=[];for(let s=run.start;s<=run.end-3;s+=1)out.push(s);return out;};
    const options=runs.map(steps),pairs=[];
    const walk=(i,acc)=>{if(i===runs.length){pairs.push(acc);return;}for(const s of options[i])walk(i+1,[...acc,s]);};
    walk(0,[]);
    const cost=pair=>pair.reduce((sum,s,i)=>sum+Math.abs(s-centre[i]),0);
    pairs.sort((a,b)=>cost(a)-cost(b)||a[0]-b[0]||(a[1]??0)-(b[1]??0));
    for(const pair of [centre,...pairs].slice(0,LAYOUT_TRIALS)){
      const score=build(pair);
      if(score>bestScore){bestScore=score;best=pair;}
      if(score>=full)break;
    }
    if(bestScore<full)build(best);
    LAYOUT_CACHE.set(this.course.points,best);
  }
  chooseRamps() {
    const total=this.metrics.totalLength,ramps=[];
    for(const s of this.candidateSites(22,Math.max(30,total/ACTION.rampCount))) {
        if(ramps.length===ACTION.rampCount)break;
        if(s<15||s>total-12||ramps.some(r=>this.distance(r.s,s)<34)||this.inSpiral(s)||this.inSpiral(s+ACTION.rampLength+1.9)||this.nearBig(s,ACTION.rampLength))continue;
        const a=this.sample(s-3),b=this.sample(s),c=this.sample(s+3),curve=Math.acos(clamp(a.tangent.dot(c.tangent),-1,1))/6;
        const localWidth=Math.min(a.width,b.width,c.width);
        if(curve>.075||!this.straightAt(s,.075)||localWidth<.85||Math.abs(c.position.y-a.position.y)/6>.020)continue;
        // D37.5: every jump ramp spans the whole lane (lane width - 20 mm), so the whole pack jumps.
        const offset=0,start=b.position.clone();
        const chosen={id:ramps.length,kind:'ramp',s,offset,width:localWidth-.02,length:ACTION.rampLength,height:ACTION.rampHeight,start,tangent:b.tangent,right:b.right,yaw:b.yaw,grade:(this.sample(s+ACTION.rampLength).position.y-b.position.y)/ACTION.rampLength};
        chosen.ring=chosen.start.clone().addScaledVector(chosen.tangent,chosen.length+1.9);chosen.ring.y=this.sample(chosen.s+chosen.length+1.9).position.y+.27;ramps.push(chosen);
    }
    return ramps;
  }
  chooseBumps(){
    const bumps=[],total=this.metrics.totalLength;
    for(const s of this.candidateSites(45,Math.max(40,total/ACTION.bumpCount))){
        if(bumps.length===ACTION.bumpCount)break;
        if(s<15||s>total-15||[...this.ramps,...bumps].some(r=>this.distance(r.s,s)<13)||this.inSpiral(s)||this.inSpiral(s+ACTION.bumpLength)||this.nearBig(s,ACTION.bumpLength))continue;
        const a=this.sample(s-3),b=this.sample(s),c=this.sample(s+3);
        if(!this.straightAt(s,.045)||Math.min(a.width,b.width,c.width)<ACTION.bumpWidth||Math.abs(c.position.y-a.position.y)/6>.015)continue;
        const offset=(bumps.length%2?1:-1)*Math.min(.36,b.width/2-ACTION.bumpWidth/2-.14);
        bumps.push({id:'bump-'+bumps.length,kind:'bump',s,offset,width:ACTION.bumpWidth,length:ACTION.bumpLength,height:ACTION.bumpHeight,start:b.position.clone().addScaledVector(b.right,offset),tangent:b.tangent,right:b.right,yaw:b.yaw,grade:(this.sample(s+ACTION.bumpLength).position.y-b.position.y)/ACTION.bumpLength});
    }
    return bumps;
  }
  /** Spacing rules shared by static and moving boxes (course arc length s). */
  boxSites(){const total=this.metrics.totalLength,sites=[];for(let s=0;s<total;s+=.5)sites.push(s);return sites;}
  boxSiteOk(s,placed){
    const total=this.metrics.totalLength,half=ACTION.obstacleLength/2;
    if(s<15||s>total-15||this.inSpiral(s-half)||this.inSpiral(s+half))return false;
    if(placed.some(o=>this.distance(o.s,s)<ACTION.obstacleSpacing))return false;
    if(this.ramps.some(r=>s>r.s-ACTION.rampClearance-half&&s<r.s+r.length+ACTION.rampClearance+half))return false;
    if(this.nearBig(s-half,ACTION.obstacleLength))return false;
    if(this.bumps.some(b=>this.distance(b.s+b.length/2,s)<(b.length+ACTION.obstacleLength)/2))return false;
    return true;
  }
  chooseObstacles(){
    const obstacles=[],total=this.metrics.totalLength,n=ACTION.obstacleCount,cycle=ACTION.obstacleOffsets;
    const sites=this.boxSites();
    for(let i=0;i<n;i++){
      const target=(i+.5)*total/n;
      const ordered=[...sites].sort((x,y)=>this.distance(x,target)-this.distance(y,target)||x-y);
      // Preferred offset factor first (cycle order); the next factors only if no site on the whole course fits.
      let found=null;
      for(let k=0;k<cycle.length&&!found;k++){
        const factor=cycle[(i+k)%cycle.length];
        for(const s of ordered){
          if(!this.boxSiteOk(s,[...obstacles,...this.movers])||!this.straightAt(s,ACTION.obstacleStraight,true))continue;
          const b=this.sample(s),halfWidth=Math.min(this.sample(s-.3).width,b.width,this.sample(s+.3).width)/2,offset=factor*halfWidth;
          // Free gap between the box edge and the wall on the roomier side (both sides when centred).
          const gap=factor===0?halfWidth-ACTION.obstacleWidth/2:halfWidth+Math.abs(offset)-ACTION.obstacleWidth/2;
          if(gap<ACTION.oppositeClearance||Math.abs(offset)+ACTION.obstacleWidth/2>halfWidth)continue;
          found={id:'obstacle-'+i,kind:'obstacle',food:ACTION.staticFoods[i%ACTION.staticFoods.length],s,offset,factor,
            width:ACTION.obstacleWidth,length:ACTION.obstacleLength,height:ACTION.obstacleHeight,oppositeClearance:gap,
            start:b.position.clone().addScaledVector(b.right,offset),tangent:b.tangent,right:b.right,yaw:b.yaw};
          break;
        }
      }
      if(found)obstacles.push(found);
    }
    return obstacles;
  }
  /** Moving bread boxes: lateral sine swing, amplitude = local half width - 0.20 m. */
  chooseMovers(){
    const movers=[],total=this.metrics.totalLength,n=ACTION.moverCount,placed=[];
    for(let i=0;i<n;i++){
      const target=(i+.25)*total/n,sites=this.boxSites().sort((a,b)=>this.distance(a,target)-this.distance(b,target)||a-b);
      for(const s of sites){
        if(!this.boxSiteOk(s,placed)||!this.straightAt(s,ACTION.moverStraight,true))continue;
        const b=this.sample(s),halfWidth=Math.min(this.sample(s-.3).width,b.width,this.sample(s+.3).width)/2;
        const amplitude=halfWidth-ACTION.moverMargin;
        if(amplitude<ACTION.moverMinAmplitude)continue;
        const mover={id:'mover-'+i,kind:'obstacle',moving:true,food:ACTION.moverFoods[i%ACTION.moverFoods.length],s,offset:0,amplitude,phase:ACTION.moverPhases[i%4],period:ACTION.moverPeriod,
          width:ACTION.obstacleWidth,length:ACTION.obstacleLength,height:ACTION.obstacleHeight,
          base:b.position.clone(),start:b.position.clone(),tangent:b.tangent,right:b.right,yaw:b.yaw};
        movers.push(mover);placed.push(mover);break;
      }
    }
    return movers;
  }
  moverOffset(mover,t){return mover.amplitude*Math.sin(Math.PI*2*(t/mover.period+mover.phase));}
  material(options){const m=new THREE.MeshStandardMaterial(options);this.materials.push(m);return m;}
  mesh(geometry,material,name){this.geometries.push(geometry);const m=new THREE.Mesh(geometry,material);m.name=name;m.receiveShadow=true;this.root.add(m);return m;}
  makeCourse(){
    const blue=this.material({color:RAMP_COLORS.body,roughness:.55,metalness:.05});
    const glow=this.material({color:0xffd162,emissive:0xc87914,emissiveIntensity:.55,roughness:.32});
    const warning=this.material({color:0xf6c849,roughness:.8});
    const black=this.material({color:0x26343c,roughness:.8});
    this.decor={white:this.material({color:RAMP_COLORS.border,roughness:.6,polygonOffset:true,polygonOffsetFactor:-2}),
      yellow:this.material({color:RAMP_COLORS.arrow,roughness:.5,polygonOffset:true,polygonOffsetFactor:-3}),
      pole:this.material({color:0xeeeeee,roughness:.6}),dark:this.material({color:0x222222,roughness:.7})};
    this.flagSlots=[];
    for(const r of [...this.ramps,...this.bigRamps,...(this.megaRamp?[this.megaRamp]:[])]) {
      const w=r.width/2,l=r.length,h=r.height,g=r.grade*l;
      const positions=[-w,0,0,w,0,0,-w,g+h,-l,w,g+h,-l,-w,g,-l,w,g,-l];
      const indices=[0,1,2,1,3,2,2,3,4,3,5,4,0,2,4,1,5,3,0,4,1,1,4,5];
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geometry.setIndex(indices);geometry.computeVertexNormals();
      geometry.applyMatrix4(new THREE.Matrix4().compose(r.start,new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),r.yaw),new THREE.Vector3(1,1,1)));
      this.mesh(geometry,blue,(r.kind==='mega'?'MEGA JUMP ramp ':r.kind==='bigramp'?'Big jump ramp ':'Blue jump ramp ')+r.id);
      if(this.body){this.world.createCollider(this.RAPIER.ColliderDesc.trimesh(new Float32Array(geometry.attributes.position.array),new Uint32Array(geometry.index.array)).setFriction(.25),this.body);}
      this.decorateRamp(r);
      if(r.kind==='ramp'){const ring=this.mesh(new THREE.TorusGeometry(.28,.012,8,40),glow,'Air ring '+r.id);ring.position.copy(r.ring);ring.rotation.y=r.yaw;r.ringMesh=ring;}
    }
    for(const r of this.bumps){
      const w=r.width/2,l=r.length,h=r.height,g=r.grade*l;
      const p=[-w,0,0,w,0,0,-w,g/2+h,-l/2,w,g/2+h,-l/2,-w,g,-l,w,g,-l];
      const ix=[0,1,2,1,3,2,2,3,4,3,5,4,0,2,4,1,5,3,0,4,1,1,4,5];
      const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(p,3));geo.setIndex(ix);geo.computeVertexNormals();
      geo.applyMatrix4(new THREE.Matrix4().compose(r.start,new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),r.yaw),new THREE.Vector3(1,1,1)));
      this.mesh(geo,warning,'Physical jumpable speed bump '+r.id);
      if(this.body)this.world.createCollider(this.RAPIER.ColliderDesc.trimesh(new Float32Array(geo.attributes.position.array),new Uint32Array(geo.index.array)).setFriction(.25),this.body);
      for(let j=0;j<4;j++){
        const u=.16+j*.25,pt=r.start.clone().addScaledVector(r.tangent,u);pt.y+=r.grade*u+h*(1-Math.abs(u-l/2)/(l/2))+.002;
        const stripe=this.mesh(new THREE.BoxGeometry(r.width*.82,.003,.065),black,'Bump warning stripe');stripe.position.copy(pt);stripe.rotation.set(Math.atan(r.grade+(u<l/2?2*h/l:-2*h/l)),r.yaw,0,'YXZ');
      }
    }
    for(const obstacle of this.obstacles){
      const {width:w,length:l,height:h}=obstacle;
      let geometry;
      if(obstacle.food==='cheese'){
        geometry=new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.Float32BufferAttribute([
          -w/2,-h/2,l/2,w/2,-h/2,l/2,-w/2,h/2,-l/2,w/2,h/2,-l/2,-w/2,-h/2,-l/2,w/2,-h/2,-l/2],3));
        geometry.setIndex([0,1,2,1,3,2,2,3,4,3,5,4,0,2,4,1,5,3,0,4,1,1,4,5]);geometry.computeVertexNormals();
      }else geometry=obstacle.food==='tomato'?new THREE.CylinderGeometry(w/2,w/2,h,16):new THREE.BoxGeometry(w,h,l);
      // Plain fallback shape: stays visible until the real Kenney model has loaded (or forever if it fails).
      const mesh=this.mesh(geometry,this.material({color:FOOD_FALLBACK_COLORS[obstacle.food]??0xffd447,roughness:.7}),'Food obstacle '+obstacle.id+' '+obstacle.food);
      mesh.position.copy(obstacle.start);mesh.position.y+=h/2;mesh.rotation.y=obstacle.yaw;mesh.castShadow=true;obstacle.mesh=mesh;
      if(this.body){
        const desc=obstacle.food==='tomato'?this.RAPIER.ColliderDesc.cylinder(h/2,w/2):this.RAPIER.ColliderDesc.cuboid(w/2,h/2,l/2);
        obstacle.collider=this.world.createCollider(desc.setTranslation(mesh.position.x,mesh.position.y,mesh.position.z)
          .setRotation({x:0,y:Math.sin(obstacle.yaw/2),z:0,w:Math.cos(obstacle.yaw/2)}).setFriction(.25),this.body);
        obstacle.collider.userData={kind:'obstacle',id:obstacle.id};
      }
    }
    this.makeMovers();
    this.world?.propagateModifiedBodyPositionsToColliders();
  }
  /** Blue platform decoration: white border, three yellow chevrons, flags; big ramps also get the BIG JUMP arch. Visual only. */
  decorateRamp(r){
    const big=r.kind==='bigramp'||r.kind==='mega',w=r.width,l=r.length,tilt=Math.atan(r.grade+r.height/l),L=l/Math.cos(tilt),t=.016;
    const group=new THREE.Group();group.name='Ramp markings '+r.id;group.position.copy(r.start);group.rotation.set(tilt,r.yaw,0,'YXZ');this.root.add(group);
    const add=(geometry,material,x,y,z,name)=>{this.geometries.push(geometry);const m=new THREE.Mesh(geometry,material);m.position.set(x,y,z);m.name=name;group.add(m);return m;};
    add(new THREE.BoxGeometry(t,.004,L),this.decor.white,-(w/2-t/2),.002,-L/2,'Ramp white border');
    add(new THREE.BoxGeometry(t,.004,L),this.decor.white,w/2-t/2,.002,-L/2,'Ramp white border');
    add(new THREE.BoxGeometry(w,.004,t),this.decor.white,0,.002,-t/2,'Ramp white border');
    add(new THREE.BoxGeometry(w,.004,t),this.decor.white,0,.002,-L+t/2,'Ramp white border');
    const cw=w*(big?.66:.62),d=big?.17:.12,th=big?.07:.045,shape=new THREE.Shape();
    shape.moveTo(-cw/2,-d/2);shape.lineTo(0,d/2);shape.lineTo(cw/2,-d/2);shape.lineTo(cw/2,-d/2-th);shape.lineTo(0,d/2-th);shape.lineTo(-cw/2,-d/2-th);shape.closePath();
    const chevron=new THREE.ShapeGeometry(shape);chevron.rotateX(-Math.PI/2);this.geometries.push(chevron);
    for(const f of big?[.26,.5,.74]:[.28,.5,.72]){const m=new THREE.Mesh(chevron,this.decor.yellow);m.position.set(0,.004,-L*f);m.name='Ramp yellow chevron';group.add(m);}
    this.makeGate(r);
  }
  /**
   * D37.5 jump gate (upstream design, metres): yellow posts r=12 mm at +-(w/2+0.03), 0.10 before the ramp start, height 0.75 (MEGA 0.95);
   * crossbar 25x25 mm at the top; blue sign (white text) hung 0.09 below the bar, width min(0.8w, 0.9), height 0.13 (MEGA 0.20);
   * a black/white checker strip of 30 mm squares across the lane on the road just before the ramp. Visual only, no colliders.
   */
  makeGate(r){
    const mega=r.kind==='mega',H=mega?.95:.75,half=r.width/2+.03,gate=new THREE.Group();gate.name=(mega?'MEGA JUMP gate ':'JUMP gate ')+r.id;
    const yellow=this.decor.gateYellow??(this.decor.gateYellow=this.material({color:RAMP_COLORS.arrow,roughness:.45,metalness:.05}));
    for(const side of [-1,1]){const g=new THREE.CylinderGeometry(.012,.012,H,8);this.geometries.push(g);const post=new THREE.Mesh(g,yellow);post.position.set(side*half,H/2,0);post.name='Jump gate post';gate.add(post);}
    const barG=new THREE.BoxGeometry(half*2+.03,.025,.025);this.geometries.push(barG);const bar=new THREE.Mesh(barG,yellow);bar.position.y=H;bar.name='Jump gate crossbar';gate.add(bar);
    const label=mega?'MEGA JUMP':'JUMP ▲',signW=Math.min(r.width*.8,.9),signH=mega?.20:.13;
    let map=null;
    if(typeof document!=='undefined'){try{const canvas=document.createElement('canvas');canvas.width=512;canvas.height=Math.round(512*signH/signW);const c=canvas.getContext('2d');
      c.fillStyle='#2f7de1';c.fillRect(0,0,canvas.width,canvas.height);c.strokeStyle='#ffffff';c.lineWidth=8;c.strokeRect(4,4,canvas.width-8,canvas.height-8);
      c.fillStyle='#ffffff';c.font='900 '+Math.round(canvas.height*.62)+'px sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText(label,canvas.width/2,canvas.height*.54);
      map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;this.textures=[...(this.textures??[]),map];}catch{map=null;}}
    const signM=this.material(map?{map,roughness:.6,side:THREE.DoubleSide}:{color:RAMP_COLORS.body,roughness:.6,side:THREE.DoubleSide});
    const signG=new THREE.PlaneGeometry(signW,signH);this.geometries.push(signG);const sign=new THREE.Mesh(signG,signM);sign.name=mega?'MEGA JUMP sign':'JUMP sign';sign.position.y=H-.09;gate.add(sign);
    const sq=.03,n=Math.max(1,Math.floor(r.width/sq)),sqG=new THREE.PlaneGeometry(sq,sq);sqG.rotateX(-Math.PI/2);this.geometries.push(sqG);
    for(let i=0;i<n;i++)for(let j=0;j<2;j++){const m=new THREE.Mesh(sqG,(i+j)%2?this.decor.white:this.decor.dark);m.position.set(-r.width/2+sq*(i+.5),.003,.10-sq*(j+.5));m.name='Jump checker strip';gate.add(m);}
    gate.position.copy(r.start).addScaledVector(r.tangent,-.10);gate.position.y+=-r.grade*.10;gate.rotation.y=r.yaw;this.root.add(gate);r.gate=gate;
  }
  /** Big yellow arch with a CanvasTexture BIG JUMP sign, 0.25 m after the ramp start (cars pass under it on the ground). */
  makeArch(r){
    const arch=new THREE.Group();arch.name='BIG JUMP arch '+r.id;
    const yellow=this.material({color:RAMP_COLORS.arrow,roughness:.45,metalness:.05});
    const radius=r.width/2+.07,tube=.028;
    const torus=new THREE.TorusGeometry(radius,tube,8,32,Math.PI);this.geometries.push(torus);
    const bow=new THREE.Mesh(torus,yellow);bow.position.y=.30;arch.add(bow);
    for(const side of [-1,1]){const post=new THREE.Mesh(new THREE.CylinderGeometry(tube,tube,.30,8),yellow);post.position.set(side*radius,.15,0);this.geometries.push(post.geometry);arch.add(post);}
    let map=null;
    if(typeof document!=='undefined'){
      try{
        const canvas=document.createElement('canvas');canvas.width=512;canvas.height=160;const c=canvas.getContext('2d');
        c.fillStyle='#2f7de1';c.fillRect(0,0,512,160);c.strokeStyle='#ffffff';c.lineWidth=10;c.strokeRect(5,5,502,150);
        c.fillStyle='#ffd21f';c.font='bold 92px sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText('BIG JUMP',256,86);
        map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;this.textures=[...(this.textures??[]),map];
      }catch{map=null;}
    }
    const signMaterial=this.material(map?{map,roughness:.6,side:THREE.DoubleSide}:{color:RAMP_COLORS.body,roughness:.6,side:THREE.DoubleSide});
    const sign=new THREE.Mesh(new THREE.PlaneGeometry(.50,.156),signMaterial);sign.name='BIG JUMP sign';sign.position.y=.30+radius*.55;this.geometries.push(sign.geometry);arch.add(sign);
    arch.position.copy(r.start).addScaledVector(r.tangent,.25);arch.position.y+=r.grade*.25;arch.rotation.y=r.yaw;this.root.add(arch);r.arch=arch;
  }
  /** Prop GLB by file name, loaded once; resolves null when it cannot be read. */
  loadProp(path){
    if(!this.modelPromises.has(path)){
      this.modelPromises.set(path,(async()=>{
        try{
          const scene=await this.loadModelFn(propUrl(path)??MODEL_ROOT+path);
          if(!scene||this.disposed)return null;
          scene.traverse(o=>{if(!o.isMesh)return;o.castShadow=true;o.receiveShadow=true;this.geometries.push(o.geometry);
            const list=Array.isArray(o.material)?o.material:[o.material];
            list.forEach(m=>{if(!m||this.loadedModels.has(m))return;this.loadedModels.add(m);this.materials.push(m);
              if(path.startsWith('food/')){
                if(m.map){m.emissive=new THREE.Color(0xffffff);m.emissiveMap=m.map;}else if(m.color){m.color.offsetHSL(0,.08,0);m.emissive=m.color.clone();}
                m.emissiveIntensity=ACTION.foodEmissive;
              }});});
          return scene;
        }catch{return null;}
      })());
    }
    return this.modelPromises.get(path);
  }
  /** Fit a loaded model: uniform scale to the target height (width capped), base on y=0, centred on x/z. */
  fitModel(source,targetHeight,maxWidth){
    const model=source.clone(true),box=new THREE.Box3().setFromObject(model),size=box.getSize(new THREE.Vector3());
    let scale=targetHeight/Math.max(size.y,1e-6);
    const wide=Math.max(size.x,size.z)*scale;if(wide>maxWidth)scale*=maxWidth/wide;
    model.scale.multiplyScalar(scale);
    const fitted=new THREE.Box3().setFromObject(model),centre=fitted.getCenter(new THREE.Vector3());
    model.position.set(-centre.x,-fitted.min.y,-centre.z);
    const wrapper=new THREE.Group();wrapper.add(model);wrapper.userData.height=fitted.getSize(new THREE.Vector3()).y;
    return wrapper;
  }
  async loadModels(){
    const jobs=[];
    if(this.flagSlots.length)jobs.push(this.loadProp('ramp/flagCheckersSmall.glb').then(src=>{
      if(!src||this.disposed)return;
      for(const slot of this.flagSlots){
        const flag=this.fitModel(src,.24,.3);flag.name='Kenney flagCheckersSmall';slot.anchor.add(flag);slot.fallback.visible=false;slot.model=flag;
      }
    }));
    this.obstacles.forEach((o,i)=>jobs.push(this.loadProp('food/'+o.food+'.glb').then(src=>{
      if(!src||this.disposed||!o.mesh)return;
      const height=ACTION.foodHeightMin+(ACTION.foodHeightMax-ACTION.foodHeightMin)*[.5,1,0,.75,.25][i%5];
      const model=this.fitModel(src,height,ACTION.foodMaxWidth);model.name='Food model '+o.id+' '+o.food;
      model.position.copy(o.start);model.rotation.y=o.yaw;this.root.add(model);o.model=model;o.visualHeight=model.userData.height;o.mesh.visible=false;
    })));
    this.movers.forEach(m=>jobs.push(this.loadProp('food/'+m.food+'.glb').then(src=>{
      if(!src||this.disposed||!m.mesh)return;
      const holder=new THREE.Group();holder.name='Food model '+m.id+' '+m.food;holder.position.y=-m.height/2;
      if(m.food==='pizza-box'){
        // One pizza box is only ~3 cm thick at this width: stack them up to the 0.16 m collider height.
        const each=this.fitModel(src,.04,.34).userData.height,count=Math.max(1,Math.round(m.height/each));
        for(let k=0;k<count;k++){const box=this.fitModel(src,.04,.34);box.position.y=k*m.height/count;box.rotation.y=(k%2?.18:-.12);holder.add(box);}
        holder.userData.height=m.height;
      }else{const model=this.fitModel(src,.18,ACTION.foodMaxWidth);holder.add(model);holder.userData.height=model.userData.height;}
      m.mesh.add(holder);m.model=holder;m.visualHeight=holder.userData.height;m.fallback?.forEach(f=>{f.visible=false;});
    })));
    await Promise.all(jobs);
    return {flags:this.flagSlots.filter(s=>s.model).length,foods:this.obstacles.filter(o=>o.model).length,movers:this.movers.filter(m=>m.model).length};
  }
  makeMovers(){
    const arrowMaterial=this.material({color:0xfff3d6,roughness:.6});
    for(const mover of this.movers){
      const {width:w,length:l,height:h}=mover,group=new THREE.Group(),bread=this.material({color:FOOD_FALLBACK_COLORS[mover.food]??0xf28a2e,roughness:.7,metalness:.05});group.name='Moving bread box '+mover.id;
      const box=new THREE.Mesh(new THREE.BoxGeometry(w,h,l),bread);box.castShadow=true;box.receiveShadow=true;this.geometries.push(box.geometry);group.add(box);
      // Double-headed arrow on the lid and on both side faces: the box swings across the lane.
      const shape=new THREE.Shape();
      const a=w*.40,t=h*.12,hd=w*.16;
      shape.moveTo(-a,0);shape.lineTo(-a+hd,hd*.9);shape.lineTo(-a+hd,t);shape.lineTo(a-hd,t);shape.lineTo(a-hd,hd*.9);shape.lineTo(a,0);
      shape.lineTo(a-hd,-hd*.9);shape.lineTo(a-hd,-t);shape.lineTo(-a+hd,-t);shape.lineTo(-a+hd,-hd*.9);shape.lineTo(-a,0);
      const arrowGeometry=new THREE.ShapeGeometry(shape);this.geometries.push(arrowGeometry);
      const top=new THREE.Mesh(arrowGeometry,arrowMaterial);top.rotation.x=-Math.PI/2;top.position.y=h/2+.001;top.name='Mover arrow';group.add(top);
      for(const sign of [-1,1]){const face=new THREE.Mesh(arrowGeometry,arrowMaterial);face.rotation.y=sign>0?Math.PI/2:-Math.PI/2;face.position.x=sign*(w/2+.001);face.scale.setScalar(.8);face.name='Mover arrow';group.add(face);}
      group.rotation.y=mover.yaw;this.root.add(group);mover.mesh=group;mover.fallback=group.children.slice();
      if(this.body){
        mover.rigid=this.world.createRigidBody(this.RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(mover.start.x,mover.start.y+h/2,mover.start.z).setRotation({x:0,y:Math.sin(mover.yaw/2),z:0,w:Math.cos(mover.yaw/2)}));
        mover.collider=this.world.createCollider(this.RAPIER.ColliderDesc.cuboid(w/2,h/2,l/2).setFriction(.25),mover.rigid);
        mover.collider.userData={kind:'obstacle',id:mover.id,moving:true};
      }
    }
  }
  /** Place every moving box for clock t; the kinematic body is driven with setNextKinematicTranslation. */
  updateMovers(t,teleport=false){
    for(const mover of this.movers??[]){
      mover.offset=this.moverOffset(mover,t);
      mover.start.copy(mover.base).addScaledVector(mover.right,mover.offset);
      mover.mesh?.position.set(mover.start.x,mover.start.y+mover.height/2,mover.start.z);
      if(mover.rigid){
        const target={x:mover.start.x,y:mover.start.y+mover.height/2,z:mover.start.z};
        if(teleport)mover.rigid.setTranslation(target,true);
        mover.rigid.setNextKinematicTranslation(target);
      }
    }
  }
  newState(vehicle){return {height:0,verticalSpeed:0,airborne:false,roll:0,pitch:0,bounce:0,boostRemaining:0,
    tumbleRemaining:0,tumbleRecoveryRemaining:0,tumbleCause:null,finished:false,combo:0,comboRemaining:0,hopCooldown:0,hopRequested:false,
    contactCooldown:0,airTime:0,flightDuration:0,hasTrick:false,trickStart:0,ringTaken:false,rampId:null,lastRampId:null,
    lastRampU:-Infinity,poseVersion:vehicle.poseVersion,trickEligible:false,tumbleSign:1,lastWallImpactTime:null,
    bigJump:false,mega:false,absY:0,glided:false,bounceCooldown:0,pushRemaining:0,pushX:0,pushZ:0};}
  reset(){this.updateMovers(0,true);this.states=this.vehicles.map(vehicle=>this.newState(vehicle));this.events=[];this.clock=0;
    this.stats={jumps:0,tricks:0,landings:0,rings:0,tumbles:0,bumps:0,hops:0,bigJumps:0,glides:0,obstacleBounces:0,tumblesByCause:{car:0,wall:0,obstacle:0}};}
  getState(index){return this.states[index]??null;}
  requestHop(index){
    const state=this.states[index];
    if(!state||state.finished||state.airborne||state.hopCooldown>0||state.tumbleRemaining>0)return false;
    state.hopRequested=true;return true;
  }
  launch(state,vehicle,velocity,height=0,rampId=null){
    state.height=height;state.verticalSpeed=velocity;state.airborne=true;state.airTime=0;state.hasTrick=false;state.ringTaken=false;state.roll=0;state.rampId=rampId;state.bumpFlight=false;state.bigJump=false;state.mega=false;state.glided=false;
    state.flightDuration=(velocity+Math.sqrt(velocity*velocity+2*ACTION.gravity*height))/ACTION.gravity;
    state.hopCooldown=ACTION.hopCooldown;state.trickEligible=false;this.stats.jumps++;
    this.events.push({type:'jump',vehicleIndex:vehicle.index,rampId});
  }
  trick(state,vehicle){
    if(!state.airborne||state.hasTrick||state.airTime<.07||state.airTime>state.flightDuration*.85)return false;
    state.hasTrick=true;state.trickStart=state.airTime;state.trickEligible=false;this.stats.tricks++;
    this.events.push({type:'trick',vehicleIndex:vehicle.index});return true;
  }
  finishLanding(state,vehicle){
    let reward=state.hasTrick?ACTION.trickBoost+(state.ringTaken?ACTION.ringBoost:0):state.ringTaken?ACTION.ringBoost:0;
    if(state.bigJump)reward=Math.max(reward,state.mega?ACTION.megaBoost:ACTION.bigBoost);
    state.height=0;state.verticalSpeed=0;state.airborne=false;state.roll=0;state.pitch=0;state.trickEligible=false;state.hopCooldown=ACTION.hopCooldown;state.bumpFlight=false;
    if(reward){state.combo=Math.min(5,state.combo+1);state.comboRemaining=8;state.boostRemaining=Math.max(state.boostRemaining,reward);}
    this.stats.landings++;this.events.push({type:'landing',vehicleIndex:vehicle.index,quality:state.hasTrick?'nice':state.ringTaken?'ring':'plain',boostSeconds:reward,combo:state.combo,big:state.bigJump,mega:state.mega});state.mega=false;
  }
  step(dt,{running,playerIndex,actionPressed=false,actionHeld=false,progresses=[],worldSeconds}={}){
    if(this.disposed||!running)return[];
    const delta=clamp(Number.isFinite(dt)?dt:0,0,.1);if(!delta)return[];
    this.clock=Number.isFinite(worldSeconds)?worldSeconds:this.clock+delta;this.updateMovers(this.clock);
    const queued=this.events;this.events=[];
    this.vehicles.forEach((vehicle,index)=>{
      let state=this.states[index];
      if(state.poseVersion!==vehicle.poseVersion){state=this.newState(vehicle);this.states[index]=state;}
      state.finished=progresses[index]?.finishedAt!=null;
      for(const key of ['boostRemaining','comboRemaining','hopCooldown','contactCooldown','tumbleRecoveryRemaining','bounceCooldown']){
        state[key]=Math.max(0,state[key]-delta);if(state[key]<1e-9)state[key]=0;
      }
      if(!state.comboRemaining)state.combo=0;
      if(state.tumbleRemaining>0){
        state.tumbleRemaining=Math.max(0,state.tumbleRemaining-delta);
        if(state.tumbleRemaining<1e-9){state.tumbleRemaining=0;state.tumbleRecoveryRemaining=ACTION.tumbleRecovery;state.roll=0;state.bounce=0;}
        else this.tumblePose(state);
      }else state.bounce=0;
      const pressed=index===playerIndex&&actionPressed;
      const hopRequested=state.hopRequested;state.hopRequested=false;
      const pos=vehicle.getPosition();
      const held=index===playerIndex&&actionHeld===true;
      const touching=this.overlappingObstacle(vehicle);
      if(touching){
        if(vehicle.getForwardSpeed()>=ACTION.tumbleObstacleSpeed)this.beginTumble(vehicle,'obstacle');
        else this.bounceFromObstacle(vehicle,touching);
      }
      this.applyPush(vehicle,state);
      if(state.airborne){
        state.airTime+=delta;state.trickEligible=!state.hasTrick&&state.airTime>=.07&&state.airTime<=state.flightDuration*.85;
        const aiIndex=index<playerIndex?index:index-1;
        const aiTrick=index!==playerIndex&&state.airTime>=.17&&(aiIndex!==2||(progresses[index]?.completedLaps??0)%2===0);
        if(!state.finished&&state.tumbleRemaining<=0&&(pressed||aiTrick))this.trick(state,vehicle);
        // Big jump: holding Space in the air halves gravity (glide); releasing it restores 9.
        // D37.4 fix: glide only while descending, so the apex (≈0.48m) stays below the 0.60m walls.
        // MEGA JUMP: the AIs glide too so the pack lands together.
        const glide=state.bigJump&&(held||(state.mega&&index!==playerIndex))&&state.verticalSpeed<0;
        if(glide&&!state.glided){state.glided=true;this.stats.glides++;this.events.push({type:'glide',vehicleIndex:index});}
        const gravity=glide?ACTION.glideGravity:ACTION.gravity;
        state.verticalSpeed-=gravity*delta;
        if(state.mega){state.absY+=state.verticalSpeed*delta;const pd=progresses[index]?.progressDistance;state.height=Number.isFinite(pd)?state.absY-this.sample(pd).position.y:state.height+state.verticalSpeed*delta;}
        else state.height+=state.verticalSpeed*delta;
        if(state.bigJump){const vy=state.verticalSpeed,hh=Math.max(0,state.height);state.flightDuration=state.airTime+(vy+Math.sqrt(vy*vy+2*gravity*hh))/gravity;}
        if(state.tumbleRemaining<=0&&state.hasTrick)state.roll=Math.PI*2*smooth((state.airTime-state.trickStart)/(state.bigJump?.55:Math.max(.05,state.flightDuration-state.trickStart-.015)));
        else if(state.tumbleRemaining<=0&&state.bumpFlight)state.roll=state.tumbleSign*Math.PI*2*smooth(state.airTime/state.flightDuration);
        state.pitch=clamp(state.verticalSpeed*.025,-.07,.07);
        if(!state.ringTaken)for(const ramp of this.ramps){if(Math.hypot(pos[0]-ramp.ring.x,pos[2]-ramp.ring.z)<.34&&Math.abs(pos[1]-ramp.ring.y)<.30){state.ringTaken=true;this.stats.rings++;this.events.push({type:'ring',vehicleIndex:index,rampId:ramp.id});break;}}
        if(state.height<=0&&state.verticalSpeed<0)this.finishLanding(state,vehicle);
        if(state.tumbleRemaining>0)this.tumblePose(state);
        return;
      }
      if(state.finished){state.height=0;state.verticalSpeed=0;state.pitch=0;return;}
      let ramp=null,u=0;
      for(const candidate of this.features){
        const dx=pos[0]-candidate.start.x,dz=pos[2]-candidate.start.z;
        const along=dx*candidate.tangent.x+dz*candidate.tangent.z,lateral=dx*candidate.right.x+dz*candidate.right.z;
        const floor=this.sample(candidate.s+clamp(along,0,candidate.length)).position.y;
        if(along>=-ARCADE.halfLength&&along<=candidate.length+.16&&Math.abs(lateral)<candidate.width/2+ARCADE.halfWidth&&Math.abs(pos[1]-floor)<.35){ramp=candidate;u=along;break;}
      }
      if(ramp){
        const isBump=ramp.kind==='bump',isMega=ramp.kind==='mega',isBig=ramp.kind==='bigramp'||isMega,crest=isBump?ramp.length/2:ramp.length;
        const crossed=state.lastRampId===ramp.id&&state.lastRampU<crest&&u>=crest;
        const profile=ramp.kind==='bump'?Math.max(0,1-Math.abs(u-crest)/crest):clamp(u/ramp.length,0,1);
        const slope=ramp.kind==='bump'?(u<crest?1:-1)*ramp.height/crest:ramp.height/ramp.length;
        state.height=ramp.height*profile;state.verticalSpeed=slope*Math.max(0,vehicle.getForwardSpeed());state.pitch=u>=0&&u<ramp.length?Math.atan(slope):0;
        state.lastRampId=ramp.id;state.lastRampU=u;
        if(crossed&&vehicle.getForwardSpeed()>=(isBump?2.4:isMega?.3:ACTION.rampMinSpeed)&&state.tumbleRemaining<=0){
          this.launch(state,vehicle,isBump?ACTION.bumpVelocity:isMega?ACTION.megaVelocity:isBig?ACTION.bigVelocity:ACTION.rampVelocity,ramp.height,ramp.id);
          if(isMega){state.mega=true;state.absY=this.sample(ramp.s+ramp.length).position.y+ramp.height;state.flightDuration=1.2;vehicle.motion.speed=Math.max(vehicle.motion.speed,ACTION.megaMinForward);}
          if(isBig){state.bigJump=true;this.stats.bigJumps++;this.events.push({type:'bigjump',vehicleIndex:index,rampId:ramp.id,mega:isMega});}
          if(ramp.kind==='bump'){state.bumpFlight=true;state.tumbleSign=index%2?1:-1;vehicle.motion.speed*=.90;this.stats.bumps++;this.events.push({type:'bump',vehicleIndex:index});}
          return;
        }
        if(ramp.kind!=='bump'&&u>ramp.length+.08&&vehicle.getForwardSpeed()<1.8){state.height=Math.max(0,ramp.height-(u-ramp.length)*.6);state.verticalSpeed=-.6*Math.max(0,vehicle.getForwardSpeed());}
      }else{state.height=0;state.verticalSpeed=0;state.pitch=0;state.lastRampId=null;state.lastRampU=-Infinity;}
      if((pressed||hopRequested)&&state.hopCooldown<=0&&state.tumbleRemaining<=0){
        this.launch(state,vehicle,ACTION.hopVelocity,state.height);this.stats.hops++;
        this.events.push({type:'hop',vehicleIndex:index});
      }
    });
    return [...queued,...this.events.splice(0)];
  }
  tumblePose(state){const t=1-state.tumbleRemaining/ACTION.tumbleDuration;
    state.roll=state.tumbleSign*Math.PI*2*smooth(t);state.bounce=.10*Math.sin(Math.PI*t);}
  beginTumble(vehicle,cause,sign=1){
    const state=this.states[vehicle.index];if(!state||state.finished||state.tumbleRemaining>0||state.contactCooldown>1e-9)return false;
    state.tumbleRemaining=ACTION.tumbleDuration;state.contactCooldown=ACTION.tumbleCooldown;state.tumbleRecoveryRemaining=0;
    state.tumbleSign=sign;state.tumbleCause=cause;state.hasTrick=false;state.trickEligible=false;state.hopRequested=false;
    vehicle.motion.speed*=ACTION.tumbleSpeedFactor;this.stats.tumbles++;this.stats.tumblesByCause[cause]++;
    this.events.push({type:'tumble',vehicleIndex:vehicle.index,cause});return true;
  }
  overlappingObstacle(vehicle,planned=false){
    const pose=planned?vehicle.getPlannedPose?.():null,ground=vehicle.getPosition();
    const position=pose?.position??[ground[0],ground[1]+ARCADE.centerHeight,ground[2]],yaw=pose?.yaw??vehicle.getYaw?.()??0;
    const carRight=[Math.cos(yaw),-Math.sin(yaw)],carForward=[-Math.sin(yaw),-Math.cos(yaw)];
    const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
    return [...this.obstacles,...this.movers].find(obstacle=>{
      if(position[1]-ARCADE.halfHeight>obstacle.start.y+obstacle.height||position[1]+ARCADE.halfHeight<obstacle.start.y)return false;
      const right=[obstacle.right.x,obstacle.right.z],forward=[obstacle.tangent.x,obstacle.tangent.z];
      const delta=[position[0]-obstacle.start.x,position[2]-obstacle.start.z];
      return [carRight,carForward,right,forward].every(axis=>Math.abs(dot(delta,axis))<=
        ARCADE.halfWidth*Math.abs(dot(carRight,axis))+ARCADE.halfLength*Math.abs(dot(carForward,axis))+
        obstacle.width/2*Math.abs(dot(right,axis))+obstacle.length/2*Math.abs(dot(forward,axis))+ARCADE.skin+1e-4);
    });
  }
  onWallImpact(vehicle,impact){
    const state=this.states[vehicle.index];
    if(!state||!impact||!Number.isFinite(impact.time)||state.lastWallImpactTime===impact.time)return false;
    state.lastWallImpactTime=impact.time;
    // Static food colliders use their own forward-speed threshold and cause.
    const touching=this.overlappingObstacle(vehicle,true)||this.overlappingObstacle(vehicle);
    if(touching){
      if(vehicle.getForwardSpeed()>=ACTION.tumbleObstacleSpeed)return this.beginTumble(vehicle,'obstacle');
      this.bounceFromObstacle(vehicle,touching);return false;
    }
    // D37.5: walls never tumble a kart (they only slide/knock back in vehicle.js).
    return false;
  }
  /** Below the tumble threshold an obstacle only bounces the car: speed x0.6 and a 0.04 m push away (applied over a few steps, wall-safe). */
  bounceFromObstacle(vehicle,obstacle){
    const state=this.states[vehicle.index];
    if(!state||state.finished||state.tumbleRemaining>0||state.bounceCooldown>0||state.airborne)return false;
    if(!(vehicle.getForwardSpeed()>.25||(vehicle.motion?.speed??0)>.5))return false;
    const pos=vehicle.getPosition();let dx=pos[0]-obstacle.start.x,dz=pos[2]-obstacle.start.z,len=Math.hypot(dx,dz);
    if(len<1e-4){const yaw=vehicle.getYaw?.()??0;dx=Math.sin(yaw);dz=Math.cos(yaw);len=1;}
    // D37.5: slide sideways around the box (0.9 lateral + 0.45 away), toward the car's side of it,
    // or toward the roomier side when hit dead centre, so a slow kart never wedges.
    const rx=obstacle.right?.x??0,rz=obstacle.right?.z??0,lat=dx*rx+dz*rz;
    const sideSign=Math.abs(lat)>.02?Math.sign(lat):((obstacle.offset??0)>0?-1:1);
    let px=rx*sideSign*.9+dx/len*.45,pz=rz*sideSign*.9+dz/len*.45;const pl=Math.hypot(px,pz)||1;
    state.pushX=px/pl;state.pushZ=pz/pl;state.pushRemaining=ACTION.obstaclePush;state.bounceCooldown=ACTION.obstacleBounceCooldown;
    if(vehicle.motion)vehicle.motion.speed*=ACTION.obstacleBounceSpeed;
    this.stats.obstacleBounces++;this.events.push({type:'obstacle-bounce',vehicleIndex:vehicle.index});return true;
  }
  /** Spend the pending push through the vehicle's own wall-safe contact correction (sweeps against static colliders). */
  applyPush(vehicle,state){
    if(state.pushRemaining<=0)return;
    const amount=Math.min(state.pushRemaining,ACTION.obstaclePushStep);state.pushRemaining-=amount;
    if(state.pushRemaining<1e-9)state.pushRemaining=0;
    vehicle.applyContactCorrection?.([state.pushX*amount,0,state.pushZ*amount]);
  }
  onContact(a,b,overlap){
    const va=a.getVelocity(),vb=b.getVelocity(),relative=Math.hypot(va[0]-vb[0],va[2]-vb[2]),speed=Math.max(a.getHorizontalSpeed(),b.getHorizontalSpeed());
    // D37.5: kart-to-kart contact is jostling only (push apart in game.js), never a tumble.
    void relative;void speed;void overlap;
  }
  dispose(){if(this.disposed)return;this.disposed=true;this.root.removeFromParent();if(this.body)this.world.removeRigidBody(this.body);for(const m of this.movers??[])if(m.rigid)this.world.removeRigidBody(m.rigid);this.geometries.forEach(g=>g.dispose());this.materials.forEach(m=>{m.map?.dispose?.();m.dispose();});(this.textures??[]).forEach(t=>t.dispose());}
}
