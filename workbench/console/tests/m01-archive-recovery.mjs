// A backup made before the last edits can supply the model without replacing those edits.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-archive-recovery-');
const doc=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {restorePaint,verifyPaint,editPaint}=await import('../paint.mjs');
const {recoverProjectCopy}=await import('../project-model-recovery.mjs');
const recent=editPaint(doc,{revision:doc.revision,operations:[
  {op:'add',kind:'fill',patch:{name:'备份之后的调整',maskEnabled:true,maskBase:.68}},
]});
const check=()=>recoverProjectCopy(recent.id,recent,{checkModel:true});
const old=path.dirname(recent.source.reviewSource);
await fs.rename(old,path.join(tmp.path,'lost'));
const missing=await check();
assert.equal(missing.broken,4);
assert.equal(missing.found,0);
assert.equal(missing.proof,null);
const backup=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const fromArchive=read((await restorePaint(backup,await fs.mkdtemp(path.join(tmp.path,'archive-')))).id);
assert.notEqual(path.dirname(fromArchive.source.reviewSource),old);
assert.deepEqual(fromArchive.paint.layers,doc.paint.layers);
await verifyPaint(fromArchive);
const report=await check();
assert.equal(report.found,4);
const restored=read((await recoverProjectCopy(recent.id,read(recent.id),{repair:report.proof,revision:report.revision})).id);
assert.notEqual(restored.source.reviewSource,fromArchive.source.reviewSource);
assert.deepEqual(restored.paint.layers,recent.paint.layers);
assert.deepEqual(read(recent.id),recent);
await assert.rejects(fs.stat(old),{code:'ENOENT'});
await verifyPaint(restored);
console.log('PASS M-01 archive-assisted recovery: 4 inputs restored,',doc.paint.layers.length,'archived layers,',restored.paint.layers.length,'recent layers');
