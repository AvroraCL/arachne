import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,rows,encodeMesh} from '../mesh-glb.mjs';
import {seamModel} from './mesh-seam-fixture.mjs';

const archive=readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const model='registration/model.glb';
const source=Buffer.from(unzipSync(archive,{filter:f=>f.name===model})[model]);
const node=unpack(source).doc.nodes.findIndex(n=>n.name==='Dorsal');
const edit=(bytes,count,stroke)=>evaluateMesh(bytes,{operation:{type:'multires',node,count,...stroke}}).then(r=>r.bytes);
function points(bytes){
  const file=unpack(bytes),{doc}=file;
  return rows(file,doc.meshes[doc.nodes[node].mesh].primitives[0].attributes.POSITION,'VEC3');
}
test('M-01 分级雕刻在切级和重开后保留高频位移，粗层笔触传到细层',async()=>{
  const high=await edit(source,2),p=points(high)[0];
  const detail=await edit(high,2,{vertices:[0],positions:[p[0]+.0005,p[1],p[2]]});
  const low=await edit(detail,0);
  assert.equal(loadPart(unpack(low),node).faces.size,loadPart(unpack(source),node).faces.size);
  assert.deepEqual(points(await edit(low,2)),points(detail));
  assert.notDeepEqual(points(high),points(detail));
  const q=points(low)[0];
  const base=await edit(low,0,{vertices:[0],positions:[q[0],q[1]+.001,q[2]]});
  const reopened=await edit(base,2);
  assert.notDeepEqual(points(reopened),points(detail));
  const steps=meshHistory(reopened);
  assert.equal(steps.length,1);
  assert.deepEqual(steps[0].levels.map(l=>l.length),[1,0,1,0]);
  await assert.rejects(edit(base,1,{vertices:[0],positions:q}),/级别/);
});

import {bindDisplay} from '../public/modifier-display.mjs';
import {Group,Mesh} from 'three';
import {previewGeometry} from '../mesh-preview.mjs';

test('M-01 阵列视口和渲染独立，预览结束恢复可编辑笼与射线拾取',async()=>{
  const operation={type:'array',node,primitive:0,axis:'X',count:3,mm:500,display:{render:false,edit:false,cage:false}};
  const {bytes}=await evaluateMesh(source,{operation});
  const before=loadPart(unpack(source),node).faces.size;
  assert.equal(loadPart(unpack(bytes),node).faces.size,before);
  const read=displayMode=>evaluateMesh(bytes,{preview:true,displayMode});
  const {visibleParts}=await read('viewport');
  assert.equal(visibleParts[0].mesh.faces.size,before*3);
  assert.equal((await read('edit')).visibleParts.length,0);
  assert.equal(meshHistory(bytes)[0].display.cage,false);
  const root=new Group(),m=new Mesh(),orig=m.geometry,cast=m.raycast;
  m.userData={modelingId:node,original:{userData:{modelingPrimitive:node+':0'}}};
  const clear=bindDisplay(root,[m],m=>m,[{node,primitive:0,...previewGeometry(visibleParts[0].mesh,true,true)}],'viewport');
  assert.throws(()=>root.userData.drawModifiers(()=>{assert.notEqual(m.geometry,orig);throw Error('停止');}),/停止/);
  assert.equal(m.geometry,orig);clear();assert.equal(m.raycast,cast);
  const swap=await evaluateMesh(bytes,{operation:{...operation,display:{viewport:false}},index:0});
  assert.equal(loadPart(unpack(swap.bytes),node).faces.size,before*3);
  assert.equal((await evaluateMesh(swap.bytes,{preview:true,displayMode:'viewport'})).visibleParts[0].mesh.faces.size,before);
});

import {Matrix4} from 'three';
import {worldMatrix,writer,boundary} from '../mesh-glb.mjs';
test('M-01 上盖用两个相交的切割体开孔，修复后保持封闭',async()=>{
  const {doc,bin}=unpack(source);
  const cutter=doc.nodes.length;
  const matrix=worldMatrix(doc,node).multiply(new Matrix4().makeScale(.12,2,.15));
  doc.nodes.push({mesh:doc.nodes[node].mesh,matrix:matrix.toArray()});
  doc.scenes[doc.scene??0].nodes.push(cutter);
  const inputs=writer(doc,bin).finish();
  const op=(bytes,operation)=>evaluateMesh(bytes,{operation:{node,primitive:0,...operation}});
  const a=await op(inputs,{node:cutter,type:'array',axis:'X',count:2,mm:30});
  const bool={type:'difference',cutter};
  await assert.rejects(op(a.bytes,bool),/自交/);
  const cut=await op(a.bytes,{...bool,repair:true});
  const m=loadPart(unpack(cut.bytes),node);
  assert.ok(m.faces.size>loadPart(unpack(source),node).faces.size);
  assert.equal(boundary([...m.faces.values()]).length,0);
});

test('M-01 independent viewport subdivision and sparse input cage survive save and replay',async()=>{
  const operation={type:'subdivide',node,primitive:0,count:2,viewportLevels:1};
  const {bytes}=await evaluateMesh(source,{operation});
  const read=(b,displayMode)=>evaluateMesh(b,{preview:true,displayMode,previewEncoding:'binary32'});
  const low=(await read(bytes,'viewport')).visibleParts[0].mesh.faces.size;
  assert.equal(loadPart(unpack(bytes),node).faces.size,4*low);
  assert.equal((await read(bytes,'edit')).visibleParts[0].mesh.faces.size,low);
  const cage=async b=>(await read(b,'cage')).visibleParts[0].packed;
  const p=Array.from((await cage(bytes)).positions.slice(0,3));p[0]+=.0001;
  const move={type:'cageMove',node,row:0,position:p};
  const next=await evaluateMesh(bytes,{operation:move});
  assert.deepEqual((await cage(next.bytes)).positions.slice(0,3),Float32Array.from(p));
  assert.notDeepEqual(points(bytes),points(next.bytes));
  const base=await evaluateMesh(next.bytes,{index:0,operation:{...operation,viewportLevels:0}});
  assert.equal((await read(base.bytes,'viewport')).visibleParts[0].mesh.faces.size,loadPart(unpack(source),node).faces.size);
  assert.deepEqual(points(base.bytes),points(next.bytes));
  await assert.rejects(evaluateMesh(bytes,{operation:{...move,row:-1}}),/顶点/);
  await assert.rejects(evaluateMesh(source,{operation:{...operation,viewportLevels:4}}),/视口细分/);
});

test('M-01 mirror and array preserve both RF_Pivot slots in resident previews',async()=>{
  const node=unpack(source).doc.nodes.findIndex(n=>n.name==='RF_Pivot');
  for(const type of ['array','mirror']){
    const operation={type,node,primitive:0,axis:'X',mm:10,count:4};
    const result=await evaluateMesh(source,{operation,preview:true,previewEncoding:'binary32',gpuInstances:true});
    assert.equal(result.visibleParts.length,2);
    for(const {packed} of result.visibleParts){
      assert.equal(packed.instances.copies,type==='array'?4:2);
      assert.ok(Math.abs(packed.stepPerMm*10-packed.instances.step)<1e-8);
    }
  }
});

test('M-01 RF_Pivot 分级雕刻跨材质，切级、清空上层和当前级保留材质与 UV',async()=>{
  const node=unpack(source).doc.nodes.findIndex(n=>n.name==='RF_Pivot');
  const slots=bytes=>{
    const f=unpack(bytes);
    return f.doc.meshes[f.doc.nodes[node].mesh].primitives.map(p=>({
      material:p.material,uv:rows(f,p.attributes.TEXCOORD_0,'VEC2'),points:rows(f,p.attributes.POSITION,'VEC3')
    }));
  };
  const high=await edit(source,1,{node}),before=slots(high);
  assert.equal(before.length,2);
  const targets=before.map(({points:[[x,y,z]]},primitive)=>({primitive,vertices:[0],positions:[x,y,z+.001]}));
  const detail=await edit(high,1,{node,targets}),after=slots(detail);
  for(const i of [0,1]){
    assert.equal(before[i].material,after[i].material);
    assert.deepEqual(before[i].uv,after[i].uv);
    assert.ok(Math.abs(after[i].points[0][2]-targets[i].positions[2])<1e-6);
  }
  const coarse=await edit(detail,0,{node});
  assert.deepEqual(slots(await edit(coarse,1,{node})),after);
  assert.deepEqual(slots(await edit(detail,1,{node,clearLevel:true})),before);
  assert.deepEqual(slots(await edit(await edit(coarse,0,{node,deleteHigher:true}),1,{node})),before);
});

test('M-01 上盖的集合布尔、剖切、投影和对称重拓扑保持封闭',async()=>{
  const {doc,bin}=unpack(source),cutter=doc.nodes.length;
  for(const x of [-.06,.06]){
    const matrix=worldMatrix(doc,node).multiply(new Matrix4().makeTranslation(x,0,0))
      .multiply(new Matrix4().makeScale(.12,2,.15));
    doc.nodes.push({mesh:doc.nodes[node].mesh,matrix:matrix.toArray()});
    doc.scenes[doc.scene??0].nodes.push(doc.nodes.length-1);
  }
  const inputs=writer(doc,bin).finish();
  const ops=[{type:'difference',cutter,cutters:[cutter,cutter+1]},
    {type:'bisect',axis:'X',mm:.17},{type:'knifeProject',axis:'Y',cutter},
    ...[200,1200,2400].map(targetFaces=>({type:'autoQuad',curvature:4,targetFaces,symmetry:true,protect:true}))];
  for(const op of ops){
    const r=await evaluateMesh(inputs,{operation:{node,primitive:0,...op}});
    const m=loadPart(unpack(r.bytes),r.selection.node);
    assert.equal(boundary([...m.faces.values()]).length,0,op.type);
    if(op.targetFaces){
      assert.ok(Math.abs(m.faces.size/op.targetFaces-1)<.05);
      assert.ok([...m.faces.values()].every(f=>f.length===4));
      assert.notEqual(r.selection.node,node);
    }else assert.ok(m.faces.size>loadPart(unpack(source),node).faces.size);
  }
});

test('M-01 array does not block an independent UV channel on another material',async()=>{
  const operation={type:'array',node,axis:'X',count:2,mm:1500,primitive:0};
  const {bytes}=await evaluateMesh(source,{operation});
  const copy=await evaluateMesh(bytes,{operation:{type:'uvCopy',material:'Graphite',set:1}});
  const updated=await evaluateMesh(copy.bytes,{index:0,operation:{...operation,count:3}});
  const file=unpack(updated.bytes);
  assert.equal(meshHistory(updated.bytes)[0].count,3);
  let checked=0;
  for(const obj of file.doc.nodes)for(const part of file.doc.meshes[obj.mesh]?.primitives??[]){
    const {TEXCOORD_0:a,TEXCOORD_1:b}=part.attributes;
    if(file.doc.materials[part.material].name!=='Graphite'){assert.equal(b,undefined);continue;}
    assert.deepEqual(rows(file,a,'VEC2'),rows(file,b,'VEC2'));checked++;
  }
  assert.ok(checked>1);
});

test('M-01 Keel cage edits can target the second material and persist on reload',async()=>{
  const node=0,operation={type:'subdivide',node,count:1,viewportLevels:0};
  const {bytes}=await evaluateMesh(source,{operation});
  const read=async b=>(await evaluateMesh(b,{displayMode:'cage',preview:true,previewEncoding:'binary32'})).visibleParts[0].packed;
  const {positions}=await read(bytes),row=positions.length/3-1,position=Array.from(positions.slice(-3));
  position[0]+=.0001;
  const result=await evaluateMesh(bytes,{operation:{type:'cageMove',node,row,position}});
  const xyz=(b,i)=>[...loadPart(unpack(b),node,i).faces.values()].flatMap(f=>f.map(c=>c.p.toArray()));
  assert.deepEqual((await read(result.bytes)).positions.slice(-3),Float32Array.from(position));
  assert.deepEqual(xyz(bytes,0),xyz(result.bytes,0));
  assert.notDeepEqual(xyz(bytes,1),xyz(result.bytes,1));
});

test('M-01 Keel retopology keeps source, original materials and closed boundaries',async()=>{
  const {boundary}=await import('../mesh-glb.mjs');
  const node=0;
  for(const op of [{type:'quadPatch',primitive:1,triangles:[0]},...[0,160,1200].map(targetFaces=>({type:'autoQuad',targetFaces,protect:false}))]){
    const r=await evaluateMesh(source,{operation:{node,...op}}),out=unpack(r.bytes);
    for(const i of [0,1]){
      const m=loadPart(out,r.selection.node,i),before=loadPart(unpack(source),node,i);
      assert.equal(m.material,before.material);
      assert.equal(boundary([...m.faces.values()]).length,0);
      if(op.type==='autoQuad'){
        assert.notEqual(r.selection.node,node);
        assert.deepEqual(loadPart(out,node,i).triFaces,before.triFaces);
        assert.ok([...m.faces.values()].every(f=>f.length===4));
      }
    }
  }
});

test('分级雕刻在多材质接缝共享位置，切级重开后仍保留各自的 UV',async()=>{
  const file=unpack(seamModel(0)),mesh=loadPart(file,0),out=writer(file.doc,file.bin);
  file.doc.materials.push({...file.doc.materials[0],name:'右'});
  file.doc.meshes[0].primitives=[...mesh.faces.values()].map((face,material)=>
    encodeMesh({...mesh,material,faces:new Map([[0,face]])},out));
  const apply=async(bytes,count,targets)=>(await evaluateMesh(bytes,{operation:{type:'multires',node:0,count,targets}})).bytes;
  const base=await apply(out.finish(),0);
  const sides=bytes=>[0,1].map(i=>[...loadPart(unpack(bytes),0,i).faces.values()][0]);
  const [left,right]=sides(base);
  const row=left.findIndex(c=>c.p.x===0&&c.p.z===1);
  const peer=right.findIndex(c=>c.p.equals(left[row].p));
  const moved=await apply(base,0,[{primitive:0,vertices:[row],positions:[0,.25,1]}]);
  const [a,b]=sides(await apply(await apply(moved,1),0));
  assert.deepEqual(a[row].p.toArray(),[0,.25,1]);
  assert.deepEqual(b[peer].p,a[row].p);
  assert.deepEqual(a[row].uv,left[row].uv);
  assert.deepEqual(b[peer].uv,right[peer].uv);
  assert.notDeepEqual(a[row].uv,b[peer].uv);
});
