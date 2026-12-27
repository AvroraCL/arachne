// Making a material independent must not introduce another synchronized user.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {unpack} from '../mesh-glb.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';

await using tmp=await createTestRun('m01-material-instance-');
const sample=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {runPaintCommands}=await import('../paint.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {doc}=unpack(await fs.readFile(sample.source.reviewSource));
const material=sample.source.material,id=sample.paint.layers[0].id;
const node=doc.nodes.findIndex(n=>doc.meshes[n.mesh]?.primitives.some(p=>doc.materials[p.material].name===material));
async function edit(doc,name,edit){
  await runPaintCommands(doc,{revision:doc.revision,operations:[{op:'textureSet',name,edit}]});
  return read(doc.id);
}
const update=color=>({op:'update',id,patch:{values:{color}}});
try{
  const instance=await edit(sample,'Signal',{op:'instance',sourceSet:material,id});
  const asset=sample.paint.layers.find(l=>l.mask).mask;
  const layout={[material]:{size:4096,tiles:[
    {number:1001,color:'#ccddff'},{number:1012,asset,maps:{roughness:{asset}}}
  ]}};
  await runPaintCommands(instance,{revision:instance.revision,operations:[{op:'textureLayout',layout}]});
  const linked=read(instance.id);
  const original=linked.paint.layers[0];
  assert.ok(original.instanceId);
  const result=await editProjectMesh(linked,{revision:linked.revision,operation:{
    type:'assignMaterial',node,nodes:[node],source:material,mode:'copy'
  }});
  const copy=read(sample.id),name=result.meshSelection.material;
  assert.equal(copy.paint.textureSets[name].layers[0].instanceId,undefined);
  const changed=await edit(copy,name,update('#991122'));
  assert.deepEqual(changed.paint.layers,linked.paint.layers);
  assert.deepEqual(changed.paint.textureSets.Signal,linked.paint.textureSets.Signal);
  const synced=await edit(changed,material,update('#225588'));
  function verify(d){
    const signal=d.paint.textureSets.Signal.layers.find(l=>l.instanceId===original.instanceId);
    assert.deepEqual(d.paint.textureLayout[material],linked.paint.textureLayout[material]);
    assert.deepEqual(d.paint.textureLayout[name],linked.paint.textureLayout[material]);
    assert.equal(d.paint.textureLayout[name].tiles.length,2);
    assert.equal(d.paint.layers[0].values.color,'#225588');
    assert.equal(signal.values.color,'#225588');
    assert.equal(d.paint.textureSets[name].layers[0].values.color,'#991122');
  }
  verify(synced);
  for(const expected of [changed,copy,linked]){
    travel(sample.id,read(sample.id).revision,'undo');
    assert.deepEqual(read(sample.id).paint,expected.paint);
  }
  for(let i=0;i<3;i++)travel(sample.id,read(sample.id).revision,'redo');
  const active=read(sample.id);
  verify(active);
  async function assign(doc,source,name){
    await editProjectMesh(doc,{revision:doc.revision,operation:{
      type:'assignMaterial',node,nodes:[node],source,name,mode:'existing'
    }});
    return read(doc.id);
  }
  const idle=await assign(active,name,material);
  const {renderSceneObjects}=await import('../render-scene-objects.mjs');
  const scene=await renderSceneObjects(idle);
  assert.ok(!Object.hasOwn(scene.textureSlots,name));
  assert.ok(scene.unusedTextureSlots.includes(name));
  const reopened=await reopenTransfer(idle,tmp.path);
  verify(reopened);
  const reused=await assign(reopened,material,name);
  verify(reused);
  assert.ok(Object.hasOwn((await renderSceneObjects(reused)).textureSlots,name));
  console.log('PASS M-01 independent material edit, original instances, two UDIMs, idle slot backup and reassignment, undo and redo');
}finally{stopMeshWorker();}
