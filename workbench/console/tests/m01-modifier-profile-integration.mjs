import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
await using tmp=await createTestRun('m01profile-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read}=await import('../store.mjs');
const {restorePaint}=await import('../paint.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const d=read(id);
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const run=request=>editProjectMesh(read(id),{revision:read(id).revision,...request});
const op={type:'array',node:0,primitive:0,axis:'X',mm:3000,count:2};
try{
  await run({operation:op});
  await run({operation:{...op,axis:'Y'}});
  const rev=read(id).revision;
  const preview=()=>run({preview:true,previewEncoding:'indexed32',index:1,operation:{...op,axis:'Y',mm:3210}});
  const initial=await preview();
  const report=await run({history:true,profileNode:0});
  assert.deepEqual(report.rows.map(r=>r.index),[0,1]);
  assert.ok(report.cacheBytes>0&&report.rows[0].cacheBytes===report.cacheBytes);
  assert.deepEqual(initial,await preview());
  assert.equal(read(id).revision,rev);
  console.log(d.name,report);
}finally{stopMeshWorker();}
