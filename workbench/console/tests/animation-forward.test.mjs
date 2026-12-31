import test from 'node:test';
import assert from 'node:assert/strict';
import {applyProjectRender,liveMotion,sampleAnimation} from '../public/paint-delivery-options.mjs';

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
    {tracks:[...clip.tracks,{kind:'ik',target:'child',keys:[key(1,0,1,1)]}],bones:clip.bones.map(b=>b===child?{...b,chain:2}:b)},
    {tracks:[...clip.tracks,{kind:'ik',target:'child',keys:[key(1,0,1,1)]}],
      bones:clip.bones.map(b=>b===child?{...b,chain:2}:b),
      strips:[{name:'Lift',start:1,length:6,repeat:2,influence:.5,muted:false,add:true,action:clip.tracks[1]}],
      drivers:[{kind:'ik',target:'child',index:0,sourceKind:'bone',source:'child',sourceIndex:0,expression:'x / 2',muted:false}]}
  ]){
    const source={...clip,...setting},session=liveMotion(source);
    try{
      for(const frame of [1,4,5.5,12,3,1])assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
    }finally{session.close();}
  }
});

test('bone, shape and pose IDs remain distinct for tracks and library actions',()=>{
  const check=patch=>applyProjectRender({base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}},
    {op:'animation',clip:{...clip,...patch}});
  const pose=target=>({name:'Saved',joints:{[target]:{fk:[0,0,0,0,0,0]}}});
  check({poses:[pose('child')]});
  for(const [kind,target,values] of [['shape','root',[1]],['bone','face',[0,0,0,0,0,0]],['ik','face',[0,0,1]]]){
    const track={kind,target,keys:[key(1,...values)]};
    assert.throws(()=>check({tracks:[track]}),/找不到骨骼或形态键/);
    assert.throws(()=>check({actions:[{name:'Test',track}]}),/找不到骨骼或形态键/);
  }
  assert.throws(()=>check({poses:[pose('face')]}),/姿态/);
});

test('packed cycles still use individual channel time domains after seeks',()=>{
  const track={kind:'bone',target:'root',keys:[key(2,1,0,0,0,0,0),key(6,5,4,0,0,0,0)],modifiers:{0:{cycle:true}}};
  const c={...clip,tracks:[track]},session=liveMotion(c);
  try{
    for(const [frame,x,y] of [[1,4,0],[2,1,0],[6,5,4],[8,3,4],[3,2,1]]){
      const row=session.sample(frame)[0];
      assert.deepEqual(row.values.slice(0,2),[x,y]);
      assert.deepEqual(row,sampleAnimation(c,frame)[0]);
    }
  }finally{session.close();}
});

test('overlapping IK goals solve in bone order through subframes, drafts and scrubbing',()=>{
  const arm={...child,chain:2,pole:[0,1,0],bend:[5,160],mixes:{1:.2,12:1}};
  const hand={...child,id:'hand',parent:'child',chain:3,head:arm.tail,tail:[1,0,2]};
  const sibling={...child,id:'sibling',parent:'root',tail:[1,1,0]};
  const first={kind:'ik',target:'hand',keys:[key(1,1,1,1),key(12,1.5,1.2,0)]};
  const second={kind:'ik',target:'child',keys:[key(1,.5,1,.5),key(12,1,1.5,.5)]};
  const source={...clip,bones:[parent,arm,hand,sibling],tracks:[first,...clip.tracks,second]};
  const draft={...first,keys:[key(4,2,1,.5)]};
  const session=liveMotion(source);
  try{
    for(const frame of [1,3.25,12,5.5,1]){
      assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
    }
    const tracks=source.tracks.slice(1).concat(draft);
    assert.deepEqual(session.sample(4,draft),sampleAnimation({...source,tracks},4));
    for(const frame of [4,8,2])assert.deepEqual(session.sample(frame),sampleAnimation(source,frame));
  }finally{session.close();}
});

test('continuous pose drafts keep original keys when switching targets or solo state',()=>{
  const ik={kind:'ik',target:'child',keys:[key(1,1,0,0)]};
  const source={...clip,tracks:[...clip.tracks,ik],bones:clip.bones.map(b=>b.id==='child'?{...b,chain:2}:b)};
  const live=liveMotion(source);
  try{
    assert.deepEqual(live.sample(1),sampleAnimation(source,1));
    for(const flags of [{},{solo:true},{muted:true},{}]){
      for(const t of [source.tracks[1],ik,source.tracks[3]]){
        for(const f of [1,4,9]){
          const values=t.kind==='ik'?[1,f/10,1]:[0,0,0,f,5*f,3*f];
          const draft={kind:t.kind,target:t.target,keys:[key(f,...values)],...flags};
          const tracks=source.tracks.filter(v=>v!==t).concat(draft);
          assert.deepEqual(live.sample(f,draft),sampleAnimation({...source,tracks},f));
        }
      }
    }
    for(const f of [1,6,12])assert.deepEqual(live.sample(f),sampleAnimation(source,f));
  }finally{live.close();}
});

test('object-only playback preserves parent rows, lens switches and camera aim',()=>{
  const eye=(f,x,z,lens,ortho)=>({...key(f,x,0,z,0,0,0,0,1,0,lens,2,ortho),interpolation:'orbit'});
  const source={start:1,end:12,fps:24,tracks:[
    {kind:'camera',target:'view',aim:'body',keys:[eye(1,1,0,30,0),eye(12,0,1,70,1)]},
    {...clip.tracks[4],keys:[key(1,0,0,0,0,0,0,1,1,1),key(12,2,1,0,33,10,15,2,2,1)]},
    {kind:'opacity',target:'body',keys:[key(1,0),key(12,1)]}
  ]};
  const live=liveMotion(source);
  try{
    for(const f of [1,2.375,12,10,5.5])assert.deepEqual(live.sample(f),sampleAnimation(source,f));
  }finally{live.close();}
});
