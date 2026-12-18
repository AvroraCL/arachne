import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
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
