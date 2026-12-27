// A GLB update uses Rust deflate, a subsequent editor move uses node:zlib.
// Restoring the same UVs must restore every original material byte as well.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inflateSync,deflateSync} from 'node:zlib';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {readUVLayout} from '../mesh-uv.mjs';

await using tmp=await createTestRun('m01-uv-roundtrip-');
const original=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {preparePaintGeometry}=await import('../project-model.mjs');
const {livePaintInput,verifyPaint}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
const file=unpack(await fs.readFile(original.source.reviewSource));
const {material}=original.source,{layout}=readUVLayout(file,material);
const input=path.join(tmp.path,'reduced.glb'),out=writer(file.doc,file.bin);
for(const {primitives} of file.doc.meshes)for(const p of primitives){
  if(file.doc.materials[p.material].name!==material)continue;
  const attrs=p.attributes;
  attrs.TEXCOORD_0=out.attribute(rows(file,attrs.TEXCOORD_0,'VEC2')
    .flatMap(([u,v])=>[u*.6,v*.6]),'VEC2',5126);
}
await fs.writeFile(input,out.finish());
const send=async mode=>updateProjectGlb(original,original.revision,input,
  await fs.mkdtemp(path.join(tmp.path,'update-')),undefined,undefined,mode);
const render=async doc=>{
  const {source,surfaceSources}=await preparePaintGeometry(doc);
  return livePaint({...livePaintInput(doc,{revision:doc.revision,resolution:512,format:'pbr8'}),source,surfaceSources});
};
try{
  const before=await render(original);
  const reduced=await send((await send('preview')).token);
  assert.equal(reduced.paint.uvTransfers.filter(change=>change.material===material).length,1);
  const changes=layout.map(({node,primitive,vertices})=>({
    node,primitive,points:vertices.map(([u,v],i)=>[i,u,v])
  }));
  await editProjectMesh(reduced,{revision:reduced.revision,operation:{type:'uvEdit',material,keepPaint:true,changes}});
  const restored=read(original.id);
  await verifyPaint(restored);
  assert.deepEqual(restored.paint.uvTransfers,original.paint.uvTransfers);
  assert.deepEqual(restored.paint.layers,original.paint.layers);
  assert.ok((await render(restored)).equals(before));
  // Recreate older stored records, including compressor differences.
  // The renderer should honor them without rewriting the saved history.
  const old=reduced.paint.uvTransfers.find(r=>r.material===material);
  const pack=bytes=>deflateSync(inflateSync(Buffer.from(bytes,'base64'))).toString('base64');
  const reverted={...old,from:pack(old.to),to:pack(old.from)};
  const legacy=structuredClone(restored);
  legacy.paint.uvTransfers=[old,reverted];
  const t=performance.now(),frame=await render(legacy);
  const ms=Math.round(performance.now()-t);
  let diff=0,max=0;
  assert.equal(frame.length,before.length);
  for(let i=0;i<frame.length;i++)if(frame[i]!==before[i]){
    diff++;max=Math.max(max,Math.abs(frame[i]-before[i]));
  }
  console.log('M-01 legacy UV round trip',{ms,diff,max});
  assert.equal(diff,0);
  assert.equal(legacy.paint.uvTransfers.length,2);
  legacy.paint.uvTransfers=[{...old,to:old.from}];
  assert.ok((await render(legacy)).equals(before));
  // A saved A → B → C chain can use different writers for B.
  const middle=inflateSync(Buffer.from(old.from,'base64'));
  for(let i=0;i<middle.length;i+=4)middle.writeFloatLE(middle.readFloatLE(i)*.35,i);
  const codec=level=>deflateSync(middle,{level}).toString('base64');
  const chain=structuredClone(reduced);
  chain.paint.uvTransfers=[{...old,to:codec(1)},{...structuredClone(old),from:codec(9)}];
  assert.notEqual(chain.paint.uvTransfers[0].to,chain.paint.uvTransfers[1].from);
  const expected=await render(reduced),actual=await render(chain);
  let changed=0;
  assert.equal(actual.length,expected.length);
  for(let i=0;i<actual.length;i++)if(actual[i]!==expected[i])changed++;
  console.log('M-01 legacy chained UV remap',{changed});
  assert.equal(changed,0);
  // The decals added halfway through the rework belong to B, not A.
  const edited=structuredClone(chain);
  edited.paint.uvTransfers[0].layers.find(l=>l.mask).mask=null;
  const sameCodec=structuredClone(edited);
  sameCodec.paint.uvTransfers[1].from=sameCodec.paint.uvTransfers[0].to;
  const editedFrame=await render(edited);
  assert.ok(!editedFrame.equals(expected));
  assert.ok(editedFrame.equals(await render(sameCodec)));
  travel(restored.id,restored.revision,'undo');
  assert.deepEqual(read(original.id).paint,reduced.paint);
  console.log('PASS M-01 GLB → local UV edit: exact round trip, undo, '+before.length+' PBR preview bytes unchanged');
}finally{stopMeshWorker();stopLivePaint();}
