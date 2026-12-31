import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {applyProjectRender,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {bindData} from '../public/animation-rig-data.mjs';
import {writeMotion} from '../public/animation-exchange.mjs';

const key=(frame,...values)=>({frame,values,interpolation:'linear'});
const motion={
  start:1,end:7,fps:10,
  bones:[{id:'root',name:'Root',object:'Box',head:[1,0,0],tail:[1,0,1],weight:1}],
  shapes:[{id:'s',name:'Shape',object:'Box',deltas:{0:[.1,0,0]}}],
  tracks:[
    {kind:'bone',target:'root',keys:[key(1,0,0,0,0,0,0),key(7,6,0,0,0,0,0)]},
    {kind:'shape',target:'s',keys:[key(1,0),key(7,1)]}
  ]
};
const clips=[{name:'后退',start:5,end:7},{name:'Walk',start:1,end:4}];
const store=ranges=>{
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:[]};
  applyProjectRender(paint,{op:'animation',clip:{...motion,clips:ranges}});
  return restoreArchivedPaint(paint).animation;
};

test('named ranges round trip and reject duplicate, empty and invalid entries',()=>{
  assert.deepEqual(store(clips).clips,clips);
  assert.equal(store([]).clips,undefined);
  for(const patch of [{name:'  '},{name:' Walk '},{start:0},{end:8},{start:7,end:6},{start:1.5}]){
    assert.throws(()=>store([{...clips[0],...patch},clips[1]]));
  }
});

test('glTF ranges share one skin and have independent local clocks, poses and morphs',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  const mesh=new T.Mesh(new T.BoxGeometry());mesh.name='Box';mesh.userData.modelingObject=0;
  const clip=store(clips),file=await writeMotion(clip,'gltf',bindData(mesh,clip));
  const model=JSON.parse(await file.text());
  assert.equal(model.skins.length,1);assert.equal(model.meshes.length,1);
  assert.equal(model.skins[0].joints.length,1);
  const {animations}=await new GLTFLoader().parseAsync(await file.arrayBuffer(),'');
  assert.deepEqual(animations.map(a=>a.name),['后退','Walk']);
  for(const [i,a] of animations.entries()){
    const range=clips[i],position=a.tracks.find(t=>t.name==='Root.position');
    assert.equal(position.times[0],0);
    assert.ok(Math.abs(a.duration-(range.end-range.start)/10)<1e-6);
    assert.equal(position.values[0],range.start);
    assert.equal(position.values.at(-3),range.end);
    const weights=a.tracks.find(t=>t.name.endsWith('.morphTargetInfluences'));
    assert.ok(Math.abs(weights.values[0]-(range.start-1)/6)<1e-6);
    assert.ok(Math.abs(weights.values.at(-1)-(range.end-1)/6)<1e-6);
  }
});

test('motion-only exports preserve Motion by default and handle 381 named ranges',async()=>{
  const legacy=JSON.parse(await (await writeMotion(motion,'gltf')).text());
  assert.deepEqual(legacy.animations.map(a=>a.name),['Motion']);
  const ranges=Array.from({length:381},(_,i)=>({name:'Move_'+i,start:1+i*3,end:3+i*3}));
  const file=await writeMotion({...motion,end:ranges.at(-1).end,clips:ranges},'gltf');
  const result=JSON.parse(await file.text());
  assert.deepEqual(result.animations.map(a=>a.name),ranges.map(c=>c.name));
  assert.equal(result.nodes.length,1);
  assert.ok(result.animations.every(a=>a.channels.length===2&&a.samplers.length===2&&a.channels[0].sampler===0));
});

test('baked local joints follow the solved pose across export batch boundaries',async t=>{
  if(!globalThis.ProgressEvent){
    globalThis.ProgressEvent=class extends Event {};
    t.after(()=>delete globalThis.ProgressEvent);
  }
  const {animationFrames}=await import('../public/paint-delivery-options.mjs');
  const clip={start:1,end:130,fps:30,bones:[motion.bones[0],
    {...motion.bones[0],id:'child',name:'Child',parent:'root',head:[1,0,1],tail:[1,0,2]}],
    tracks:['root','child'].map((target,i)=>({kind:'bone',target,keys:[
      key(1,0,0,0,0,0,0), key(65,1,2,3,25,180,10+i*60),key(130,0,0,0,10,300,120)]}))};
  const file=await writeMotion(clip,'gltf');
  const {animations:[a]}=await new GLTFLoader().parseAsync(await file.arrayBuffer(),'');
  const rotations=a.tracks.find(t=>t.name==='Child.quaternion').values;
  const positions=a.tracks.find(t=>t.name==='Child.position').values;
  const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/2);
  for(const frame of [1,63,64,65,66,128,129,130]){
    const [p,c]=animationFrames(clip,frame,1)[0].map(t=>new T.Matrix4().set(...t.matrix.flat(),0,0,0,1));
    const local=p.invert().multiply(c),head=new T.Vector3(1,0,1);
    const expected=head.clone().applyMatrix4(local).sub(head).applyQuaternion(q.clone().invert());
    const rot=new T.Quaternion().setFromRotationMatrix(local).premultiply(q.clone().invert()).multiply(q);
    assert.ok(expected.distanceTo(new T.Vector3().fromArray(positions,3*(frame-1)))<1e-5);
    const actual=new T.Quaternion().fromArray(rotations,4*(frame-1));
    assert.ok(Math.abs(rot.dot(actual))>.999999);
    if(frame>1)assert.ok(actual.dot(new T.Quaternion().fromArray(rotations,4*(frame-2)))>=0);
  }
});

test('split primitives share only matching morph columns, including muted channels and fresh clip clocks',async()=>{
  const root=new T.Group();
  const clip={start:1,end:140,fps:30,tracks:[],shapes:[],clips:[
    {name:'Second',start:71,end:140},{name:'First',start:1,end:70},{name:'Short',start:65,end:66}
  ]};
  for(const object of ['Left','Right']){
    const group=new T.Group();group.name=object;group.userData.modelingObject=object;
    group.add(new T.Mesh(new T.PlaneGeometry()),new T.Mesh(new T.PlaneGeometry()));root.add(group);
    for(let i=0;i<2;i++){
      const id=object+i,muted=object==='Left'?i===1:i===0;
      clip.shapes.push({id,name:id,object,deltas:{0:[.1,0,0],4:[.1,0,0]}});
      clip.tracks.push({kind:'shape',target:id,muted,keys:[key(1,0),key(140,1)]});
    }
  }
  const file=await writeMotion(clip,'gltf',bindData(root,clip));
  const model=JSON.parse(await file.text());
  const buffer=Buffer.from(model.buffers[0].uri.split(',')[1],'base64');
  for(const [i,animation] of model.animations.entries()){
    const {start,end}=clip.clips[i];
    assert.equal(animation.channels.length,4);
    for(const {target,sampler} of animation.channels){
      const output=model.accessors[animation.samplers[sampler].output];
      assert.equal(output.count,(end-start+1)*2);
      const at=model.bufferViews[output.bufferView].byteOffset;
      const active=model.nodes[target.node].name==='Left'?0:1;
      for(let k=0;k<=end-start;k++){
        assert.equal(buffer.readFloatLE(at+8*k+4*active),Math.fround((start+k-1)/139));
        assert.equal(buffer.readFloatLE(at+8*k+4*(1-active)),0);
      }
    }
  }

  const {FBXLoader}=await import('three/addons/loaders/FBXLoader.js');
  const fbx=await writeMotion(clip,'fbx',bindData(root,clip));
  const [animation]=new FBXLoader().parse(await fbx.arrayBuffer(),'').animations;
  assert.equal(animation.tracks.length,8);
  for(const {name,values} of animation.tracks){
    const active=name.startsWith('Left')?name.endsWith('[0]'):name.endsWith('[1]');
    assert.equal(values.length,clip.end);
    for(const k of [0,63,64,65,127,128,139])assert.ok(Math.abs(values[k]-(active?k/139:0))<1e-7);
  }
});
