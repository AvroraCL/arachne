import test from 'node:test';
import assert from 'node:assert/strict';
import {motionChannels} from '../public/paint-delivery-options.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const joint={id:'arm',name:'Arm',object:'body',head:[1,2,3],tail:[2,4,2],weight:0};
const clip={
  start:1,end:12,fps:30,
  bones:[joint,{...joint,id:'hand',parent:'arm',local:true,roll:12},{...joint,id:'tip',parent:'hand'}],
  shapes:[{id:'face',name:'Face',object:'body',deltas:{}}],
  tracks:[
    {kind:'bone',target:'hand',keys:[key(1,.25,0,0,10,20,30),key(12,.5,0,0,30,40,20)]},
    {kind:'camera',target:'view',keys:[key(1,0,0,3,0,0,0,0,1,0,30,2,0)]},
    {kind:'shape',target:'face',keys:[key(1,0),key(12,1)]},
    {kind:'object',target:'arm',keys:[key(1,0,0,0,0,0,0,1,1,1),key(12,3,2,1,30,70,10,3,1,2)]},
    {kind:'bone',target:'arm',keys:[key(1,0,0,0,0,0,0),key(12,1,2,3,45,0,45)]}
  ]
};

test('batch motion channels equal individual solved frames for reordered, unkeyed and local joints',()=>{
  for(const patch of [
    {},
    {bones:[],tracks:clip.tracks.filter(t=>t.kind!=='bone')},
    {tracks:clip.tracks.map(t=>({...t,muted:t.target==='arm'}))},
    {tracks:clip.tracks.map(t=>({...t,solo:t.target==='hand'}))},
    {drivers:[{kind:'bone',target:'hand',index:0,sourceKind:'shape',source:'face',sourceIndex:0,expression:'x * 2',muted:false}]},
    {markers:[{frame:6,name:'Cut',camera:[1,1,3,0,0,0,0,1,0,40,2,1]}]},
    {tracks:[...clip.tracks,{kind:'ik',target:'hand',keys:[key(1,0,1,1)]}],bones:clip.bones.map(b=>b.id==='hand'?{...b,chain:2}:b)}
  ]){
    const source={...clip,...patch};
    const batch=motionChannels(source,3,8);
    for(let i=0;i<8;i++){
      const frame=motionChannels(source,3+i,1);
      const part=batch.map(c=>({...c,values:c.values.slice(i*c.stride,(i+1)*c.stride)}));
      assert.deepEqual(part,frame);
    }
  }
});
