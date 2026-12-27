// A Blender export may change vertex numbers without changing a single
// painted corner. Verify both sparse deformation data and primitive offsets.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {transferReport} from '../public/model-transfer-report.mjs';

await using tmp=await createTestRun('m01-animation-transfer-');
const sample=await openM01Fixture(tmp.path);
const {read,travel,forkProject}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {runPaintCommands,verifyPaint}=await import('../paint.mjs');
const clip={start:1,end:4,fps:24,
  bones:[
    {id:'B',name:'Hatch',object:'Service',head:[0,0,0],tail:[1,0,0],weight:1,weights:{0:0,1:.45,215:.25,216:.7}},
    {id:'C',name:'Frame',object:'Spine',head:[0,0,0],tail:[0,1,0],weight:.5,
      bindings:{Service:{weight:0,weights:{1:.25,216:.6}}}},
  ],
  shapes:[{id:'S',name:'Expand',object:'Service',deltas:{0:[2,0,0],1:[1,0,1]}}],
  tracks:[{kind:'shape',target:'S',keys:[{frame:1,values:[1],interpolation:'linear'}]}]};
const rig=await runPaintCommands(sample,{revision:sample.revision,operations:[{op:'animation',clip}]});
const input=path.join(tmp.path,'new.glb');
const original=await fs.readFile(rig.source.reviewSource);
const send=async(current,mode)=>updateProjectGlb(current,current.revision,input,
  await fs.mkdtemp(path.join(tmp.path,'update-')),undefined,undefined,mode);
async function write(edit){
  const m=unpack(original),p=m.doc.meshes[3].primitives[0],out=writer(m.doc,m.bin);
  const {count}=m.doc.accessors[p.attributes.POSITION];
  assert.equal(count,216);
  for(const [key,index] of Object.entries(p.attributes)){
    const {type}=m.doc.accessors[index],data=rows(m,index,type);
    if(edit==='split')data.push(data[1]);
    else data.reverse();
    if(edit==='ambiguous'&&key==='POSITION')data[count-1][0]+=.01;
    p.attributes[key]=out.attribute(data.flat(),type,5126);
  }
  const indices=rows(m,p.indices,'SCALAR',true);
  if(edit==='split')indices[indices.indexOf(1)]=count;
  else for(let i=0;i<indices.length;i++)indices[i]=count-1-indices[i];
  p.indices=out.attribute(indices,'SCALAR',5125);
  await fs.writeFile(input,out.finish());
}
async function transfer(current,materials=8){
  const {token,summary,remappedObjects,vertexRemap}=await send(current,'preview');
  assert.deepEqual(read(current.id),current);
  assert.equal(remappedObjects,1);
  assert.equal(vertexRemap,undefined);
  assert.equal(summary.length,materials);
  assert.ok(summary.every(row=>!row.missed&&!row.removed));
  assert.match(transferReport(summary,{},false,{},undefined,remappedObjects),/1 个物体的动画顶点绑定/);
  const next=await send(current,token);
  await verifyPaint(next);
  assert.deepEqual(next.paint.animation.tracks,current.paint.animation.tracks);
  assert.deepEqual(next.paint.layers,current.paint.layers);
  return next;
}
await write('ambiguous');
await assert.rejects(send(rig,'preview'),/Service.*顶点顺序.*骨骼/);
assert.deepEqual(read(rig.id),rig);
await write('reverse');
await assert.rejects(send(rig),/索引/);
// Artists can rig an object before painting the first texture. No dummy
// layer should be necessary, but an entirely empty migration stays blocked.
const bare=await forkProject(sample.id,{...sample,paint:{...sample.paint,layers:[],textureSets:{}}},
  'M-01 before painting',{copyPaintAssets:true});
await assert.rejects(send(bare,'preview'),/需要有图层/);
const bareRig=await runPaintCommands(bare,{revision:bare.revision,operations:[{op:'animation',clip}]});
const animated=await transfer(bareRig,0);
await verifyPaint(animated);
const reversed=await transfer(rig);
const a=reversed.paint.animation;
assert.deepEqual(animated.paint.animation,a);
assert.deepEqual(a.bones[0].weights,{215:0,214:.45,0:.25,216:.7});
assert.deepEqual(a.bones[1].bindings.Service.weights,{214:.25,216:.6});
assert.deepEqual(a.shapes[0].deltas,{215:[2,0,0],214:[1,0,1]});
travel(reversed.id,reversed.revision,'undo');
const restored=read(rig.id);
assert.deepEqual(restored.source,rig.source);
assert.deepEqual(restored.paint,rig.paint);
await write('split');
const split=await transfer(restored);
const b=split.paint.animation;
assert.deepEqual(b.bones[0].weights,{0:0,1:.45,215:.25,216:.45,217:.7});
assert.deepEqual(b.bones[1].bindings.Service.weights,{1:.25,216:.25,217:.6});
assert.deepEqual(b.shapes[0].deltas,{0:[2,0,0],1:[1,0,1],216:[1,0,1]});
const reopened=await reopenTransfer(split,tmp.path);
assert.deepEqual(reopened.paint.animation,b);
await fs.writeFile(input,original);
for(const [edit,reason] of [
  [clip=>clip.bones[0].weights[216]=.450001,/骨骼权重不同/],
  [clip=>delete clip.bones[1].bindings.Service.weights[1],/骨骼权重不同/],
  [clip=>clip.shapes[0].deltas[1][0]+=.000001,/形态偏移不同/],
  [clip=>{
    delete clip.shapes[0].deltas[1];delete clip.bones[0].weights[1];delete clip.bones[1].bindings.Service.weights[1];
  },/绑定顶点与未绑定顶点/],
]){
  const changed=structuredClone(reopened.paint.animation);
  edit(changed);
  const copy=await forkProject(reopened.id,reopened,'M-01 weld conflict',{copyPaintAssets:true});
  const conflict=await runPaintCommands(copy,{revision:copy.revision,operations:[{op:'animation',clip:changed}]});
  await assert.rejects(send(conflict,'preview'),e=>e.message.includes('Service')&&reason.test(e.message));
  assert.deepEqual(read(conflict.id),conflict);
}
const welded=await transfer(reopened);
assert.deepEqual(welded.paint.animation,rig.paint.animation);
travel(welded.id,welded.revision,'undo');
assert.deepEqual(read(welded.id).paint.animation,b);
console.log('PASS M-01 sparse bone/shape transfer, cross-object bindings, zeroes, permutation, split, material offsets, welds, conflicts, undo and reopen');
