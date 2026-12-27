// Repack the two worst islands on an isolated copy. Compare the old bound
// and the actual saved UVs, including chart IDs that repeat across parts.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-uv-share-');
const original=await openM01Fixture(tmp.path);
const {id,revision,source:{material}}=original;
const {read,travel}=await import('../store.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {unpack}=await import('../mesh-glb.mjs');
const {readUVLayout,analyzeUVLayout}=await import('../mesh-uv.mjs');
const size=[4096,4096];
const source=async project=>unpack(await readFile(project.source.reviewSource));
const file=await source(original),{layout}=readUVLayout(file,material);
const corners=p=>p.corners.map(i=>p.vertices[i]);
const inspect=file=>analyzeUVLayout(file,material,0,size);
function worst(stretch){
  let i=0;
  return layout.flatMap((p,part)=>{
    const scores=new Map();
    for(const island of p.islands)scores.set(island,Math.max(scores.get(island)??0,stretch[i++]));
    return [...scores].map(([island,peak])=>({part,island,peak}));
  }).sort((a,b)=>b.peak-a.peak).slice(0,2);
}
try{
  const top=worst(inspect(file).stretch);
  const selection=layout.map((p,i)=>top.filter(t=>t.part===i).map(t=>t.island));
  const op={type:'uvAtlas',method:'pack',material,margin:8,rotate:true,correct:true,size,selection};
  const preview=extra=>editProjectMesh(original,{operation:{...op,...extra},preview:true,revision});
  const baseline=await preview({}),candidate=await preview({share:true});
  assert.ok(candidate.area>baseline.area*1.2);
  assert.equal(candidate.fixed,76);
  assert.deepEqual(candidate.adjusted,[528,0]);
  assert.equal(candidate.report.length,2);
  for(const row of candidate.report){
    const entry=top.find(t=>t.part===row.part&&t.island===row.island);
    assert.equal(row.peak[0],entry.peak/1000);
    assert.ok(row.peak[1]<1.3);
    assert.deepEqual(row.hot,[264,0]);
    assert.ok(row.density[1]>2100&&row.density[0]>5100);
  }
  await assert.rejects(preview({share:true,keepSize:true}),/放不下原尺寸/);
  assert.equal(read(id).revision,revision);
  await editProjectMesh(original,{operation:{...op,share:true},revision});
  const saved=read(id),after=await source(saved);
  const check=inspect(after);
  assert.equal(check.overlap.length,0);
  assert.equal(check.outside.length,0);
  const packed=readUVLayout(after,material).layout;
  for(const [i,part] of layout.entries()){
    const before=corners(part);
    const result=corners(packed[i]);
    assert.deepEqual(result,candidate.coords[i].map(pair=>pair.map(Math.fround)));
    for(const [j,p] of result.entries()){
      if(!selection[i].includes(part.islands[Math.floor(j/3)]))assert.deepEqual(p,before[j]);
    }
  }
  assert.deepEqual(saved.paint.layers,original.paint.layers);
  assert.ok(saved.paint.uvTransfers.some(t=>t.material===material));
  travel(id,saved.revision,'undo');
  assert.deepEqual(readUVLayout(await source(read(id)),material).layout.map(corners),layout.map(corners));
  console.log('PASS M-01 paired correction, area x'+(candidate.area/baseline.area).toFixed(3),candidate.report);
}finally{stopMeshWorker();}
