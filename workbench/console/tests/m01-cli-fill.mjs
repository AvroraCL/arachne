// Exercise a real fork with a covering fill, including formal and draft files.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {arachneCliPath} from '../paint-tools.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-cli-fill-');
const sample=await openM01Fixture(tmp.path);
const {read,travel,saveProjectCheckpoint}=await import('../store.mjs');
const {runPaintCommands}=await import('../paint.mjs');
const project=sample.id,primary=sample.source.material,id=sample.paint.layers[0].id;
const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),
  [...args,'--project',project,'--json'],{env:{...process.env,ARACHNE_NODE:process.execPath}})).stdout);
const preview=async(slot,name)=>{
  const output=path.join(tmp.path,name+'.png');
  await cli('material','preview','--slot',slot,'--channel','color','--size','256','--output',output);
  return fs.readFile(output);
};
const formal=()=>fs.readFile(path.join(tmp.path,'projects',project,'project.json'));
const initial=await formal();
const before=await preview(primary,'before');
const fork=await cli('part','material','--name','Dorsal','--make-unique','--color','#ee0000');
const {name:slot,coveringFill}=fork.derived[0];
assert.deepEqual(coveringFill,{layerId:id,channels:['color']});
assert.match(fork.hint,/material set/);
assert.ok(before.equals(await preview(slot,'fork')));
const current=read(project);
const set=(slot,...args)=>cli('material','set','--layer-id',id,'--slot',slot,'--color','#EE0000',...args);
const reject=(code,fn)=>assert.rejects(fn,e=>JSON.parse(e.stderr).code===code);
const draft=revision=>['--draft','--if-revision',String(revision)];
await assert.rejects(()=>set(slot),e=>{
  const error=JSON.parse(e.stderr);
  return error.code==='unsaved_draft'&&error.details.revision===fork.revision;
});
await reject('usage',()=>set(slot,'--draft'));
await reject('conflict',()=>set(slot,...draft(sample.revision)));
const result=await set(slot,...draft(fork.revision));
assert.equal(result.draft,true);
assert.equal(result.verification.source,'draftReadback');
assert.equal(result.verification.maskUnchanged,true);
assert.equal(result.verification.otherSlotsUnchanged,true);
const expected=structuredClone(current.paint);
expected.textureSets[slot].layers[0].values.color='#ee0000';
assert.deepEqual(read(project).paint,expected);
const after=await preview(slot,'after');
assert.ok(!after.equals(before));
assert.ok(before.equals(await preview(primary,'primary')));
const noop=await set(slot,...draft(result.revision));
assert.equal(noop.changed,false);
assert.equal(noop.verification.source,'currentWorkingCopy');
travel(project,result.revision,'undo');
assert.deepEqual(read(project).paint,current.paint);
travel(project,read(project).revision,'redo');
assert.deepEqual(read(project).paint,expected);
assert.ok(initial.equals(await formal()));

const changed=read(project);
await runPaintCommands(changed,{revision:changed.revision,operations:[
  {op:'textureSet',name:'Signal',edit:{op:'instance',sourceSet:primary,id}}
]});
const linked=read(project);
assert.ok(linked.paint.layers[0].instanceId);
await reject('linked_instance',()=>set(primary,...draft(linked.revision)));
saveProjectCheckpoint(project,linked.revision);
const checkpoint=await formal();
await reject('linked_instance',()=>set(primary));
assert.ok(checkpoint.equals(await formal()));
assert.deepEqual(read(project).paint,linked.paint);
const saved=await cli('material','set','--slot',slot,'--layer-id',id,'--roughness','0.61');
assert.equal(saved.verification.source,'formalProjectReadback');
assert.equal(JSON.parse(await formal()).paint.textureSets[slot].layers[0].values.roughness,.61);
console.log('PASS M-01 editable fill hint, draft-only preview, revision guard, undo / redo, instance protection and formal readback');
