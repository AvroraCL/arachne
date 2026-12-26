import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import {motionSources,retargetClip} from '../public/motion-retarget.mjs';

test('retarget removes source rest and rotates local deltas to target bone axes',()=>{
  const scene=new T.Group(),arm=new T.Bone(),child=new T.Bone();
  scene.add(arm);arm.add(child);arm.name='source';arm.position.x=3;child.position.x=1;
  arm.rotation.z=Math.PI/2;
  const q=arm.quaternion.clone().multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/4));
  const anim=new T.AnimationClip('walk',1,[new T.QuaternionKeyframeTrack('source.quaternion',[0,1],[...arm.quaternion.toArray(),...q.toArray()]),
    new T.VectorKeyframeTrack('source.position',[0,1],[3,0,0,3,1,0])]);
  const clip={tracks:[],fps:24,end:5,bones:[{id:'dst',head:[0,0,0],tail:[0,1,0]}]};
  const run=()=>retargetClip(clip,3,motionSources(anim,scene),1,1,new Map([['dst','source']]));
  const {added,patch}=run(),keys=added[0].keys;
  assert.equal(patch.end,27);assert.ok(keys[0].values.every(x=>Math.abs(x)<1e-5));
  assert.ok(Math.abs(keys.at(-1).values[4]-45)<1e-4);
  assert.ok(Math.abs(keys.at(-1).values[1]-1)<1e-5);
  assert.equal(clip.tracks.length,0);
  clip.tracks.push({kind:'bone',target:'dst',locked:true});
  assert.throws(run,/锁定/);
});

test('first-frame retargeting uses the source pose of ancestors and child axes without changing the bind pose',()=>{
  const scene=new T.Group(),shoulder=new T.Bone(),arm=new T.Bone(),tip=new T.Bone();
  scene.add(shoulder);shoulder.add(arm);arm.add(tip);
  shoulder.name='shoulder';arm.name='arm';tip.name='tip';
  arm.position.x=1;tip.position.x=1;
  const roll=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/2);
  const turn=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),Math.PI/4);
  const clip={tracks:[],fps:24,end:30,bones:[{id:'dst',head:[0,0,0],tail:[1,0,0]}]};
  for(const end of [[1,0,0],[0,1,0]]){
    const anim=new T.AnimationClip('move',1,[
      new T.QuaternionKeyframeTrack('shoulder.quaternion',[0,1],[...roll,...roll]),
      new T.QuaternionKeyframeTrack('arm.quaternion',[0,1],[0,0,0,1,...turn]),
      new T.VectorKeyframeTrack('arm.position',[0,1],[1,0,0,1,1,0]),
      new T.VectorKeyframeTrack('tip.position',[0,1],[...end,...end])
    ]);
    const run=reference=>retargetClip(clip,1,motionSources(anim,scene),1,1,new Map([['dst','arm']]),reference).added[0].keys;
    const reference=run(true);
    assert.ok(shoulder.quaternion.equals(new T.Quaternion()));
    assert.deepEqual(tip.position.toArray(),[1,0,0]);
    assert.ok(Math.abs(run(false).at(-1).values[2]-1)<1e-6);
    shoulder.quaternion.copy(roll);tip.position.fromArray(end);
    const posed=run(false);
    for(const [i,key] of posed.entries())for(const [j,v] of key.values.entries())
      assert.ok(Math.abs(reference[i].values[j]-v)<1e-5,JSON.stringify([reference[i],key]));
    shoulder.quaternion.identity();tip.position.set(1,0,0);
  }
});

test('retargeted bone angles cross 90 degrees on one axis without twisting at subframes',()=>{
  const scene=new T.Group(),arm=new T.Bone(),tip=new T.Bone();
  scene.add(arm);arm.add(tip);arm.name='arm';tip.position.x=1;
  const turn=a=>new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,-1),a*Math.PI/180);
  const anim=new T.AnimationClip('turn',1/24,[
    new T.QuaternionKeyframeTrack('arm.quaternion',[0,1/24],[...turn(80),...turn(100)])
  ]);
  const clip={start:1,end:2,fps:24,tracks:[],bones:[
    {id:'dst',name:'Arm',object:'hand',head:[0,0,0],tail:[1,0,0],weight:1}
  ]};
  const {patch}=retargetClip(clip,1,motionSources(anim,scene),anim.duration,1,new Map([['dst','arm']]));
  const mid=sampleAnimation({...clip,...patch},1.5)[0];
  assert.ok(Math.abs(mid.matrix[2][0]+1)<1e-6,JSON.stringify(mid));
  assert.ok(Math.abs(mid.values[4]-90)<1e-5);
  assert.ok(Math.abs(mid.values[3])+Math.abs(mid.values[5])<1e-5);
});

test('retargeted local FK keys reproduce the same posed matrices, including bone roll',()=>{
  const scene=new T.Group(),arm=new T.Bone(),tip=new T.Bone();
  scene.add(arm);arm.add(tip);arm.name='arm';tip.position.x=1;
  const q=new T.Quaternion().setFromEuler(new T.Euler(.42,-.37,.1));
  const anim=new T.AnimationClip('move',1,[
    new T.VectorKeyframeTrack('arm.position',[0,1],[0,0,0,1,0,0]),
    new T.QuaternionKeyframeTrack('arm.quaternion',[0,1],[0,0,0,1,...q])
  ]);
  const sources=motionSources(anim,scene);
  function pose(tail,local,roll){
    const clip={start:1,end:25,fps:24,tracks:[],bones:[
      {id:'dst',name:'Arm',object:'hand',head:[0,0,0],tail,weight:1,local,roll}
    ]};
    const {patch}=retargetClip(clip,1,sources,1,1,new Map([['dst','arm']]));
    return [1,8,25].flatMap(n=>sampleAnimation({...clip,...patch},n)[0].matrix.flat());
  }
  for(const tail of [[1,0,0],[0,0,1],[.4,.5,-.3]]){
    const reference=pose(tail,false,0);
    for(const roll of [0,45,-90]){
      const actual=pose(tail,true,roll);
      actual.forEach((v,i)=>assert.ok(Math.abs(v-reference[i])<1e-6,JSON.stringify([tail,roll,i,v,reference[i]])));
    }
  }
});
