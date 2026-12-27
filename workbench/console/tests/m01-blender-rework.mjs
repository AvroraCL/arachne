// Optional integration with an installed Blender, e.g.
// ARACHNE_BLENDER=/path/to/blender node tests/m01-blender-rework.mjs
// Or pass an M-01 GLB from a default Blender import/export as argv[2].
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {transferReport} from '../public/model-transfer-report.mjs';

await using tmp=await createTestRun('m01-blender-rework-');
const before=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const original=await fs.readFile(before.source.reviewSource),old=unpack(original).doc;
const edited=process.argv[2]||path.join(tmp.path,'blender.glb');
if(!process.argv[2]){
  await promisify(execFile)(process.env.ARACHNE_BLENDER||'blender',
    ['-b','-t','2','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',`
import bpy,sys
bpy.ops.wm.read_factory_settings(use_empty=True)
assert 'FINISHED' in bpy.ops.import_scene.gltf(filepath=sys.argv[-2])
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=sys.argv[-1])
`,'--',before.source.reviewSource,edited]);
}
const bytes=await fs.readFile(edited),incoming=unpack(bytes);
const file=path.join(tmp.path,'update.glb');
const report={generator:incoming.doc.asset.generator,
  moved:old.nodes.filter((n,i)=>n.name!==incoming.doc.nodes[i].name).length,rejected:{}};
assert.ok(report.moved,'Expected a Blender export with reordered roots');
const send=async mode=>updateProjectGlb(before,before.revision,file,await fs.mkdtemp(path.join(tmp.path,'glb-')),undefined,undefined,mode);
await fs.writeFile(file,bytes);
await assert.rejects(send(),/物体顺序已改变|物体层级、网格或材质槽已改变/);
const preview=await send('preview');
assert.equal(preview.restoredOrder,true);
assert.match(transferReport(preview.summary,{},preview.restoredOrder),/Blender.*原工程顺序/);
assert.equal(preview.summary.length,old.materials.length);
for(const row of preview.summary){
  assert.ok(row.matched>0);
  assert.equal(row.missed+row.removed,0);
}
report.matched=preview.summary.reduce((sum,row)=>sum+row.matched,0);
assert.deepEqual(read(before.id),before);

// A name alone never authorizes rebinding. Also check primitive 1 so that
// validating just the leading material of each mesh cannot pass this test.
const invalid={
  unmarked:d=>delete d.asset.generator,
  missingName:d=>delete d.nodes[0].name,
  duplicateObject:d=>d.nodes[0].name=d.nodes[1].name,
  duplicateMesh:d=>d.meshes[0].name=d.meshes[1].name,
  duplicateMaterial:d=>d.materials[0].name=d.materials[1].name,
  scale:d=>d.nodes[0].scale=[1.001,1,1],
  rotate:d=>d.nodes[0].rotation=[0,0,1,0],
  shared:d=>d.nodes[0].mesh=d.nodes[1].mesh,
  material:d=>{
    const p=d.meshes.find(m=>m.primitives.length>1).primitives[1];
    p.material=(p.material+1)%d.materials.length;
  },
  animations:d=>d.animations=[],
};
for(const which of [...Object.keys(invalid),'POSITION','TEXCOORD_0']){
  const f=unpack(bytes),out=writer(f.doc,f.bin);
  if(invalid[which])invalid[which](f.doc);
  else{
    const attrs=f.doc.meshes[0].primitives[0].attributes;
    const type=f.doc.accessors[attrs[which]].type;
    const data=rows(f,attrs[which],type);
    attrs[which]=out.attribute(data.flatMap(([x,...rest])=>[x+.0001,...rest]),type,5126);
  }
  await fs.writeFile(file,out.finish());
  await assert.rejects(send('preview'),err=>{
    report.rejected[which]=err.message;
    return /不能自动恢复|顺序变化|物体 #|网格或材质槽/.test(err.message);
  });
  assert.deepEqual(read(before.id),before);
}
// A different, otherwise safe model selected between preview and apply
// must never reuse an old confirmation.
const stale=unpack(bytes);
stale.doc.scenes[0].name='different';
await fs.writeFile(file,writer(stale.doc,stale.bin).finish());
await assert.rejects(send(preview.token),/迁移预览已变化/);
assert.deepEqual(read(before.id),before);
await fs.writeFile(file,bytes);
await send(preview.token);
const saved=read(before.id);
assert.deepEqual(saved.paint.layers,before.paint.layers);
assert.deepEqual(saved.paint.textureSets,before.paint.textureSets);
assert.deepEqual(saved.paint.objectNames,before.paint.objectNames);
const result=await fs.readFile(saved.source.reviewSource),updated=unpack(result);
assert.ok(updated.bin.equals(incoming.bin),'Unexpected modification of geometry, shading or embedded texture data');
assert.deepEqual(updated.doc.nodes,old.nodes);
assert.deepEqual(updated.doc.scenes[0].nodes,old.scenes[0].nodes);
for(const n of updated.doc.nodes){
  const src=incoming.doc.nodes.find(o=>o.name===n.name);
  assert.deepEqual(updated.doc.meshes[n.mesh],incoming.doc.meshes[src.mesh]);
}
assert.ok(bytes.equals(await fs.readFile(edited)));
assert.ok(original.equals(await fs.readFile(before.source.reviewSource)));
travel(before.id,saved.revision,'undo');
assert.deepEqual(read(before.id).source,before.source);
report.inputBytes=bytes.length;
report.outputBytes=result.length;
report.payloadBytes=updated.bin.length;
if(process.env.ARACHNE_ROUNDTRIP_EVIDENCE){
  const dir=process.env.ARACHNE_ROUNDTRIP_EVIDENCE;
  await fs.writeFile(path.join(dir,'M01-restored.glb'),result);
  await fs.writeFile(path.join(dir,'roundtrip-report.json'),JSON.stringify(report,null,2));
}
console.log(report);
