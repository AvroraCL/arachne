import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {authoredTrackClip,animationFrames,sampleAnimation,applyProjectRender} from '../public/paint-delivery-options.mjs';
import {poseKeys,snapFrame,framePlan,simplifyChannel,editFrame} from '../public/animation-edit.mjs';
import {weightStroke} from '../public/animation-skin.mjs';
import {bindData} from '../public/animation-rig-data.mjs';
import {writeMotion} from '../public/animation-exchange.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const upper={id:'L',name:'Arm.L',object:'a',head:[0,0,0],tail:[1,0,0],weight:1};
const lower={id:'R',name:'Arm.R',parent:'L',object:'b',head:[1,0,0],tail:[2,0,0],chain:2,weight:1};
const clip={start:1,end:25,fps:24,bones:[upper,lower],tracks:[
  {kind:'ik',target:'R',keys:[key(1,1,0,0)]}
]};
const near=(a,b)=>assert(Math.abs(a-b)<1e-6,a+' != '+b);
test('two-bone pole, bend limits and keyed IK / FK preserve segment lengths',()=>{
  const pose=(frame,patch={})=>sampleAnimation({...clip,bones:[upper,{...lower,pole:[0,1,0],...patch}]},frame);
  const point=(p,x)=>p.find(v=>v.kind==='bone'&&v.target==='R').matrix.map(r=>r[0]*x+r[3]);
  near(point(pose(1),1)[1],Math.sqrt(.75));
  near(point(pose(1,{pole:[0,-1,0]}),1)[1],-Math.sqrt(.75));
  near(point(pose(1,{bend:[0,90]}),2)[0],Math.sqrt(2));
  const mix={mixes:{1:0,9:1}};
  near(point(pose(1,mix),2)[0],2);near(point(pose(9,mix),2)[0],1);
  near(point(pose(5,mix),2)[0],Math.sqrt(3));
  assert.throws(()=>pose(1,{bend:[100,80]}));
});
test('pose operations use a snapshot and reject locked mirror destinations',()=>{
  const pose=[{kind:'bone',target:'L',values:[.5,1,2,3,4,5]}],ids=new Set(['L']);
  const next=poseKeys(clip,3,pose,ids,'mirror');
  assert.deepEqual(next.tracks[1].keys[0].values,[-.5,1,2,3,-4,-5]);
  assert.equal(clip.tracks.length,1);
  next.tracks[1].locked=true;
  assert.throws(()=>poseKeys(next,3,pose,ids,'mirror'),/解锁/);
  const reset=poseKeys(clip,4,pose,new Set(['L','R']),'reset');
  assert.deepEqual(reset.tracks.at(-1).keys[0].values,[0,0,0,0,0,0]);
});
test('cycle and noise sample identically in skipped frames and individual previews',()=>{
  const t={kind:'opacity',target:'layer',keys:[key(1,0),key(3,1)],modifiers:{0:{cycle:true}}};
  const c={...clip,tracks:[t]};
  near(sampleAnimation(c,4)[0].values[0],.5);
  t.modifiers[0].noise=.2;
  assert.deepEqual(animationFrames(c,4,6,3),Array.from({length:6},(_,i)=>sampleAnimation(c,4+3*i)));
  assert.notEqual(sampleAnimation(c,4)[0].values[0],.5);
  assert.deepEqual(framePlan(c,{start:2,end:7,step:2}),{start:2,end:7,step:2,fps:12,count:3});
  assert.deepEqual(framePlan(c,{start:2,end:7,step:9}),{start:2,end:7,step:6,fps:4,count:1});
  assert.throws(()=>framePlan(c,{end:26}));
});
test('linear simplification preserves the automatically smoothed path and still simplifies rotation',()=>{
  const track={kind:'object',target:'*',path:true,keys:[1,6,11].map(n=>key(n,n-1,0,0,n-1,0,0,1,1,1))};
  const frames=keys=>animationFrames({start:1,end:11,fps:24,tracks:[{...track,keys}]},1,11,1);
  const original=frames(track.keys);
  const positions=simplifyChannel(track,0,0);
  assert.deepEqual(frames(positions),original);
  const rotations=simplifyChannel(track,3,0);
  assert.ok(!rotations[1].channels.includes(3));
  assert.deepEqual(frames(rotations),original);
});
test('snap and simplify preserve unrelated components, holds and handles',()=>{
  const t={keys:[key(1,0,0),key(2,1,5),key(3,2,6),{...key(4,3,7),interpolation:'step'}]};
  assert.deepEqual(simplifyChannel(t,0,0)[1].channels,[1]);
  assert.equal(simplifyChannel(t,0,0)[2],t.keys[2]);
  assert.equal(snapFrame(4,{...clip,markers:[{frame:5}]},'markers',1,2),5);
  assert.equal(snapFrame(4,clip,'seconds',1,0),1);
});
test('editing can reach keys outside the export range without extending a render',()=>{
  const c={start:10,end:20,fps:24,markers:[{frame:0},{frame:32}]};
  assert.deepEqual([-1,0,9.6,32,100001].map(editFrame),[0,0,10,32,100000]);
  assert.equal(snapFrame(1,c,'markers',0,1),0);
  assert.equal(snapFrame(31,c,'markers',0,1),32);
  assert.equal(snapFrame(34,c,'seconds',19,2),34);
  assert.equal(snapFrame(38,c,'cursor',39,2),39);
  assert.throws(()=>framePlan(c,{end:32}));
});
test('action library survives project validation and overlapping lanes fade in priority order',()=>{
  const track=x=>({kind:'opacity',target:'a',keys:[key(1,x)]});
  const strip=(lane,value)=>({name:'Test',lane,start:1,length:9,repeat:1,influence:1,muted:false,add:false,action:track(value)});
  const c={...clip,tracks:[track(0)],actions:[{name:'fade',track:track(1)}],
    strips:[{...strip(2,1),fadeIn:4,fadeOut:4},strip(1,.2)]};
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  applyProjectRender(paint,{op:'animation',clip:c});
  assert.equal(paint.animation.actions[0].name,'fade');
  [1,3,5,7,9].forEach((f,i)=>near(sampleAnimation(c,f)[0].values[0],[.2,.6,1,.6,.2][i]));
});
test('mirrored weights normalize against locked groups without changing source data',()=>{
  const bones=[upper,{...lower,object:'a'},{id:'fixed',object:'a',weight:.2,weightLocked:true}];
  const next=weightStroke(bones,upper,{0:.5},true,{bone:lower,edits:{1:.6}});
  near(next[1].weights[0],.3);near(next[0].weights[1],.2);assert.deepEqual(next[2].weights,{});
  assert.equal(bones[0].weights,undefined);
  assert.throws(()=>weightStroke(bones,bones[2],{0:0},true));
});
for(const format of ['gltf','fbx'])test(format+' exports geometry, skin and morph channels',async()=>{
  globalThis.ProgressEvent??=class extends Event {};
  const mesh=new T.Mesh(new T.BoxGeometry());mesh.name='a';mesh.userData.modelingObject=0;
  const c={...clip,bones:[upper],shapes:[{name:'Dent',id:'s',object:'a',deltas:{0:[.1,0,0]}}],
    tracks:[{kind:'shape',target:'s',keys:[key(1,0),key(25,1)]}]};
  const file=await writeMotion(c,format,bindData(mesh,c));
  let scene;
  if(format==='gltf'){
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    scene=(await new GLTFLoader().parseAsync(await file.arrayBuffer(),'')).scene;
  }else{
    const {FBXLoader}=await import('three/addons/loaders/FBXLoader.js');
    scene=new FBXLoader().parse(await file.arrayBuffer(),'');
  }
  const output=scene.getObjectByProperty('isSkinnedMesh',true);
  assert.equal(output.skeleton.bones.length,1);assert.equal(output.morphTargetInfluences.length,1);
  near(output.geometry.attributes.skinWeight.getX(0),1);
});

test('pose assets round trip, respect locks and leave the source timeline alone',async()=>{
  const {capturePose,applyPose}=await import('../public/animation-edit.mjs');
  const c={...clip,bones:[upper,{...lower,mixes:{1:0,9:1}}]};
  const asset=capturePose(c,5,sampleAnimation(c,5),'Reach');
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  applyProjectRender(paint,{op:'animation',clip:{...c,poses:[asset]}});
  const next=applyPose(c,12,paint.animation.poses[0]);
  near(next.bones[1].mixes[12],.5);
  assert.deepEqual(next.tracks[0].keys.at(-1).values,[1,0,0]);
  assert.equal(c.tracks[0].keys.length,1);
  assert.throws(()=>applyPose({...c,tracks:[{...c.tracks[0],locked:true}]},12,asset),/解锁/);
  assert.throws(()=>applyProjectRender(paint,{op:'animation',clip:{...c,poses:[{...asset,joints:{gone:asset.joints.R}}]}}),/姿态/);
});
test('previewing and applying a pose preserves a two-link chain using default IK',async()=>{
  const {capturePose,applyPose}=await import('../public/animation-edit.mjs');
  const asset=capturePose(clip,5,sampleAnimation(clip,5),'Rest');
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  applyProjectRender(paint,{op:'animation',clip:{...clip,poses:[asset]}});
  const saved=paint.animation;
  const next=applyPose(saved,5,saved.poses[0]);
  const matrices=(c,f)=>sampleAnimation(c,f).filter(t=>t.kind==='bone').map(t=>t.matrix);
  for(const frame of [1,5,25])assert.deepEqual(matrices(next,frame),matrices(saved,frame));
  const keyed=applyPose({...saved,bones:[upper,{...lower,mixes:{1:.4}}]},5,saved.poses[0]);
  assert.equal(keyed.bones[1].mixes[5],1);
});
test('legacy audio, multiple tracks and sample offsets survive editing',async()=>{
  const {audioTracks,mixBlock}=await import('../public/animation-audio.mjs');
  const t={id:'a'.repeat(64),name:'tone',start:1,volume:.5,muted:false,duration:1,peaks:[.2]};
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  const save=fields=>applyProjectRender(paint,{op:'animation',clip:{...clip,...fields}});
  save({audio:t});assert.deepEqual(audioTracks(paint.animation),[t]);
  const sounds=[t,{...t,start:10,muted:true}];
  save({sounds});assert.deepEqual(audioTracks(paint.animation),sounds);
  assert.throws(()=>save({audio:t,sounds}));
  assert.throws(()=>save({sounds:Array(17).fill(t)}));
  const buffer={length:3,numberOfChannels:1,getChannelData:()=>[1,.5,-1]};
  const layers=[{buffer,offset:-1,volume:.5},{buffer,offset:1,volume:1}];
  assert.deepEqual([...mixBlock(layers,0,4)],[.25,.5,.5,-1,.25,.5,.5,-1]);
  assert.deepEqual([...mixBlock(layers,2,3)],[.5,-1,0,.5,-1,0]);
});
test('sound edits round trip in native validation and preserve source sample positions',async()=>{
  const {soundEdit,soundWindow,cutToFrame}=await import('../public/animation-audio.mjs');
  const a={id:'a'.repeat(64),name:'test',start:1,volume:.5,muted:false,duration:1,peaks:[.2]};
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  const save=cut=>applyProjectRender(paint,{op:'animation',clip:{...clip,sounds:[{...a,cut}]}});
  const record={...a,cut:soundEdit(a,{head:4800,tail:2400,fadeIn:4800,fadeOut:9600})};
  save(record.cut);assert.deepEqual(paint.animation.sounds,[record]);
  const fragment={...record,...cutToFrame(record,'head',6,25)};
  assert.equal(fragment.start,6);assert.equal(fragment.cut.head,14400);
  const shorter={...fragment,...cutToFrame(fragment,'tail',10,25)};
  assert.equal(soundWindow(shorter).length,9600);
  assert.equal(shorter.cut.fadeOut,4800);
  assert.equal(shorter.cut.fadeIn,4800);
  save(shorter.cut);
  assert.throws(()=>save({...shorter.cut,fadeIn:4801}));
  assert.throws(()=>save({...shorter.cut,tail:48000}));
  assert.throws(()=>cutToFrame(record,'head',30,25));
  assert.equal(soundEdit(a,{}),undefined);
});
test('WASM exposure combines subframes in linear light and rejects stale history',async()=>{
  const {createExposure}=await import('../public/uv-selection-geometry.mjs');
  const exposure=createExposure(1,1,true,true);
  const frame=new Uint8ClampedArray(4);
  try{
    exposure.add([0,0,0,255],.5);exposure.add([255,255,255,255],.5);
    exposure.finish(frame,.65,true);assert.equal(frame[0],188);
    exposure.add([180,180,180,255],1);exposure.finish(frame,.65,false);
    assert(frame[0]>180&&frame[0]<188);
    exposure.add([180,180,180,255],1);exposure.finish(frame,.65,true);
    assert.equal(frame[0],180);
  }finally{exposure.dispose();}
});

test('invalid frames cannot modify exposure history or leak stale subframe pixels',async()=>{
  const {createExposure}=await import('../public/uv-selection-geometry.mjs');
  for(const width of [1.5,0x100000001,0,-1,NaN])assert.throws(()=>createExposure(width,1,false,true),/尺寸/);
  const exposure=createExposure(2,1,false,true);
  const first=new Uint8ClampedArray([100,100,100,255,100,100,100,255]);
  try{
    exposure.finish(first,.65,true);
    assert.throws(()=>exposure.finish(new Uint8Array(4),.65,false),/像素/);
    assert.throws(()=>exposure.finish(new Uint8Array(8),NaN,false),/强度/);
    const next=new Uint8Array([108,108,108,255,108,108,108,255]);
    exposure.finish(next,.65,false);
    assert(next[0]<108&&next[0]===next[4]);
  }finally{exposure.dispose();}
  exposure.dispose();
  assert.throws(()=>exposure.finish(first,0,true),/关闭/);
  const blur=createExposure(1,1,true,false);
  try{
    assert.throws(()=>blur.add([255,255,255],1),/像素/);
    assert.throws(()=>blur.add([255,255,255,255],Infinity),/权重/);
    blur.add([53,121,190,255],1);
    assert.throws(()=>blur.finish(new Uint8Array(3),0,true),/像素/);
    const result=new Uint8Array(4);
    blur.finish(result,0,true);
    assert.deepEqual([...result],[53,121,190,255]);
  }finally{blur.dispose();}
  assert.throws(()=>blur.add([0,0,0,0],1),/关闭/);
});

test('dense pose windows preserve Rust sampling across holds, gaps and batch boundaries',async()=>{
  const {motionWindow}=await import('../public/paint-delivery-options.mjs');
  const keys=Array.from({length:8200},(_,i)=>({frame:i*2+4,values:[i/100,0,0,0,0,0],interpolation:'linear'}));
  const source={start:1,end:17000,fps:30,bones:[upper],tracks:[{kind:'bone',target:upper.id,keys}]};
  const at=motionWindow(source);
  for(const start of [1,3201.5,16995]){
    const part=at(start,5,.5);
    assert.ok(part.tracks[0].keys.length<=4);
    assert.deepEqual(animationFrames(part,start,5,.5),animationFrames(source,start,5,.5));
  }
  for(const change of [{modifiers:{0:{cycle:true}}},{keys:keys.map(k=>({...k,channels:[0]}))}]){
    const track={...source.tracks[0],...change};
    assert.equal(motionWindow({...source,tracks:[track]})(50).tracks[0],track);
  }
});

test('dense motion windows retain tangent neighbors for auto curves and camera paths',async()=>{
  const {motionWindow}=await import('../public/paint-delivery-options.mjs');
  const keys=Array.from({length:8192},(_,i)=>({...key(i*2,i,0,0,0,0,0),curves:{0:{mode:'auto'}}}));
  const camera=Array.from({length:64},(_,i)=>key(i*2,i,0,2,0,0,0,0,1,0,35,2,0));
  const source={start:0,end:17000,fps:30,bones:[upper],tracks:[
    {kind:'bone',target:upper.id,keys},{kind:'camera',target:'view',path:true,keys:camera}
  ]};
  const at=motionWindow(source);
  for(const start of [0.5,40.5,124.5]){
    const part=at(start,5,.5);
    assert.ok(part.tracks.every(t=>t.keys.length<=6));
    assert.deepEqual(animationFrames(part,start,5,.5),animationFrames(source,start,5,.5));
  }
});

test('temporal exports reset on the first frame, seeks and camera cuts between steps',async()=>{
  const {resetExposure}=await import('../public/animation-session.mjs');
  const cuts=[{frame:5}];
  assert.equal(resetExposure(cuts,undefined,2,2),true);
  assert.equal(resetExposure(cuts,2,4,2),false);
  assert.equal(resetExposure(cuts,4,6,2),true);
  assert.equal(resetExposure(cuts,5,7,2),false);
  assert.equal(resetExposure(cuts,7,11,2),true);
  const a=[0,0,5,0,0,0,0,1,0,38,2,0];
  assert.equal(resetExposure([],1,2,1,a,[.02,...a.slice(1)]),false);
  assert.equal(resetExposure([],1,2,1,a,[20,...a.slice(1)]),true);
  assert.equal(resetExposure([],1,2,1,a,[...a.slice(0,11),1]),true);
});

test('reducing a sole influence leaves the rest in bind pose, including mirrored strokes',()=>{
  const a={...upper,weight:0,weights:{0:1}},b={...lower,object:'a',weight:0,weights:{1:1}};
  const others=Array.from({length:549},(_,i)=>({id:String(i),object:'a',weight:0,weights:{}}));
  const result=weightStroke([a,b,...others],a,{0:.65},true,{bone:b,edits:{1:.5}});
  assert.deepEqual(result[0].weights,{0:.65});
  assert.deepEqual(result[1].weights,{1:.5});
  assert.ok(result.slice(2).every((r,i)=>r.weights===others[i].weights));
  assert.deepEqual(a.weights,{0:1});
  const [zero]=weightStroke([upper,b],upper,{0:0},true);
  assert.equal(zero.weights[0],0);
});

test('binary delivery carries base64 triples over views and bounded blocks',async()=>{
  const {base64Blocks}=await import('../public/base64-blocks.mjs');
  const bytes=Uint8Array.from({length:600001},(_,i)=>i*7);
  const out=base64Blocks();
  for(let i=0;i<bytes.length;i+=5131)out.append(bytes.subarray(i,i+5131));
  assert.equal(out.finish().join(''),Buffer.from(bytes).toString('base64'));
});

test('rig binding splits sparse morphs and residual weights by primitive offset',()=>{
  const root=new T.Group();root.name='a';root.userData.modelingObject=0;
  for(let i=0;i<2;i++)root.add(new T.Mesh(new T.PlaneGeometry()));
  const {meshes}=bindData(root,{bones:[{...upper,weights:{4:.6},weightLocked:true}],
    shapes:[{id:'s',object:'a',deltas:{5:[1,2,3]}}]});
  assert.deepEqual(meshes[0].shapes[0].indices,[]);
  assert.deepEqual(meshes[1].shapes[0].indices,[1]);
  assert.deepEqual(meshes[1].weights[0],[['L',.6],[null,.4]]);
});

test('live FK overrides sample the same neighboring tracks as the full timeline',async()=>{
  const {previewTrack}=await import('../public/animation-keys.mjs');
  const {motionWindow}=await import('../public/paint-delivery-options.mjs');
  const track={kind:'bone',target:upper.id,keys:Array.from({length:8200},(_,i)=>key(i*2,i/100,0,0,0,0,0))};
  const override={kind:'bone',target:lower.id,keys:[key(27,0,0,0,0,0,30)]};
  const source={...clip,tracks:[track,{...override,keys:[key(27,0,0,0,0,0,0)]}]};
  assert.deepEqual(previewTrack(motionWindow(source),27,override),sampleAnimation({...source,tracks:[track,override]},27));
});

test('resident poses match the stateless sampler through seeks, FK drafts and layout changes',async()=>{
  const {liveMotion}=await import('../public/paint-delivery-options.mjs');
  const track={kind:'bone',target:upper.id,keys:Array.from({length:8200},(_,i)=>key(i+1,i/100,0,0,0,0,0))};
  const other={kind:'bone',target:lower.id,keys:[key(1,1,0,0,0,0,0)]};
  const source={...clip,end:8200,tracks:[track,other]};
  const live=liveMotion(source);
  for(const frame of [5,6,7,88,12]){
    const pose=sampleAnimation(source,frame);
    const override={...track,keys:[key(frame,1,0,0,0,30,0)]};
    assert.deepEqual(live.sample(frame,null,true),pose);
    assert.deepEqual(live.sample(frame,override),sampleAnimation({...source,tracks:[other,override]},frame));
    assert.deepEqual(live.sample(frame),pose);
  }
  live.close();live.close();
  assert.throws(()=>live.sample(1),/已关闭/);
});

test('sliding a baked window replaces whole tracks atomically and preserves rig and layout',async()=>{
  const {openMotionSampler}=await import('../public/uv-selection-geometry.mjs');
  const tracks=[upper,lower].map(b=>({kind:'bone',target:b.id,keys:[key(1,0,0,0,0,0,0)]}));
  const source={...clip,bones:[upper,{...lower,chain:undefined}],tracks};
  const sampler=openMotionSampler(source);
  try{
    const initial=sampler.sample(1);
    const next=tracks.map((t,i)=>({...t,keys:[key(6,i,1,0,0,0,0),key(9,i,2,0,0,0,20)]}));
    const invalid=[next[0],{...next[1],keys:next[1].keys.slice().reverse()}];
    assert.equal(sampler.slide(invalid,[0,1]),false);
    assert.deepEqual(sampler.sample(1),initial);
    assert.equal(sampler.slide(next,[0,1]),true);
    for(const frame of [6,7.25,9])assert.deepEqual(sampler.sample(frame),sampleAnimation({...source,tracks:next},frame));
    assert.equal(sampler.slide(tracks,[0,1]),true);
    assert.deepEqual(sampler.sample(1),initial);
  }finally{sampler.close();}
});

test('mirrored FK keys reflect the final pose for local, parent and rolled joint axes',()=>{
  for(const axis of [0,1,2]){
    const signs=[0,1,2].map(i=>i===axis?-1:1);
    const mirror=v=>v.map((x,i)=>x*signs[i]);
    for(const [local,other] of [[true,true],[false,true],[true,false]]){
      const a={...upper,head:[1,2,3],tail:[2,3,3],local,roll:45};
      const b={...a,id:'R',name:'Arm.R',head:mirror(a.head),tail:mirror(a.tail),local:other,roll:-10};
      const source={start:1,end:24,fps:24,bones:[a,b],tracks:[
        {kind:'bone',target:'L',keys:[key(1,1,2,3,30,40,50)]}
      ]};
      const mirrored=poseKeys(source,1,sampleAnimation(source,1),new Set(['L']),'mirror',axis);
      const [left,right]=sampleAnimation(mirrored,1);
      left.matrix.forEach((row,i)=>row.forEach((value,j)=>{
        near(right.matrix[i][j],value*signs[i]*(signs[j]??1));
      }));
    }
  }
});

test('camera cuts retain pose layout, implicit joints and drivers across forward and backward seeks',async()=>{
  const {liveMotion}=await import('../public/paint-delivery-options.mjs');
  const fk={kind:'bone',target:upper.id,keys:[key(1,1,0,0,0,0,0),key(20,2,0,1,30,0,0)]};
  const camera={kind:'camera',target:'view',aim:'a',keys:[key(1,2,0,3,0,0,0,0,1,0,45,2,0)]};
  const markers=[{name:'A',frame:4,camera:[5,0,3,0,0,0,0,1,0,35,2,0]},
    {name:'B',frame:12,camera:[6,0,1,0,0,0,0,1,0,40,2,1]}];
  const driver={sourceKind:'camera',source:'view',sourceIndex:0,expression:'x / 2',
    kind:'bone',target:upper.id,index:0,muted:false};
  const aim={...driver,sourceKind:'bone',source:upper.id,kind:'camera',target:'view'};
  for(const tracks of [[fk],[camera,fk],[{...camera,muted:true},fk],[{...fk,solo:true}]]){
    for(const drivers of [[],[driver],[aim]]){
      const source={...clip,tracks,markers,drivers};
      const live=liveMotion(source);
      try{
        for(const frame of [1,2,3.99,4,4.01,8.5,11.99,12,12.01,13,5,2,1,14,25,25,1,25])
          assert.deepEqual(live.sample(frame),sampleAnimation(source,frame));
        if(!drivers.length){
          const draft={...fk,keys:[key(8,0,0,1,0,45,0)]};
          const applied={...source,tracks:[...tracks.filter(t=>t.kind!=='bone'),draft]};
          for(const frame of [8,14,3,2])assert.deepEqual(live.sample(frame,draft),sampleAnimation(applied,frame));
        }
      }finally{live.close();}
    }
  }
});

test('indexed brush normalization preserves locked, default and new mirrored influences',async()=>{
  const {skinBrushInfluences}=await import('../public/uv-selection-geometry.mjs');
  const bones=[
    {id:'L',object:'body',weight:0,weights:{2:.2}},
    {id:'hold',object:'body',weightLocked:true,weight:.1,weights:{1:0}},
    {id:'R',object:'body',weight:0,weights:{1:.5,9:.5}},
    {id:'base',object:'body',weight:.3,weights:{0:0}},
    {id:'eye',object:'body',weight:0,weights:{1:.2}}
  ];
  const index=skinBrushInfluences(bones,3,'L');
  assert.deepEqual([...index(0)],[0,1,3]);
  assert.deepEqual([...index(1)],[0,1,2,3,4]);
  const mirror={bone:bones[2],edits:{0:.3,1:.7}};
  for(const edits of [{0:.5,1:.4},{1:0,2:1}]){
    const stroke=[bones,bones[0],edits,true,mirror];
    assert.deepEqual(weightStroke(...stroke,index),weightStroke(...stroke));
  }
  assert.deepEqual(bones[0].weights,{2:.2});
  assert.equal(skinBrushInfluences(bones,500000,'L'),null);
});

test('graph drags match authored curves for dense rows, constrained tracks and fractional windows',async()=>{
  const {animationCurves,graphTrackCurves}=await import('../public/paint-delivery-options.mjs');
  const rig={...clip,end:600,armatures:[{id:'rig',name:'Rig'}],bones:clip.bones.map(b=>({...b,armature:'rig'}))};
  const track={kind:'bone',target:'R',keys:Array.from({length:512},(_,i)=>key(i,-0,i/3,0,0,0,0))};
  const view=[-1.25,512.25];
  const compare=(t,axes=[1])=>{
    const full={...rig,tracks:[t]};
    assert.deepEqual(graphTrackCurves(rig,t,axes,851,view),animationCurves(full,axes,851,view));
  };
  compare(track);
  compare(track,[0]);
  compare(track,[0,1,2]);
  compare({...track,limits:[[-1,1],[-5,5],[-1,1]]});
  const replace=fields=>({...track,keys:track.keys.with(35,{...track.keys[35],...fields})});
  // Time offsets split one channel off the row. Include a sparse seed,
  // holes in the active lane and an axis with no samples at all.
  const sparse={...track,rest:[0,1,2,3,4,5],keys:track.keys.map((k,i)=>
    ({...k,channels:i%3?[0,1,3,4]:[0,2]}))};
  compare(sparse);compare(sparse,[5]);
  for(const channels of [[],[-1],[6],[2,1],[1,1],[1.5]]){
    assert.throws(()=>graphTrackCurves(rig,replace({channels}),[1],851,view),/动画/);
  }
  compare(replace({interpolation:'step',channels:[1]}));
  compare(replace({curves:{1:{mode:'bezier',right:[.25,8]}}}));
  compare({kind:'camera',target:'view',keys:track.keys.map(({frame:i})=>key(i,1,i/2,3,0,0,0,0,1,0,40,4,0))});
  for(const fields of [{frame:34},{values:[1,2]},{values:[1e7,0,0,0,0,0]},{extra:1}]){
    assert.throws(()=>graphTrackCurves(rig,replace(fields),[0],851,view),/动画/);
  }
  assert.throws(()=>graphTrackCurves(rig,track,[6],851,view),/曲线参数/);
  assert.throws(()=>graphTrackCurves(rig,track,[0],851,[2,1]),/曲线显示范围/);
  compare(track);
});

test('FBX node offsets survive multiple output blocks and large shared key times',async()=>{
  const {FBXLoader}=await import('three/addons/loaders/FBXLoader.js');
  // The Int64 time array exceeds a block, even before the key values.
  const end=16385;
  const keys=[key(1,0,0,0,0,0,0,1,1,1),key(end,4,0,0,0,0,0,1,1,1)];
  const file=await writeMotion({start:1,end,fps:24,tracks:[{kind:'object',target:'Carrier',keys}]},'fbx');
  const {animations}=new FBXLoader().parse(await file.arrayBuffer(),'');
  const {tracks}=animations[0];
  assert.deepEqual(tracks.map(t=>t.name),['Carrier.position','Carrier.quaternion','Carrier.scale']);
  for(const t of tracks){
    assert.equal(t.times.length,end);
    assert.equal(t.times.at(-1),Math.fround((end-1)/24));
  }
  assert.equal(tracks[0].values[8192*3],200);
  assert.equal(tracks[0].values.at(-3),400);
  assert.deepEqual([...tracks[2].values.slice(-3)],[1,1,1]);
});

test('isolated inspector tracks keep the bound rig and IK ancestors without sampling unrelated bones',()=>{
  const shape={id:'blink',object:'a',name:'Blink'};
  const rig={...clip,armatures:[{id:'rig',name:'Rig'}],shapes:[shape],
    bones:[upper,lower,{...upper,id:'other'}].map(b=>({...b,armature:'rig'}))};
  for(const track of [clip.tracks[0],
    {kind:'bone',target:'R',keys:[key(1,0,0,0,45,0,0),key(14,1,0,0,0,30,0)]},
    {kind:'shape',target:'blink',keys:[key(1,.5),key(8,.9)]}]){
    const one=authoredTrackClip(rig,track);
    assert.deepEqual(one.bones?.map(b=>b.id),track.kind==='shape'?undefined:['L','R']);
    const bound=row=>row.kind===track.kind&&row.target===track.target;
    const full={...rig,tracks:[track]};
    for(const frame of [1,3.5,25])
      assert.deepEqual(sampleAnimation(one,frame).find(bound),sampleAnimation(full,frame).find(bound));
  }
});

test('sparse graph sampling never changes the playback window',async()=>{
  const {openMotionSampler}=await import('../public/uv-selection-geometry.mjs');
  const track={kind:'bone',target:'R',keys:[1,10,20].map(n=>key(n,n*n,0,0,0,0,0))};
  const sampler=openMotionSampler({...clip,tracks:[track]});
  try{
    const read=rows=>sampler.curve(0,20,[1,20],rows);
    const dense=read(),rows=track.keys.with(1,{...track.keys[1],channels:[1]});
    assert.equal(dense[0][9],100);
    assert.equal(read(rows)[0][9],190);
    assert.equal(read(rows.slice(1)),null);
    assert.equal(read(rows.with(1,{...rows[1],channels:[]})),null);
    assert.equal(sampler.curve(6,20,[1,20],rows),null);
    assert.deepEqual(read(),dense);
  }finally{sampler?.close();}
});
