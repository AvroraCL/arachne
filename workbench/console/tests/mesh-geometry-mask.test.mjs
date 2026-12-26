import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import {unpack} from '../mesh-glb.mjs';

test('M-01 includes copies in geometry masks and follows each slot through separation and undo',async()=>{
  await using tmp=await createTestRun('mesh-masks-');
  process.env.ARACHNE_DATA_DIR=tmp.path;
  process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {read,travel}=await import('../store.mjs');
  const {restorePaint,runPaintCommands}=await import('../paint.mjs');
  const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
  const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {id}=await restorePaint(archive,tmp.path);
  const doc=read(id),model=async d=>unpack(await fs.readFile(d.source.reviewSource)).doc;
  const node=(await model(doc)).nodes.findIndex(n=>n.name==='Service');
  const slots=['Porcelain','Graphite','Basalt'];
  const top=(d,slot)=>(slot===d.source.material?d.paint:d.paint.textureSets[slot]).layers[0];
  const operations=slots.map((slot,i)=>{
    const geometryMask={enabled:i!==2,exclude:i!==0,objects:[node]};
    const edit={op:'update',id:top(doc,slot).id,patch:{geometryMask}};
    return slot===doc.source.material?edit:{op:'textureSet',name:slot,edit};
  });
  const base=await runPaintCommands(doc,{revision:doc.revision,operations});
  try{
    for(const type of ['duplicateObjects','separateMaterial']){
      const {revision}=await editProjectMesh(read(id),{revision:read(id).revision,operation:{type,node,nodes:[node]}});
      const after=read(id),glb=await model(after);
      for(const slot of slots){
        const objects=glb.nodes.flatMap((n,i)=>n.name?.startsWith('Service')&&
          glb.meshes[n.mesh].primitives.some(p=>glb.materials[p.material].name===slot)?[i]:[]);
        assert.equal(objects.length,type==='duplicateObjects'?2:1);
        assert.deepEqual(top(after,slot).geometryMask,{...top(base,slot).geometryMask,objects});
      }
      travel(id,revision,'undo');
      const undone=read(id);
      for(const slot of slots)assert.deepEqual(top(undone,slot).geometryMask.objects,[node]);
    }
  }finally{await stopMeshWorker();}
});
