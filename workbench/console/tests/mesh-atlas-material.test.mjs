import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {writer,unpack} from '../mesh-glb.mjs';
import {meshHistory} from '../hard-surface.mjs';

test('an isolated wall material can be registered, reopened and resized even with a colliding source name',async t=>{
  await using tmp=await createTestRun('wall-material-');
  process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {importModelProject}=await import('../model-registration.mjs');
  const {read}=await import('../store.mjs');
  const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
  t.after(stopMeshWorker);
  for(const name of ['Plate','新增面 2']){
    const {doc,bin}=unpack(await primitiveGlb('plane'));
    const out=writer(doc,bin);
    doc.materials[0].name=name;
    doc.meshes[0].primitives[0].attributes.TEXCOORD_0=out.attribute([0,0,1,0,0,1,1,1],'VEC2',5126);
    const file=path.join(tmp.path,'panel.glb');
    await fs.writeFile(file,out.finish());
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Plate'});
    for(const [index,mm] of [[undefined,5],[0,12]]){
      const operation={node:0,primitive:0,type:'extrude',triangles:[0],mm};
      await editProjectMesh(read(id),{revision:read(id).revision,operation,index});
      const bytes=await fs.readFile(read(id).source.reviewSource);
      const {materials}=unpack(bytes).doc;
      assert.equal(materials.length,2);
      assert.equal(materials[0].name,name);
      assert.notEqual(materials[1].name,name);
      assert.equal(materials[1].extras.sourceMaterial,materials[1].name);
      assert.equal(meshHistory(bytes)[0].mm,mm);
    }
  }
});
