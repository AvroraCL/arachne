import test from 'node:test';
import assert from 'node:assert/strict';
import {animationFrames,liveMotion,motionWindow,sampleAnimation} from '../public/paint-delivery-options.mjs';
import {openMotionSampler} from '../public/uv-selection-geometry.mjs';

const keys=Array.from({length:8192},(_,i)=>({
  frame:4+2*i,values:[i/10,i%3,0,i%360,0,10,1,1+i/200,1],interpolation:'linear'
}));
const track={kind:'object',target:'wheel',parent:'body',keys};
const clip={start:1,end:17000,fps:24,tracks:[track]};

test('dense object windows retain neighbor keys, parent and scale in both directions',()=>{
  const at=motionWindow(clip);
  for(const [first,step] of [[0,1],[444.75,1.5],[555,-1.5],[17000,-1]]){
    const part=at(first,5,step);
    assert.ok(part.tracks[0].keys.length<=5);
    assert.deepEqual(animationFrames(part,first,5,step),animationFrames(clip,first,5,step));
  }
  const live=liveMotion(clip,at);
  try{
    for(const f of [1,80.5,100,3,9999,17000]){
      assert.deepEqual(live.sample(f,null,true),sampleAnimation(clip,f));
    }
  }finally{live.close();}
});

test('sliding rejects invalid scale without changing the previous object pose',()=>{
  const at=motionWindow(clip);
  const sampler=openMotionSampler(at(1,4));
  try{
    const next=at(32,4);
    assert.equal(sampler.slide(next.tracks,[0]),true);
    const before=sampler.sample(33);
    const bad=structuredClone(next.tracks);
    bad[0].keys[0].values[7]=0;
    assert.equal(sampler.slide(bad,[0]),false);
    assert.deepEqual(sampler.sample(33),before);
  }finally{sampler.close();}
});

test('cyclic and sparse object tracks retain the complete authored domain',()=>{
  for(const patch of [{modifiers:{0:{cycle:true}}},{keys:keys.map(k=>({...k,channels:[0]}))}]){
    const source={...clip,tracks:[{...track,...patch}]};
    assert.equal(motionWindow(source)(51,3),source);
  }
});

test('a padded path and rotation limits retain their component lanes across slides',()=>{
  const limits=[[-20,20],[-10,10],[-5,5]];
  const constrained={...clip,tracks:[{...track,path:true,limits}]};
  const at=motionWindow(constrained),sampler=openMotionSampler(at(0,1));
  try{
    for(const [first,count] of [[66,9],[16386,7],[241.75,3],[2,1],[500.5,5]]){
      const part=at(first,count);
      assert.equal(sampler.slide(part.tracks,[0]),true);
      for(const f of [first,first+count-1]){
        const pose=sampler.sample(f);
        assert.deepEqual(pose,sampleAnimation(constrained,f));
        assert.ok(Math.abs(pose[0].values[3])<=20);
      }
    }
  }finally{sampler.close();}
});

test('sparse and per-component path keys cannot be overwritten by numeric rows',()=>{
  for(const patch of [{channels:[0]},{curves:{0:{mode:'auto'}}}]){
    const source={...track,path:true,keys:keys.slice(0,4).map(k=>({...k,...patch}))};
    const sampler=openMotionSampler({...clip,tracks:[source]});
    try{
      const before=sampler.sample(7);
      assert.equal(sampler.slide([{...track,keys:keys.slice(12,16)}],[0]),false);
      assert.deepEqual(sampler.sample(7),before);
    }finally{sampler.close();}
  }
});
