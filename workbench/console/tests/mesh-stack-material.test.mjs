import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack} from '../mesh-glb.mjs';
import {meshHistory} from '../hard-surface.mjs';

test('painted independent copies keep their registered material across insertion, stack apply and reopen',async t=>{
  await using tmp=await createTestRun('copy-material-');
  process.env.ARACHNE_DATA_DIR=tmp.path;process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {importModelProject}=await import('../model-registration.mjs');
  const {read,commit}=await import('../store.mjs');
  const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
  t.after(stopMeshWorker);
  const file=path.join(tmp.path,'cube.glb');
  await fs.writeFile(file,await primitiveGlb('cube'));
  for(const type of ['array','mirror']){
    const {id}=await importModelProject(file,await fs.mkdtemp(tmp.path+'/in-'),'glb',{name:'Stack'});
    const edit=async request=>editProjectMesh(read(id),{revision:read(id).revision,...request});
    const copy={node:0,primitive:0,type,axis:'X',mm:3000,count:2,uniqueMaterial:true};
    if(type==='mirror')await edit({operation:{node:0,primitive:0,type:'weightedNormals'}});
    await edit({operation:copy});
    const material=async count=>{
      const bytes=await fs.readFile(read(id).source.reviewSource);
      const {doc}=unpack(bytes);
      assert.equal(meshHistory(bytes).length,count);
      const part=doc.meshes[doc.nodes[0].mesh].primitives[1];
      const {extras,name}=doc.materials[part.material];
      assert.equal(extras.sourceMaterial,name);
      return name;
    };
    const label=await material(type==='array'?1:2);
    commit(id,read(id).revision,next=>{
      next.paint.textureSets??={};
      next.paint.textureSets[label]=structuredClone({base:{...next.paint.base,color:'#ff00aa'},layers:next.paint.layers});
      return next;
    },'副本设为粉色');
    if(type==='array')await edit({operation:{node:0,primitive:0,type:'extrude',triangles:[0],mm:5},beforeModifiers:true});
    else await edit({stack:{action:'apply',node:0,index:0}});
    const count=type==='array'?2:1;
    assert.equal(await material(count),label);
    await edit({operation:{...copy,mm:3500},index:count-1});
    assert.equal(read(id).paint.textureSets[await material(count)]?.base.color,'#ff00aa');
  }
});
