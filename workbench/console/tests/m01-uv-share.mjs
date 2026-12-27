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
const {readUVLayout,analyzeUVLayout,planUVAtlas}=await import('../mesh-uv.mjs');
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
  const {uvTopology,uvSeamPartners,pairedUVSelection}=await import('../public/uv-topology.mjs');
  const mesh=uvTopology(layout),links=uvSeamPartners(mesh);
  assert.equal(links.size,2456);
  assert.equal(pairedUVSelection(mesh,[],'unpaired').length,80);
  for(const [id,other] of links){
    assert.equal(links.get(other),id);
    assert.ok(mesh.edges[id].boundary);
    assert.notEqual(id,other);
  }
  const top=worst(inspect(file).stretch);
  const selection=layout.map((p,i)=>top.filter(t=>t.part===i).map(t=>t.island));
  const op={type:'uvAtlas',method:'pack',material,margin:8,rotate:true,correct:true,size,selection};
  const preview=extra=>editProjectMesh(original,{operation:{...op,...extra},preview:true,revision});
  const baseline=await preview({}),uniform=await preview({share:true});
  const candidate=await preview({share:true,recover:true});
  assert.ok(uniform.area>baseline.area*1.2);
  assert.ok(candidate.area>uniform.area*1.05);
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
    const linked=uniform.report.find(t=>t.part===row.part&&t.island===row.island);
    assert.ok(row.density[1]>=linked.density[1]);
    assert.ok(row.minimum[1]>=linked.minimum[1]);
    assert.ok(row.minimum[1]>row.minimum[0]*2);
  }
  await assert.rejects(preview({share:true,keepSize:true}),/放不下原尺寸/);
  assert.equal(read(id).revision,revision);
  await editProjectMesh(original,{operation:{...op,share:true,recover:true},revision});
  const saved=read(id),after=await source(saved);
  const check=inspect(after);
  assert.equal(check.overlap.length,0);
  assert.equal(check.outside.length,0);
  const packed=readUVLayout(after,material).layout;
  const prior=inspect(file);
  let offset=0;
  for(const [i,p] of packed.entries()){
    for(const row of candidate.report.filter(t=>t.part===i)){
      const ids=layout[i].islands.flatMap((id,j)=>id===row.island?[offset+j]:[]);
      const min=data=>Math.min(...ids.map(j=>data.minimum[j]));
      assert.deepEqual(row.minimum,[min(prior),min(check)]);
    }
    offset+=p.islands.length;
  }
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
  const {stitchUVIsland,stitchCandidates}=await import('../public/uv-stitch.mjs');
  const {transferAtlasPins,pinnedCharts}=await import('../public/uv-pins.mjs');
  for(const [dims,count] of [[size,67],[[8192,2048],58]]){
    const {hits,complete}=stitchCandidates(mesh,dims);
    assert.ok(complete);assert.equal(hits.length,count);
    let deviation=0;
    for(const [edge,ratio] of hits){
      assert.equal(stitchUVIsland(mesh,edge,dims,{keepPaint:true}).scale,ratio);
      assert.ok(Math.abs(Math.log(ratio))>=deviation-1e-12);
      deviation=Math.abs(Math.log(ratio));
    }
    const blocked=mesh.edges[links.get(hits[0][0])].island;
    const fixed=stitchCandidates(mesh,dims,{pins:new Set(mesh.groups[3][blocked])});
    assert.ok(fixed.hits.length<hits.length);
    for(const [edge] of fixed.hits)assert.notEqual(mesh.edges[links.get(edge)].island,blocked);
  }
  const edge=3577,peer=links.get(edge),pins=new Set([...mesh.edges[edge].ids,mesh.points.length-1]);
  assert.throws(()=>stitchUVIsland(mesh,peer,size,{keepPaint:true}),/重叠/);
  const stitch=stitchUVIsland(mesh,edge,size,{keepPaint:true,pins});
  const current=read(id);
  await editProjectMesh(current,{operation:{type:'uvEdit',set:0,material,keepPaint:true,changes:stitch.changes},revision:current.revision});
  const welded=read(id),joinedFile=await source(welded),joined=uvTopology(readUVLayout(joinedFile,material).layout);
  assert.equal(joined.groups[3].length,mesh.groups[3].length-1);
  assert.equal(joined.points.length,mesh.points.length-2);
  assert.equal(uvSeamPartners(joined).size,links.size-2);
  assert.equal(transferAtlasPins(layout,joined.layout,pins).size,pins.size);
  const report=inspect(joinedFile);
  assert.equal(report.overlap.length,0);
  assert.equal(report.outside.length,0);
  for(const [i,t] of mesh.triangles.entries()){
    for(const [k,v] of t.ids.entries()){
      const want=t.island===stitch.source.island?stitch.next.get(v):mesh.points[v];
      assert.deepEqual(joined.points[joined.triangles[i].ids[k]],want);
    }
  }
  assert.deepEqual(welded.paint.layers,original.paint.layers);
  assert.ok(welded.paint.uvTransfers.some(t=>t.material===material));
  travel(id,welded.revision,'undo');
  assert.deepEqual(readUVLayout(await source(read(id)),material).layout.map(corners),layout.map(corners));
  for(const dims of [[4096,4096],[8192,8192],[8192,2048],[2048,8192]]){
    for(const method of ['pack','unwrap']){
      const config={type:'uvAtlas',method,size:dims,material,margin:8,rotate:true,angle:60};
      const fast=planUVAtlas(file,config,true);
      const compact=planUVAtlas(file,{...config,compact:true},true);
      assert.equal(compact.count,fast.count);
      assert.ok(compact.area>fast.area+.015,method+" "+dims+" "+fast.area+" → "+compact.area);
      if(method==='pack'&&dims[0]===dims[1])assert.ok(compact.area>.90);
      const boxes=[];
      for(const [k,part] of compact.coords.entries()){
        if(method==='unwrap')continue;
        const charts=new Map();
        for(const [j,[u,v]] of part.entries()){
          const island=layout[k].islands[Math.floor(j/3)],x=u*dims[0],y=v*dims[1];
          const b=charts.get(island)??[Infinity,Infinity,-Infinity,-Infinity];
          charts.set(island,[Math.min(b[0],x),Math.min(b[1],y),Math.max(b[2],x),Math.max(b[3],y)]);
        }
        boxes.push(...charts.values());
      }
      for(const [i,[l,t,r,b]] of boxes.entries()){
        assert.ok(Math.min(l,t,dims[0]-r,dims[1]-b)>=7.9999);
        for(const [x,y,u,v] of boxes.slice(0,i))assert.ok(Math.max(x-r,y-b,l-u,t-v)>=7.9999);
      }
    }
  }
  const currentStretch=inspect(file).stretch.filter(x=>x>=1500).length;
  for(const [angle,correct,count,hot] of [[60,false,178,924],[60,true,178,832],[48,false,194,0]]){
    const op={type:'uvAtlas',method:'unwrap',material,margin:8,angle,correct,rotate:true,size,compact:true};
    const preview=planUVAtlas(file,op,true);
    assert.equal(preview.count,count);
    assert.deepEqual(preview.adjusted,[currentStretch,hot]);
    const before=read(id);
    await editProjectMesh(before,{operation:op,revision:before.revision});
    const projected=read(id),actual=inspect(await source(projected));
    assert.equal(actual.stretch.filter(x=>x>=1500).length,hot);
    assert.equal(actual.overlap.length,0);
    assert.equal(actual.outside.length,0);
    assert.ok(projected.paint.uvTransfers.some(t=>t.material===material));
    travel(id,projected.revision,'undo');
    assert.deepEqual(readUVLayout(await source(read(id)),material).layout.map(corners),layout.map(corners));
  }
  const exact={type:'uvAtlas',method:'pack',material,margin:8,rotate:true,keepSize:true,size:[8192,8192]};
  assert.throws(()=>planUVAtlas(file,exact,true),/原尺寸/);
  const requested={...exact,compact:true},expected=planUVAtlas(file,requested,true);
  const active=read(id);
  await editProjectMesh(active,{operation:requested,revision:active.revision});
  const compactDoc=read(id),newFile=await source(compactDoc);
  assert.equal(inspect(newFile).overlap.length,0);
  assert.deepEqual(readUVLayout(newFile,material).layout.map(corners),expected.coords.map(p=>p.map(v=>v.map(Math.fround))));
  travel(id,compactDoc.revision,'undo');
  assert.deepEqual(readUVLayout(await source(read(id)),material).layout.map(corners),layout.map(corners));
  // The old greedy packer loses track of still-usable slots when a smaller
  // chart is placed first. In the original 8K layout all 78 islands already
  // have room for an 8 px gap, even when most of the layout is locked.
  function localSelection(indices){
    let i=0;
    return layout.map(p=>{
      const chosen=new Set();
      for(const v of p.islands)if(indices.has(mesh.triangles[i++].island))chosen.add(v);
      return [...chosen];
    });
  }
  const locked=new Set(mesh.groups[3][16]);
  const protect=pinnedCharts({layout,pins:locked});
  assert.equal(protect.count,1);
  for(const ids of [[7],[14,15],[1,2,3,4,5]]){
    const selection=protect.selection(localSelection(new Set([...ids,16])));
    const op={...exact,selection,compact:true};
    if(ids.length>1)assert.throws(()=>planUVAtlas(file,{...op,compact:false},true),/原尺寸/);
    else assert.throws(()=>planUVAtlas(file,{...op,size},true),/原尺寸/);
    const local=planUVAtlas(file,op,true);
    assert.equal(local.count,ids.length);
    assert.equal(local.fixed,78-ids.length);
    assert.equal(local.report.length,ids.length);
    for(const {density:[before,after]} of local.report)assert.equal(before,after);
    const before=read(id);
    await editProjectMesh(before,{operation:op,revision:before.revision});
    const saved=read(id),savedFile=await source(saved),changed=readUVLayout(savedFile,material).layout;
    assert.equal(saved.revision,before.revision+1);
    assert.equal(inspect(savedFile).overlap.length,0);
    assert.deepEqual(changed.map(corners),local.coords.map(p=>p.map(v=>v.map(Math.fround))));
    assert.equal(transferAtlasPins(layout,changed,locked).size,locked.size);
    for(const [k,p] of layout.entries()){
      const out=corners(changed[k]);
      for(const [j,point] of corners(p).entries()){
        if(!selection[k].includes(p.islands[Math.floor(j/3)]))assert.deepEqual(out[j],point);
      }
    }
    travel(id,saved.revision,'undo');
    assert.deepEqual(readUVLayout(await source(read(id)),material).layout.map(corners),layout.map(corners));
  }
  console.log('PASS M-01 original-size 8K partial packs, fixed neighbors and one-step undo');
  console.log('PASS M-01 compact rectangular and square pack, unwrap and 8K original scale');
  console.log('PASS M-01 stitch and undo',edge,peer,stitch.angle,stitch.scale);
  console.log('PASS M-01 paired correction, area x'+(candidate.area/baseline.area).toFixed(3),candidate.report);
}finally{stopMeshWorker();}
