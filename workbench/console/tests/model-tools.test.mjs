import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {modelTools} from '../public/uv-selection-geometry.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,boundary,writer} from '../mesh-glb.mjs';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','测试']);
const edit=(bytes,op,index)=>evaluateMesh(bytes,{operation:{node:0,primitive:0,...op},index});
const read=b=>loadPart(unpack(b),0);
test('Rust diagnostics combine split corners but count unused accessor rows',()=>{
  const info=inspectObject(cube(),0);
  assert.equal(info.boundary+info.nonManifold+info.isolated+info.winding+info.duplicate+info.degenerate,0);
  const r=modelTools({mode:'inspect',points:[[0,0,0],[1,0,0],[0,1,0],[0,0,0],[4,5,6],[0,0,1]],
    triangles:[[0,1,2],[3,1,2],[1,3,5],[0,0,1]]});
  assert.deepEqual([r.duplicate,r.nonManifold,r.isolated,r.degenerate],[1,1,1,1]);
});

test('grid fill closes a deleted face, vertex bevel keeps a closed fan',async()=>{
  const b=cube(),gap=await edit(b,{type:'deleteElements',mode:'face',parts:[{primitive:0,selected:[0,1]}]});
  const mesh=read(gap.bytes),edge=boundary([...mesh.faces.values()]).flatMap(s=>s.map(c=>mesh.renderIds.indexOf(c.id)));
  const filled=await edit(gap.bytes,{type:'gridFill',edge,count:1});
  assert.equal(boundary([...read(filled.bytes).faces.values()]).length,0);
  const cut=read((await edit(b,{type:'vertexBevel',vertices:[0],mm:25})).bytes);
  assert.equal(cut.faces.size,7);
  assert.equal(boundary([...cut.faces.values()]).length,0);
});
test('individual walls differ from normal extrusion and are editable',async()=>{
  const b=cube(),op={type:'extrude',method:'individual',triangles:[0,1,4,5],mm:20};
  const individual=await edit(b,op);
  assert.equal(read(individual.bytes).faces.size,14);
  const full=await edit(individual.bytes,{...op,method:'normals'},0);
  assert.equal(read(full.bytes).faces.size,12);
  assert.equal(meshHistory(full.bytes)[0].method,'normals');
  const closed=await edit(b,{...op,method:'normals',triangles:Array.from({length:12},(_,i)=>i)});
  assert.equal(read(closed.bytes).faces.size,6);
});

test('clipped mirror welds the plane and an angle modifier can be disabled',async()=>{
  const b=cube();
  const r=await edit(b,{type:'mirror',axis:'X',mm:0,clip:true});
  assert.equal(inspectObject(r.bytes,0).boundary,0);
  assert.equal(read(r.bytes).faces.size,10);
  const op={type:'autoBevel',mm:10,angle:45,segments:2};
  const bevel=await edit(b,op);
  assert.ok(read(bevel.bytes).faces.size>6);
  assert.equal(inspectObject(bevel.bytes,0).boundary,0);
  const disabled=await edit(bevel.bytes,{...op,disabled:true},0);
  assert.equal(read(disabled.bytes).faces.size,6);
});
test('shallow bends retain a submillimeter profile across the WASM boundary',()=>{
  const points=[[-5000,0,0],[0,.0002,1],[5000,0,0]];
  for(const angle of [1.1e-7,-1.1e-7]){
    const op={mode:'bend',points,axis:0,angle};
    const bent=modelTools(op),radians=angle*Math.PI/180;
    const rise=2*10000/radians*Math.sin(radians/4)**2;
    assert.deepEqual(bent[1],points[1]);
    for(const i of [0,2])assert.ok(Math.abs(bent[i][1]-rise)<1e-12);
    assert.equal(modelTools({...op,legacy_bend:true})[1][1],0);
  }
});

test('shrinkwrap projects onto a separate object and preserves its source',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,scale:[.8,.8,.8]});
  const b=writer(doc,bin).finish();
  const r=await edit(b,{type:'shrinkwrap',cutter:1,mm:0});
  assert.ok(Math.abs(read(r.bytes).faces.values().next().value[0].p.length()-Math.sqrt(3)*.8)<1e-6);
  assert.equal(loadPart(unpack(r.bytes),1).faces.size,6);
  await assert.rejects(edit(b,{type:'shrinkwrap',cutter:0}));
});
test('simplification respects locked vertices, bend and spline preserve UVs',async()=>{
  const b=cube();
  for(const control of [null,[40,-40]]){
    const m=read((await edit(b,{type:'curveDeform',axis:'X',angle:20,control})).bytes);
    assert.deepEqual([...m.faces.values()].flat().map(c=>c.uv.toArray().join()).sort(),[...read(b).faces.values()].flat().map(c=>c.uv.toArray().join()).sort());
    if(!control)assert.notDeepEqual([...m.faces.values()].flat().map(c=>c.p.x).sort(),[...read(b).faces.values()].flat().map(c=>c.p.x).sort());
  }
  const r=await edit(b,{type:'decimate',factor:.1});
  assert.equal(read(r.bytes).faces.size,6);
});

import {constrainKnife,projectKnife} from '../public/model-knife.mjs';
import {Mesh,BufferGeometry,Float32BufferAttribute,OrthographicCamera} from 'three';
test('screen knife cuts front and back and commits material slots together',async()=>{
  const p=[-1,-1,0,1,-1,0,0,1,0,-1,-1,-1,1,-1,-1,0,1,-1];
  const geometry=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(p,3));
  const camera=new OrthographicCamera(-2,2,2,-2,.1,10);
  camera.position.z=3;camera.updateMatrixWorld();
  const cuts=projectKnife(new Mesh(geometry),null,camera,400,400,[0,200],[400,200]);
  assert.equal(cuts.length,2);
  assert.equal(constrainKnife([0,0],[120,6])[1],0);
  const {doc,bin}=unpack(cube()),m=doc.meshes[doc.nodes[0].mesh];
  m.primitives.push(structuredClone(m.primitives[0]));
  const bytes=writer(doc,bin).finish();
  const face=[...loadPart(unpack(bytes),0,0,true,true).faces.values()][0];
  const line=[[0,[face[0].id,face[1].id,.25],[face[2].id,face[3].id,.75]]];
  const op={type:'knife',parts:[0,1].map(primitive=>({primitive,cuts:line}))};
  const result=await edit(bytes,op);
  for(const i of [0,1])assert.equal(loadPart(unpack(result.bytes),0,i,true).faces.size,7);
  await assert.rejects(edit(bytes,{...op,parts:[op.parts[0],op.parts[0]]}));
});

import {fitSurface,layStrip} from '../public/retopology.mjs';
import {Vector2} from 'three';
test('quad strips follow the surface, stop at a missed ray and undo without mutating the source',()=>{
  const src={points:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],quads:[[0,1,2,3]]};
  const next=layStrip(src,[1,2],new Vector2(400,0),p=>new Vector2(p[0]*100,p[1]*100),
    v=>v.x>350?null:[v.x/100,v.y/100,.01*v.x/100]);
  assert.equal(next.quads.length,4);
  assert.equal(src.points.length,4);
  assert.equal(next.points.length,10);
  const flat=fitSurface(next,([x,y])=>[x,y,0]);
  assert.ok(flat.points.every(p=>p[2]===0));
  assert.throws(()=>layStrip(src,[1,2],new Vector2(-100,0),p=>new Vector2(p[0]*100,p[1]*100),
    v=>[v.x/100,v.y/100,0]));
});

import {previewGeometry} from '../mesh-preview.mjs';
test('array and mirror buffers match full triangle evaluation including affected IDs',async()=>{
  const tris=await edit(cube(),{type:'triangulateFaces',parts:[{primitive:0,selected:Array.from({length:12},(_,i)=>i)}]});
  for(const type of ['mirror','array']){
    const operation={type,node:0,primitive:0,axis:'Z',mm:35.25,count:4};
    const full=await evaluateMesh(tris.bytes,{operation,preview:true});
    const fast=await evaluateMesh(tris.bytes,{operation,preview:true,previewEncoding:'indexed32'});
    assert.deepEqual(fast.visibleParts[0].packed,previewGeometry(full.visibleParts[0].mesh,true));
  }
});

import {gridFill} from '../mesh-patch.mjs';
import {Vector3} from 'three';
test('grid fill accepts a boundary split at UV seams without welding unrelated corners',()=>{
  const mesh={faces:new Map(),nextFace:4,nextVertex:12,renderIds:Array.from({length:12},(_,i)=>i)};
  const pts=[[0,0],[0,1],[1,1],[1,0]];
  for(let i=0;i<4;i++){
    const p=pts[i],q=pts[(i+1)%4];
    mesh.faces.set(i,[p,q,[0,0,1]].map((v,j)=>({id:i*3+j,p:new Vector3(...v),uv:new Vector2(i,j)})));
  }
  gridFill(mesh,{edge:[0,1,3,4,6,7,9,10]},()=>{});
  assert.equal(mesh.faces.get(4).length,4);
  assert.equal(mesh.faces.get(0)[1].id,mesh.faces.get(1)[0].id);
  assert.notDeepEqual(mesh.faces.get(0)[1].uv,mesh.faces.get(1)[0].uv);
  assert.notEqual(mesh.faces.get(0)[2].id,mesh.faces.get(1)[2].id);
});

test('shrinkwrap preserves normal offset direction under a reflected target and does not rewrite it',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,scale:[.8,.8,.8]},{children:[1],scale:[-1,1,1]});
  doc.scenes[0].nodes.push(2);
  const source=writer(doc,bin).finish(),target=doc.meshes[0].primitives[0];
  for(const mm of [100,-100]){
    const operation={type:'shrinkwrap',node:0,cutter:1,mm};
    const first=await evaluateMesh(source,{operation});
    const next=await edit(first.bytes,{type:'weightedNormals'});
    const adjusted=await edit(first.bytes,{...operation,mm:-mm},0);
    const restored=await edit(adjusted.bytes,operation,0);
    for(const bytes of [first.bytes,next.bytes,restored.bytes]){
      for(const face of read(bytes).faces.values())for(const {p} of face)
        assert.ok(Math.abs(p.length()-Math.hypot(.8,.8,.8+mm/1000))<1e-6,String(p.length()));
      const after=unpack(bytes).doc;
      assert.deepEqual(after.meshes[after.nodes[1].mesh].primitives[0],target);
    }
  }
});

test('shrinkwrap retains millimeter details far from the scene origin',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes[0].scale=[.01,.01,.01];
  doc.nodes.push({mesh:0,scale:[.008,.008,.008]},{children:[0,1],translation:[1e6,1e6,-1e6]});
  doc.scenes[0].nodes=[2];
  const result=await edit(writer(doc,bin).finish(),{type:'shrinkwrap',cutter:1,mm:0});
  for(const face of read(result.bytes).faces.values())for(const {p} of face)
    assert.ok(Math.abs(p.length()-Math.sqrt(3)*.8)<1e-6);
});
