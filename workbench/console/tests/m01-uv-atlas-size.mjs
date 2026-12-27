// Exercise the actual project transaction and paint transfer, not only the atlas worker.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {inflateSync} from 'node:zlib';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-atlas-size-');
const {id,revision,source:{material}}=await openM01Fixture(tmp.path);
const {read,commit,travel}=await import('../store.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {unpack}=await import('../mesh-glb.mjs');
const {readUVLayout}=await import('../mesh-uv.mjs');
async function parts(doc){
  const file=unpack(await fs.readFile(doc.source.reviewSource));
  return readUVLayout(file,material).layout;
}
async function corners(doc){
  const layout=await parts(doc);
  return layout.flatMap(part=>part.corners.flatMap(i=>part.vertices[i]));
}
function gap(uv){return uv.reduce((r,n)=>Math.min(r,n,1-n),1)*8192;}
function verify(bytes,uv){
  const binary=inflateSync(Buffer.from(bytes,'base64'));
  assert.equal(binary.length,uv.length*4);
  for(let i=0;i<uv.length;i++)assert.equal(binary.readFloatLE(i*4),uv[i]);
}

try{
  commit(id,revision,doc=>{
    doc.paint.textureLayout??={};
    doc.paint.textureLayout[material]={size:8192,tiles:[{number:1012,size:2048,color:'#ab455a'}]};
    return doc;
  },'8K UV test');
  const original=read(id),src=await corners(original);
  const operation={type:'uvAtlas',method:'pack',material,rotate:true,margin:8};
  const preview=op=>editProjectMesh(original,{operation:op,revision:original.revision,preview:true});
  const legacy=await preview(operation);
  assert.equal(gap(legacy.coords.flat(2)),16);
  operation.size=[8192,8192];
  const plan=await preview(operation);
  assert.equal(gap(plan.coords.flat(2)),8);
  assert.equal(read(id).revision,original.revision);
  await editProjectMesh(original,{operation,revision:original.revision});
  const saved=read(id),dst=await corners(saved);
  assert.deepEqual(dst,plan.coords.flat(2).map(Math.fround));
  assert.deepEqual(saved.paint.layers,original.paint.layers);
  const layout=saved.paint.uvTransfers.findLast(x=>x.material===material);
  assert.ok(layout.layers.some(l=>l.mask&&l.id===original.paint.layers.find(x=>x.name.includes('M-01')).id));
  verify(layout.from,src);verify(layout.to,dst);
  travel(id,saved.revision,'undo');
  assert.deepEqual(await corners(read(id)),src);
  console.log('PASS M-01 8K atlas, 8px margin,',dst.length/2,'corner transfers, lettering mask, undo');
  const before=read(id),[part]=await parts(before);
  const changes=[{node:part.node,primitive:part.primitive,points:part.vertices.map(([u,v],i)=>[i,u+1,v-1])}];
  await editProjectMesh(before,{operation:{type:'uvEdit',material,udim:true,changes},revision:before.revision});
  const moved=read(id),mixed=await parts(moved);
  const {uvTopology}=await import('../public/uv-topology.mjs');
  const {atlasTiles}=await import('../public/uv-atlas-tiles.mjs');
  const {textureLayout,tileSize}=await import('../public/texture-layout.mjs');
  const scope=atlasTiles(uvTopology(mixed))();
  assert.deepEqual(scope.options,[1001,1012]);
  const tile=1012,side=tileSize(textureLayout(moved,material),tile);
  const local={...operation,size:[side,side],compact:true,tile,selection:scope.select(tile)};
  const apply=op=>editProjectMesh(moved,{operation:op,revision:moved.revision});
  await assert.rejects(apply(local),/涂装转移/);
  assert.equal(read(id).revision,moved.revision);
  local.keepPaint=false;
  const candidate=await editProjectMesh(moved,{operation:local,revision:moved.revision,preview:true});
  assert.equal(candidate.fixed,72);
  assert.equal(candidate.count,6);
  await apply(local);
  const adjusted=read(id),out=await parts(adjusted);
  const asCorners=part=>part.corners.map(i=>part.vertices[i]);
  assert.deepEqual(out.map(asCorners),candidate.coords.map(p=>p.map(v=>v.map(Math.fround))));
  assert.deepEqual(out.slice(1).map(asCorners),mixed.slice(1).map(asCorners));
  const padding=asCorners(out[0]).reduce((m,[u,v])=>Math.min(m,u-1,2-u,v+1,-v),1)*side;
  assert.equal(padding,8);
  assert.deepEqual(adjusted.paint.uvTransfers,moved.paint.uvTransfers);
  assert.deepEqual(adjusted.paint.layers,moved.paint.layers);
  assert.deepEqual(adjusted.paint.textureLayout,moved.paint.textureLayout);
  travel(id,adjusted.revision,'undo');
  assert.deepEqual(await corners(read(id)),await corners(moved));
  console.log('PASS M-01 tile 1012, explicit UV-only edit, 2K/8px, 72 stationary islands, undo');
}finally{stopMeshWorker();}
