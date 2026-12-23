// Associate every real UI Flow write with its independently exported GUI receipt.
// Verify the last recorded selected-object matrix against native before/after
// geometry. Do not apply a transform to the entire scene.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const maxDiff=(a,b)=>Math.max(...a.map((x,i)=>Math.abs(x-b[i])));
const EPS=1e-7;
export async function attachMotionProof(plan,proofFile,consoleDir){
  const require=createRequire(path.join(consoleDir,'package.json')),THREE=require('three'),{unpack,rows,worldMatrix}=await import(pathToFileURL(path.join(consoleDir,'mesh-glb.mjs')));
  const record=JSON.parse(await fs.readFile(path.join(path.dirname(proofFile),'recorded.json'),'utf8'));
  const writes=record.steps.filter(s=>s.op==='duplicate'||s.op==='drag'&&s.target==='viewport.transform');
  assert.equal(writes.length,plan.actions.length,'recorder did not capture every native write');
  const cache=[];
  for(const a of plan.assets)cache.push(unpack(await fs.readFile(a.file)));
  let currentModel=plan.assets[0].sha256,n=0,dup=0,globalMax=0;
  const geometry=(g,id)=>g.doc.meshes[g.doc.nodes[id].mesh].primitives.map(p=>({pos:rows(g,p.attributes.POSITION,'VEC3'),triangles:g.doc.accessors[p.indices].count}));
  function deviation(g1,id1,G1,g2,id2,G2){
    const aa=geometry(g1,id1),bb=geometry(g2,id2);assert.equal(aa.length,bb.length);let delta=0;
    for(let n=0;n<aa.length;n++){assert.equal(aa[n].triangles,bb[n].triangles);assert.equal(aa[n].pos.length,bb[n].pos.length);
      for(let i=0;i<aa[n].pos.length;i++)delta=Math.max(delta,new THREE.Vector3(...aa[n].pos[i]).applyMatrix4(G1).distanceTo(new THREE.Vector3(...bb[n].pos[i]).applyMatrix4(G2)))}
    return delta;
  }
  for(const [i,a] of plan.actions.entries()){
    const s=writes[i],v=s.value,before=cache[i],after=cache[i+1];assert.equal(v.model,currentModel,'recorded model identity chain broken');assert.deepEqual(v.ids,[a.sourceId]);assert.equal(s.writes,1);
    let max=0,rec;
    if(a.duplicate){
      assert.equal(s.op,'duplicate');assert.deepEqual(v.created,[a.activeId]);assert.equal(v.active,a.sourceId);assert.equal(v.createdActive,a.activeId);
      const actual=worldMatrix(after.doc,a.activeId),source=worldMatrix(before.doc,a.sourceId),offset=[v.offset[0],v.offset[2],-v.offset[1]],delta=new THREE.Matrix4().makeTranslation(...offset),predicted=delta.multiply(source.clone());
      max=Math.max(max,deviation(before,a.sourceId,predicted,after,a.activeId,actual));assert(max<=EPS,'duplicate recorded offset disagrees with native endpoint');
      for(let id=0;id<before.doc.nodes.length;id++)if(before.doc.nodes[id].mesh!=null)max=Math.max(max,deviation(before,id,worldMatrix(before.doc,id),after,id,worldMatrix(after.doc,id)));
      currentModel=v.resultModel;dup++;
      rec={kind:'native-discrete-duplicate',offsetZUp:v.offset,vertexErrorM:max,sourceId:a.sourceId,activeId:a.activeId};
    }else{
      assert.equal(s.op,'drag');assert.equal(v.kind,'objects');
      const samples=v.path.map(row=>{assert(row.length===17&&row.every(Number.isFinite));return {ms:row[0],matrix:row.slice(1)}});
      assert(samples.length>=2&&samples[0].ms===0&&samples.every((o,k)=>k===0||o.ms>=samples[k-1].ms));assert(maxDiff(samples[0].matrix,new THREE.Matrix4().elements)<EPS,'nonidentity path start');
      const last=samples.at(-1),actual=worldMatrix(after.doc,a.activeId),source=worldMatrix(before.doc,a.sourceId),predicted=new THREE.Matrix4().fromArray(last.matrix).multiply(source.clone());
      const matrixError=maxDiff(predicted.elements,actual.elements);
      assert(matrixError<=EPS,'recorded selected-node transform disagrees with native endpoint by '+matrixError);
      max=Math.max(max,deviation(before,a.sourceId,predicted,after,a.activeId,actual));
      for(let id=0;id<before.doc.nodes.length;id++)if(before.doc.nodes[id].mesh!=null&&id!==a.sourceId)max=Math.max(max,deviation(before,id,worldMatrix(before.doc,id),after,id,worldMatrix(after.doc,id)));
      rec={kind:'actual-recorded-selected-world-delta',samples,vertexErrorM:max,matrixError,expectedEndWorld:actual.elements.slice(),sourceId:a.sourceId,activeId:a.activeId};n++;
    }
    assert(max<=EPS,'native endpoint vertices disagree: '+max);globalMax=Math.max(globalMax,max);a.motionProof=rec;
  }
  // Preserve earlier schedule and exact phase images. Within verified transform
  // steps, substitute a six-frame slice of actual sampled path from identity to
  // endpoint. Never invent interpolations or raw key timestamps.
  const updated=[];
  for(const f of plan.frames){
    if(f.kind==='work'&&f.phase==='keys'&&f.keyIndex===2){
      const a=plan.actions[f.action],motion=a.motionProof;
      if(motion.kind==='actual-recorded-selected-world-delta'){
        if(updated.at(-1)?.action===f.action&&updated.at(-1)?.phase==='recorded-motion')continue;
        const samples=motion.samples;
        for(let k=0;k<6;k++){
          // Select real observed sample points by their actual elapsed-time order; include endpoint.
          const time=k/5*samples.at(-1).ms,sample=samples.findLast(s=>s.ms<=time)??samples[0];
          updated.push({...f,phase:'recorded-motion',motion:{target:a.sourceName,matrix:sample.matrix,sampleMs:sample.ms,expectedWorld:k===5?motion.expectedEndWorld:null},keyIndex:2});
        }
        continue;
      }
    }
    if(f.kind==='work'&&f.phase==='keys'&&f.keyIndex===3){
      const a=plan.actions[f.action],motion=a.motionProof;
      if(motion.kind==='actual-recorded-selected-world-delta'){
        const sample=motion.samples.at(-1);updated.push({...f,motion:{target:a.sourceName,matrix:sample.matrix,sampleMs:sample.ms,expectedWorld:motion.expectedEndWorld}});continue;
      }
    }
    updated.push(f);
  }
  plan.frames=updated.map((f,index)=>({...f,index}));
  plan.duration=plan.frames.length/plan.fps;
  plan.bookmarks=plan.actions.map(a=>({...plan.bookmarks[a.index],seconds:plan.frames.find(f=>f.action===a.index).index/plan.fps}));
  plan.motionProof={verifiedTransforms:n,verifiedDuplicates:dup,vertexErrorMaxM:globalMax,recordedWrites:writes.length,interpolation:'none: actual path samples selected, not interpolated'};
  return plan;
}
