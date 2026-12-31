import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {readMotion,writeMotion} from '../public/animation-exchange.mjs';
import {sampleAnimation,applyProjectRender,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {skinBrushLinks} from '../public/uv-selection-geometry.mjs';
import {attachBindings,withSkin} from '../public/animation-skin.mjs';
import {drawPose} from '../public/animation-view.mjs';
import {waveform} from '../public/animation-audio.mjs';

const track=(kind,target,...data)=>({kind,target,keys:data.map((values,i)=>({frame:1+i*3,values,interpolation:'linear'}))});
const rig={
  start:1,end:4,fps:24,
  bones:[{id:'B',name:'扫描仪 · 骨骼',object:'Lidar',head:[0,0,0],tail:[1,0,0],weight:1,weights:{0:.5}}],
  shapes:[{id:'S',name:'Expand',object:'Lidar',deltas:{0:[2,0,0]}}],
  tracks:[track('bone','B',[0,0,0,0,0,0],[.4,.8,1,25,30,40]),track('shape','S',[0],[1])]
};

test('sparse sculpt precedes skinning and the bind mesh survives a failed draw',()=>{
  const root=new T.Group(),mesh=new T.Mesh(new T.BoxGeometry());
  root.add(mesh);mesh.userData.modelingObject=1;mesh.userData.modelingLabel='Lidar';
  const base=mesh.geometry,x=base.attributes.position.getX(0);
  const clip={...rig,tracks:[track('bone','B',[1,0,0,0,0,0]),track('shape','S',[1])]};
  const pose=attachBindings(sampleAnimation(clip,1),clip);
  assert.throws(()=>withSkin(root,pose,()=>{
    assert.equal(mesh.geometry.attributes.position.getX(0),x+2.5);
    throw Error('draw failed');
  }),/draw failed/);
  assert.equal(mesh.geometry,base);
  assert.equal(base.attributes.position.getX(0),x);
});

test('audio peaks cover all channels and the project round-trips sparse bindings',()=>{
  const peaks=waveform([[0,.2,.9,0],[.6,0,0,.5]],4,2);
  assert.deepEqual(peaks,[.6,.9]);
  const audio={name:'beat.wav',start:1,peaks,volume:1,duration:1,muted:false,id:'f'.repeat(64)};
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  applyProjectRender(paint,{op:'animation',clip:{...rig,audio}});
  const restored=restoreArchivedPaint(paint).animation;
  assert.deepEqual(restored.audio,audio);
  assert.deepEqual(restored.bones[0].weights,rig.bones[0].weights);
  assert.deepEqual(restored.shapes,rig.shapes);
});

for(const type of ['fbx','gltf'])test(type+' baked motion preserves units, axes and matching tracks',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  const obj=track('object','Lidar',[0,0,0,0,0,0,1,1,1],[.1,.4,1,35,20,42,1,2,3]);
  const clip={...rig,tracks:[...rig.tracks,obj]};
  const file=new File([await writeMotion(clip,type)],'motion.'+type);
  const s={clip,frame:1,entries:k=>k==='object'?[['Lidar','激光扫描仪']]:[['B',rig.bones[0].name]]};
  const {patch}=await readMotion([file],s);
  assert.equal(patch.tracks.length,3);
  for(const original of clip.tracks){
    const after=patch.tracks.find(v=>v.target===original.target);
    if(original.kind==='shape'){assert.deepEqual(after,original);continue;}
    assert.equal(after.keys.length,4);
    for(let frame=1;frame<=4;frame++){
      const expected=sampleAnimation(clip,frame).find(p=>p.target===original.target);
      after.keys[frame-1].values.forEach((v,i)=>assert(Math.abs(v-expected.values[i])<1e-4,frame+' '+v+' '+expected.values[i]));
    }
  }
  obj.locked=true;
  const locked=await readMotion([file],s);
  assert.equal(locked.patch.tracks.find(v=>v.target==='Lidar'),obj);
});

for(const type of ['fbx','gltf'])test(type+' motion returns to the local axes of a rolled child bone',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  const root={...rig.bones[0],id:'base',name:'Base',head:[1,1,0],tail:[2,1,0]};
  const child={...rig.bones[0],parent:'base',head:root.tail,tail:[3,1,0],local:true,roll:30};
  const clip={...rig,bones:[root,child],tracks:[
    track('bone','base',[0,0,0,0,0,0],[1,2,-1,32,24,12]),
    track('bone','B',[1,0,0,10,20,30],[.2,.4,1,25,30,40])
  ]};
  const file=new File([await writeMotion(clip,type)],'motion.'+type);
  const state={clip,frame:1,entries:k=>k==='object'?[]:clip.bones.map(b=>[b.id,b.name])};
  const {patch}=await readMotion([file],state);
  for(let frame=1;frame<=4;frame++){
    const original=sampleAnimation(clip,frame),imported=sampleAnimation({...clip,...patch},frame);
    for(const {target,matrix} of original){
      const actual=imported.find(p=>p.target===target).matrix.flat();
      matrix.flat().forEach((x,i)=>assert.ok(Math.abs(x-actual[i])<1e-5,frame+' '+target+' '+x+' != '+actual[i]));
    }
  }
});

for(const type of ['fbx','gltf'])test(type+' animation replacement preserves the destination object hierarchy',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  const move=x=>[x,0,0,0,0,0,1,1,1];
  const clip={start:1,end:4,fps:24,tracks:[track('object','Carrier',move(0),move(10)),
    {...track('object','Arm',move(2),move(2)),parent:'Carrier'}]};
  const file=new File([await writeMotion(clip,type)],'motion.'+type);
  const state={clip,frame:1,entries:k=>k==='object'?[['Carrier','Carrier'],['Arm','Arm']]:[]};
  const {patch}=await readMotion([file],state);
  const root=new T.Group(),carrier=new T.Group(),arm=new T.Group();
  for(const [node,label] of [[carrier,'Carrier'],[arm,'Arm']]){
    node.userData.modelingObject=1;node.userData.modelingLabel=label;root.add(node);
  }
  const position=c=>drawPose(root,new Map(),new T.Box3(),sampleAnimation(c,4),()=>arm.getWorldPosition(new T.Vector3()).x);
  assert.equal(position(clip),12);
  assert.equal(position({...clip,...patch}),12);
});

for(const type of ['fbx','gltf'])test(type+' preserves subframe rotations across the middle Euler axis boundary',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  for(const arc of [[70,110],[-70,-110],[70,90,110],[-70,-90,-110]]){
    const move=(y,scale=[])=>[0,0,0,23,y,-11,...scale];
    const clip={...rig,end:arc.length,tracks:[
      track('bone','B',...arc.map(y=>move(y))),
      track('object','Lidar',...arc.map(y=>move(y,[1,1,1])))
    ]};
    for(const t of clip.tracks)t.keys.forEach((key,i)=>key.frame=i+1);
    const file=new File([await writeMotion(clip,type)],'motion.'+type);
    const state={clip,frame:1,entries:k=>k==='object'?[['Lidar','Lidar']]:[['B',rig.bones[0].name]]};
    const {patch}=await readMotion([file],state);
    assert.equal(patch.tracks.length,2);
    for(let i=1;i<arc.length;i++){
      for(const {values} of sampleAnimation({...clip,...patch},i+.5)){
        const mid=(arc[i-1]+arc[i])/2;
        assert.ok(Math.hypot(values[3]-23,values[4]-mid,values[5]+11)<1e-3,JSON.stringify(values));
      }
    }
  }
});

test('split mesh skinning shares key enumeration only within one draw',()=>{
  const root=new T.Group(),reads=[0,0];
  for(let i=0;i<2;i++){
    const mesh=new T.Mesh(new T.BoxGeometry());
    mesh.userData.modelingId=i;mesh.name='Lidar';root.add(mesh);
  }
  const observe=(map,i)=>new Proxy(map,{ownKeys(object){reads[i]++;return Reflect.ownKeys(object);}});
  const weights=observe({0:0,24:.5},0),deltas=observe({24:[1,0,0]},1);
  const pose=()=>[
    {kind:'bone',binding:{object:'Lidar',weight:1,weights},matrix:[[1,0,0,2],[0,1,0,0],[0,0,1,0]]},
    {kind:'shape',binding:{object:'Lidar',deltas},values:[1]}
  ];
  const positions=()=>root.children.map(m=>m.geometry.attributes.position.getX(0));
  const [a,b]=positions();
  assert.deepEqual(withSkin(root,pose(),positions),[a,b+2]);
  assert.deepEqual(reads,[1,1]);
  delete weights[24];deltas[0]=[.5,0,0];
  assert.deepEqual(withSkin(root,pose(),positions),[a+.5,b+3]);
  assert.deepEqual(reads,[2,2]);
  assert.deepEqual(positions(),[a,b]);
});

test('animation brushes follow split seams in insertion order without merging nearby surfaces',()=>{
  const part=(xyz,index)=>{
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.BufferAttribute(Float64Array.from(xyz),3));
    if(index)g.setIndex(index);
    return new T.Mesh(g);
  };
  const a=part([0,0,0, 1,0,0, 0,1,0, -0,0,0],[0,2,1, 1,2,3, 0,2,1]);
  const b=part([0,0,0, 0,0,1e-9, 2,0,0]);
  const xyz=Float64Array.from([...a.geometry.attributes.position.array,...b.geometry.attributes.position.array]);
  const links=skinBrushLinks(xyz,[a,b]);
  const row=i=>{
    const start=7+links[i];
    return [...links.subarray(start+1,start+1+links[start])];
  };
  assert.deepEqual(row(0),[3,2,1,4]);
  assert.deepEqual(row(3),[0,1,2]);
  assert.deepEqual(row(4),[0,5,6]);
  assert.deepEqual(row(5),[4,6]);
  a.geometry.setIndex([0,1,4]);
  assert.throws(()=>skinBrushLinks(xyz,[a,b]),/蒙皮权重或网格数据无效/);
});
