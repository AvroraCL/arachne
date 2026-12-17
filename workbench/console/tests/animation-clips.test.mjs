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
