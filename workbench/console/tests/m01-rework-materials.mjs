// A same-name GLB material can still lose a required paint or optical channel.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {defaultPaintStackGraph} from '../public/material-graph.mjs';

await using tmp=await createTestRun('m01-rework-materials-');
const sample=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {runPaintCommands,savePaintCopy,verifyPaint}=await import('../paint.mjs');
const {renderSceneObjects}=await import('../render-scene-objects.mjs');
const input=path.join(tmp.path,'new.glb');
const change=async(current,edit)=>{
  const {doc,bin}=unpack(await fs.readFile(current.source.reviewSource));
  const named=name=>doc.materials.find(m=>m.name===name);
  edit(doc,named);
  await fs.writeFile(input,writer(doc,bin).finish());
};
const send=async(current,mode)=>updateProjectGlb(current,current.revision,input,
  await fs.mkdtemp(path.join(tmp.path,'update-')),undefined,undefined,mode);
const optics='KHR_materials_transmission';
await change(sample,(doc,named)=>{
  doc.extensionsUsed=[optics];
  named('Lens').extensions={[optics]:{transmissionFactor:.72}};
});
const glass=await send(sample);
const graph=defaultPaintStackGraph(glass.paint.textureSets.Signal);
const before=await runPaintCommands(glass,{revision:glass.revision,operations:[
  {op:'sourceMaterial',name:'Lens',patch:{transmission:.36}},
  {op:'textureSet',name:'Signal',edit:{op:'shader',graph}},
  {op:'renderVisibility',visibility:{Dorsal:false}},
]});
assert.equal(before.paint.sourceMaterials.Lens.transmission,.36);
assert.ok(before.paint.textureSets.Signal.materialGraph);
assert.equal(before.paint.renderVisibility.Dorsal,false);
for(const [reason,edit] of [
  [/Signal.*无光照/,(doc,named)=>{
    doc.extensionsUsed.push('KHR_materials_unlit');
    named('Signal').extensions={KHR_materials_unlit:{}};
  }],
  [/Lens.*透射/,(doc,named)=>{delete named('Lens').extensions;delete doc.extensionsUsed;}],
  [/Lens.*透射/,(doc,named)=>{named('Lens').extensions[optics]=null;}],
]){
  await change(before,edit);
  for(const mode of [undefined,'preview']){
    await assert.rejects(send(before,mode),reason);
    assert.deepEqual(read(before.id),before);
  }
}
await change(before,doc=>{
  doc.materials.reverse();
  for(const mesh of doc.meshes)for(const p of mesh.primitives)p.material=doc.materials.length-1-p.material;
});
const refreshed=await send(before);
assert.deepEqual(refreshed.paint,before.paint);
const copy=await savePaintCopy(refreshed,{revision:refreshed.revision,name:'M-01 lens'});
const reopened=await reopenTransfer(copy,tmp.path);
await verifyPaint(reopened);
assert.deepEqual(reopened.paint.renderVisibility,{Dorsal:false});
assert.deepEqual(reopened.paint.textureSets,before.paint.textureSets);
const scene=await renderSceneObjects(reopened);
assert.ok(scene.transmissionMaterials.includes('Lens'));
assert.ok(scene.textureSlots.Signal);
const edited=await runPaintCommands(reopened,{revision:reopened.revision,operations:[
  {op:'sourceMaterial',name:'Lens',patch:{transmission:.55}},
  {op:'textureSet',name:'Signal',edit:{op:'base',patch:{roughness:.21}}},
]});
assert.equal(edited.paint.sourceMaterials.Lens.transmission,.55);
assert.equal(edited.paint.textureSets.Signal.base.roughness,.21);
travel(refreshed.id,refreshed.revision,'undo');
assert.deepEqual(read(before.id).source,before.source);
assert.deepEqual(read(before.id).paint,before.paint);
console.log('PASS M-01 secondary material, glass, node graph and visibility: 6 guarded updates, reordered materials, copy, reopen, edit and undo');
