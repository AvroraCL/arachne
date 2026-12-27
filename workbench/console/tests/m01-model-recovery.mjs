// Use the production projection history as the only copy of the original GLB.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-model-recovery-');
const doc=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {editPaint,savePaintCopy,verifyPaint}=await import('../paint.mjs');
const {recoverProjectCopy}=await import('../project-model-recovery.mjs');
const layer=editPaint(doc,{revision:doc.revision,operations:[
  {op:'add',kind:'fill',patch:{name:'历史投影',maskEnabled:true,maskBase:.6}},
]});
const painted=editPaint(layer,{revision:layer.revision,operations:[
  {op:'stroke',target:'mask',id:layer.paint.layers.at(-1).id,stroke:{
    radius:.12,opacity:1,hardness:.9,value:1,stamps:Array.from({length:1024},()=>[.30,0,.225,0,0,1]),
  }},
]});
const original=await savePaintCopy(painted,{name:'M-01 原始工程',revision:painted.revision});
const {reviewSource,baseImage,files}=original.source;
const mesh=await fs.readFile(reviewSource),input=path.join(tmp.path,'edited.glb');
const model=unpack(mesh);
model.doc.nodes[4].translation[0]+=.001;
await fs.writeFile(input,writer(model.doc,model.bin).finish());
const updated=await updateProjectGlb(painted,painted.revision,input,await fs.mkdtemp(path.join(tmp.path,'change-')));
const history=path.join(path.dirname(updated.source.reviewSource),'history',files[reviewSource]);
const candidate=path.join(history,'model.glb');
assert.ok((await fs.readFile(candidate)).equals(mesh));
const check=snapshot=>recoverProjectCopy(snapshot.id,snapshot,{checkModel:true});
const restore=(snapshot,proof,revision=snapshot.revision)=>recoverProjectCopy(snapshot.id,snapshot,{repair:proof,revision});
assert.equal((await check(original)).broken,0);
assert.equal((await check(updated)).total,8);
const entries=async()=>Promise.all(['model-sources','projects'].map(async dir=>(await fs.readdir(path.join(tmp.path,dir))).sort()));
const before=await entries();
await fs.unlink(reviewSource);
await fs.appendFile(baseImage,'modified');
await assert.rejects(restore(original),/检查模型/);
const report=await check(original);
assert.equal(report.broken,2);
assert.equal(report.found,2);
assert.deepEqual(report.examples.sort(),['base.png','model.glb']);
assert.match(report.proof,/^[a-f0-9]{64}$/);
await assert.rejects(restore(original,report.proof,original.revision+1),/工程已修改/);
await assert.rejects(restore(original,'wrong'),/重新检查/);
const registration=path.join(path.dirname(reviewSource),'registration.json');
const saved=await fs.readFile(registration);
await fs.appendFile(registration,'changed');
await assert.rejects(restore(original,report.proof),/重新检查/);
await fs.writeFile(registration,saved);
if(process.platform!=='win32'){
  const hidden=path.join(tmp.path,'other.glb');
  await fs.rename(candidate,hidden);
  await fs.symlink(hidden,candidate);
  assert.equal((await check(original)).proof,null);
  await fs.unlink(candidate);
  await fs.rename(hidden,candidate);
}
await fs.copyFile(input,candidate);
assert.equal((await check(original)).proof,null);
await assert.rejects(restore(original,report.proof),/重新检查/);
await fs.writeFile(candidate,mesh);
await assert.rejects(restore({...original,source:{...original.source,uvSha256:'a'.repeat(64)}},report.proof),/清单不完整/);
assert.deepEqual(await entries(),before);
const recovered=read((await restore(original,report.proof)).id);
assert.notEqual(recovered.source.reviewSource,reviewSource);
assert.notEqual(recovered.source.reviewSource,updated.source.reviewSource);
assert.deepEqual(recovered.paint.layers,original.paint.layers);
assert.deepEqual(read(original.id),original);
assert.deepEqual(read(updated.id),updated);
await assert.rejects(fs.stat(reviewSource),{code:'ENOENT'});
assert.ok((await fs.readFile(baseImage)).subarray(-8).equals(Buffer.from('modified')));
await verifyPaint(recovered);


// The inverse direction also restores a broken pinned revision from another registration.
await fs.unlink(candidate);
const historyReport=await check(updated);
assert.equal(historyReport.broken,1);
assert.equal(historyReport.found,1);
const repaired=read((await restore(updated,historyReport.proof)).id);
assert.deepEqual(repaired.source.history,updated.source.history);
assert.deepEqual(repaired.paint.layers,updated.paint.layers);
await verifyPaint(repaired);
await reopenTransfer(repaired,tmp.path);
console.log('PASS M-01 GLB recovery: missing input, corrupt base, stale proof, incomplete history, isolated copies, pinned strokes, reopen');
