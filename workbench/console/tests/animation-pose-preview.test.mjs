import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPose,capturePose,poseKeys} from '../public/animation-edit.mjs';
import {createSession} from '../public/animation-session.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const base={id:'root',name:'Root',object:'body',head:[0,0,0],tail:[0,0,1],weight:0};
const arm={...base,id:'arm',name:'Arm',head:base.tail,tail:[1,0,1],parent:'root',chain:2,pole:[0,1,0]};
const source={start:1,end:17000,fps:24,bones:[base,arm],tracks:[
  {kind:'bone',target:'arm',keys:Array.from({length:8192},(_,i)=>key(2*i+1,0,0,0,i%60,20,0))},
  {kind:'bone',target:'root',locked:true,keys:[key(1,0,0,0,0,0,0)]},
  {kind:'camera',target:'view',keys:[key(1,0,1,3,0,0,0,0,1,0,40,2,0)]}
]};

test('pose previews respect locks and clear on exit, seek and project revision',async t=>{
  let detach; t.after(()=>detach?.());
  for(const [name,value] of Object.entries({window:new EventTarget(),document:{hidden:false},
    cancelAnimationFrame(){},requestAnimationFrame(){return 1;}})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
    t.after(()=>previous?Object.defineProperty(globalThis,name,previous):delete globalThis[name]);
  }
  let notify,displayed;
  const errors=[],clip=structuredClone(source);
  const project={document:{id:'rig',revision:1,paint:{animation:clip}},
    scene:{sceneItems:[{label:'body'}]},subscribe(fn){notify=fn;return ()=>{};}};
  const view={animationFrame(pose){displayed=pose;},setAnimationPaint(){}};
  const session=createSession(project,()=>view,e=>errors.push(e));
  detach=session.attach(()=>{});
  await Promise.resolve();
  const asset={name:'Bend',joints:{arm:{fk:[0,0,0,20,10,0],ik:[1,0,1],blend:.4}}};
  session.seek(1234);
  const original=displayed;
  session.previewPose(asset);
  assert.equal(session.posePreview,asset);
  assert.deepEqual(displayed,sampleAnimation(applyPose(clip,1234,asset),1234));
  const preview=displayed;
  session.previewPose(capturePose(clip,1234,displayed,'Locked'));
  assert.match(errors.pop().message,/解锁/);
  assert.deepEqual(displayed,preview);
  session.previewPose(null);
  assert.deepEqual(displayed,original);
  session.previewPose(asset);
  session.seek(3457);
  assert.equal(session.posePreview,null);
  assert.deepEqual(displayed,sampleAnimation(clip,3457));
  session.previewPose(asset);
  project.document={...project.document,revision:2};
  notify({kind:'project'});
  assert.equal(session.posePreview,null);
  assert.deepEqual(displayed,sampleAnimation(clip,3457));
  assert.deepEqual(clip,source);
  assert.deepEqual(errors,[]);
});

test('pose actions keep FK and IK distinct and preserve the first matching sample',()=>{
  const rows=[{kind:'ik',target:'arm',values:[0,1,1]},
    {kind:'bone',target:'arm',values:[0,0,0,0,30,0]},
    {kind:'bone',target:'arm',values:[0,0,0,0,60,0]}];
  const clip={...source,tracks:[]};
  const pose=capturePose(clip,4,rows,'Bend');
  assert.deepEqual(pose.joints.arm.fk,rows[1].values);
  assert.deepEqual(pose.joints.arm.ik,rows[0].values);
  const edited=poseKeys(clip,4,rows,new Set(['arm']),'key');
  assert.deepEqual(edited.tracks.map(t=>t.keys[0].values),[rows[1].values,rows[0].values]);
});

test('existing-joint pose edits round-trip through checked patches without changing the rig',async()=>{
  const {animationCommand}=await import('../public/animation-keys.mjs');
  const {applyProjectRender,applyCheckedTrackPatch}=await import('../public/paint-delivery-options.mjs');
  const part={...key(4,1,2,3,4,5,6),channels:[0,2],curves:{0:{mode:'auto'}}};
  const clip={...source,tracks:[{...source.tracks[0],keys:[part,key(9,6,5,4,3,2,1)]},...source.tracks.slice(1)]};
  const asset={name:'Axis',joints:{arm:{fk:[0,0,0,0,10,0]}}};
  for(const f of [1,4,7,9,10]){
    const next=applyPose(clip,f,asset),command=animationCommand(clip,next);
    assert.equal(command.op,'animationPatch');
    const checked={animation:clip},full={animation:clip};
    assert.equal(applyCheckedTrackPatch(checked,command),true);
    applyProjectRender(full,{op:'animation',clip:next});
    assert.deepEqual(checked.animation.tracks[0],full.animation.tracks[0]);
    assert.equal(checked.animation.bones,clip.bones);
    assert.equal(checked.animation.tracks[1],clip.tracks[1]);
  }
  const mix={joints:{arm:{...asset.joints.arm,blend:.2}}};
  const add={joints:{arm:{...asset.joints.arm,ik:[1,0,0]}}};
  for(const pose of [mix,add])assert.equal(animationCommand(clip,applyPose(clip,4,pose)).op,'animation');
  assert.deepEqual(clip.tracks[0].keys[0].channels,[0,2]);
});
