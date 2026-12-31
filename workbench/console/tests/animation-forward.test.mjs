import test from 'node:test';
import assert from 'node:assert/strict';
import {liveMotion,sampleAnimation} from '../public/paint-delivery-options.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const parent={id:'root',name:'Root',object:'body',head:[0,0,0],tail:[1,0,0],weight:0};
const child={...parent,id:'child',name:'Child',parent:'root',head:[1,0,0],tail:[1,0,1],local:true,roll:30};
const clip={start:1,end:12,fps:30,bones:[parent,child,{...child,id:'tip',parent:'child'}],
  shapes:[{id:'face',name:'Face',object:'body',deltas:{}}],tracks:[
    {kind:'shape',target:'face',keys:[key(1,0),key(12,1)]},
    {kind:'bone',target:'child',keys:[key(1,1,0,0,0,0,0),key(12,2,0,0,0,0,80)],limits:[[-30,30],[-30,30],[-30,30]]},
    {kind:'camera',target:'view',aim:'body',keys:[key(1,0,0,3,0,0,0,0,1,0,30,2,0)]},
    {kind:'bone',target:'root',keys:[key(1,0,0,0,0,0,0),key(12,1,2,3,45,0,45)]},
    {kind:'object',target:'body',parent:'base',keys:[key(1,0,0,0,0,0,0,1,1,1)]}
  ]};

test('resident FK playback preserves reordered tracks, unkeyed joints, solo, mute and drafts',()=>{
  for(const flags of [{},{muted:true},{solo:true}]){
    const source=structuredClone(clip);
    Object.assign(source.tracks[1],flags);
    const session=liveMotion(source);
    try{
      for(const frame of [1,2,5.5,12,3,1])assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
      const draft={kind:'bone',target:'child',keys:[key(4,1,0,0,10,20,30)]};
      const tracks=source.tracks.filter(t=>t.target!=='child').concat(draft);
      assert.deepEqual(session.sample(4,draft),sampleAnimation({...source,tracks},4));
      for(const frame of [4,5,7.25])assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
    }finally{session.close();}
  }
});

test('resident playback keeps changing camera layouts and post-track evaluation',()=>{
  for(const setting of [
    {markers:[{name:'Cut',frame:4,camera:[1,0,0,0,0,0,0,1,0,40,1,0]}]},
    {drivers:[{kind:'bone',target:'child',index:0,sourceKind:'shape',source:'face',sourceIndex:0,expression:'x * 2',muted:false}]},
    {strips:[{name:'Move',lane:0,start:4,length:6,repeat:1,influence:.8,muted:false,add:true,action:clip.tracks[3]}]},
    {tracks:[...clip.tracks,{kind:'ik',target:'child',keys:[key(1,0,1,1)]}],bones:clip.bones.map(b=>b===child?{...b,chain:2}:b)}
  ]){
    const source={...clip,...setting},session=liveMotion(source);
    try{
      for(const frame of [1,4,5.5,12,3,1])assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
    }finally{session.close();}
  }
});
