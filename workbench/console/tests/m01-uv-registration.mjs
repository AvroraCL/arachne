// A primary material entirely outside tile 1001 must still be editable
// after a project round-trip. An undeclared tile must not grant permission
// to wrap or to silently drop the existing material.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack} from '../mesh-glb.mjs';
import {readUVLayout} from '../mesh-uv.mjs';

await using tmp=await createTestRun('m01-uv-registration-');
const original=await openM01Fixture(tmp.path);
const {id,source:{material}}=original;
const {read,commit,travel}=await import('../store.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {prepareModelGeometry}=await import('../project-model.mjs');
const layout=async doc=>readUVLayout(unpack(await fs.readFile(doc.source.reviewSource)),material).layout;
const move=(doc,parts,u,v,scope={})=>editProjectMesh(doc,{revision:doc.revision,operation:{
  type:'uvEdit',material,udim:true,changes:parts.map(part=>({
    node:part.node,primitive:part.primitive,points:part.vertices.map(([x,y],i)=>[i,x+u,y+v])
  })),...scope
}});
try{
  const tile=1012,artwork=Object.values(original.paint.assets).find(a=>a.name.includes('M-01'));
  assert.equal(artwork.width,4096);
  const base=await layout(original);
  await assert.rejects(move(original,base,1,-1),/添加目标 UDIM 瓦片/);
  assert.deepEqual(read(id),original);
  commit(id,original.revision,d=>{
    d.paint.textureLayout??={};
    d.paint.textureLayout[material]={size:8192,tiles:[{number:tile,size:4096,asset:artwork.id}]};
    return d;
  },'Configure M-01 tile');
  const configured=read(id);
  await assert.rejects(move(configured,base,2,-1),/添加目标 UDIM 瓦片/);
  assert.deepEqual(read(id),configured);
  await move(configured,base,1,-1);
  const relocated=read(id),local=await layout(relocated);
  assert.equal(relocated.source.material,material);
  assert.deepEqual(relocated.paint.layers,configured.paint.layers);
  assert.ok(local.every(p=>p.vertices.every(([u,v])=>u>=1&&u<=2&&v>=-1&&v<=0)));
  const inspect=doc=>editProjectMesh(doc,{revision:doc.revision,preview:true,uvInspect:true,
    uvSet:0,uvMaterial:material,uvSize:[8192,8192],uvTiles:[[1012,8192]]});
  const before=await inspect(configured),after=await inspect(relocated);
  assert.deepEqual(after.outside,[]);
  assert.deepEqual(after.crossing,[]);
  console.log('M-01 average px/m: primary 8K',before.texels,'1012 4K',after.texels);
  assert.ok(Math.abs(after.texels*2/before.texels-1)<1e-5);
  const missing=structuredClone(relocated);
  missing.paint.textureLayout[material].tiles[0].number=1013;
  const fallback=await inspect(missing);
  assert.equal(fallback.outside.length,after.stretch.length);
  assert.deepEqual(fallback.missingTiles,[1012]);
  const reopened=await reopenTransfer(relocated,tmp.path);
  assert.deepEqual(await layout(reopened),local);
  // Rebuild the cold surface used by live painting and photo export. Import
  // alone can succeed even when the primary 1001 has no rasterizable pixels.
  assert.equal((await prepareModelGeometry(reopened)).status,'ready');
  await move(reopened,local,1/4096,0,{tile,size:[4096,4096],transferTile:true,keepPaint:false});
  const nudged=read(reopened.id);
  assert.notEqual(nudged.paint.textureLayout[material].tiles[0].asset,artwork.id);
  assert.equal(nudged.source.material,material);
  travel(reopened.id,nudged.revision,'undo');
  assert.deepEqual(read(reopened.id).paint,reopened.paint);
  assert.deepEqual(await layout(read(reopened.id)),local);
  travel(id,relocated.revision,'undo');
  assert.deepEqual(read(id).paint,configured.paint);
  assert.deepEqual(await layout(read(id)),base);
  console.log('PASS M-01 1012 only, undeclared refusal, archive, second edit and undo');
}finally{stopMeshWorker();}
