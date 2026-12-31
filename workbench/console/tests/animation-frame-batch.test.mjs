import test from 'node:test';
import assert from 'node:assert/strict';
import {animationFrames,sampleAnimation} from '../public/paint-delivery-options.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const base={start:1,end:12,fps:30,
  tracks:[{kind:'bone',target:'arm',keys:[key(1,0,0,0,0,0,0),key(12,1,0,0,30,60,90)]},
    {kind:'object',target:'body',parent:'base',keys:[key(1,0,0,0,0,0,0,1,1,1)]}],
  bones:[{id:'arm',object:'body',name:'Arm',head:[0,0,0],tail:[0,0,1],weight:0}],
  markers:[{name:'A',frame:3,camera:[1,0,3,0,0,0,0,1,0,30,2,0]},
    {name:'B',frame:7,camera:[0,1,3,0,0,0,0,1,0,42,2,1]}]};
test('batch sampling follows cuts, fractional steps, reverse order and repeated frames',()=>{
  const camera={kind:'camera',target:'view',aim:'body',keys:[key(1,1,0,2,0,0,0,0,1,0,44,2,0)]};
  for(const clip of [base,{...base,markers:[]},{...base,tracks:[camera,...base.tracks]}]){
    for(const [first,step,count] of [[1,.25,40],[8,-.5,14],[5.75,0,3],[1,1/30,128],[3,1,1]]){
      const poses=animationFrames(clip,first,count,step);
      assert.deepEqual(poses,Array.from({length:count},(_,i)=>sampleAnimation(clip,first+i*step)));
      poses[0].find(p=>p.kind==='bone').matrix[0][0]=99;
      if(count>1)assert.notEqual(poses[1].find(p=>p.kind==='bone').matrix[0][0],99);
    }
  }
});

test('invalid batch requests retain the ordinary animation errors',()=>{
  for(const n of [0,129])assert.throws(()=>animationFrames(base,1,n),/动画采样批次无效/);
  for(const args of [[0,1.5,1],[NaN,2,1],[1,2,Infinity]])assert.throws(()=>animationFrames(base,...args));
  const cyclic={...base,tracks:[{...base.tracks[1],parent:'body'}]};
  assert.throws(()=>animationFrames(cyclic,1,5),/循环/);
  assert.deepEqual(animationFrames(base,1,3),[1,2,3].map(f=>sampleAnimation(base,f)));
});
