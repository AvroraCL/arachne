// The reference robot exercises imported triangle strips, split UV corners,
// two open wire ends and nonmanifold rails, all in a single real project.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {editTopology} from '../mesh-topology-edit.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,writer,rows,loadPart,boundary,polygonNormal,worldMatrix} from '../mesh-glb.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {previewGeometry} from '../mesh-preview.mjs';
import {createModelEditSelection} from '../public/uv-selection-geometry.mjs';

const archive=readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const model='registration/model.glb';
const source=Buffer.from(unzipSync(archive,{filter:f=>f.name===model})[model]);
const file=unpack(source);
const nodeFor=name=>file.doc.nodes.findIndex(n=>n.name===name);
const parts=selected=>({parts:[{primitive:0,selected}]});
const apply=(node,type,params,bytes=source)=>evaluateMesh(bytes,{operation:{node,primitive:0,type,...params}});

test('M-01 修改上盖参数时复用脚垫预览，缓存与完整重算逐字节一致',async()=>{
  const node=nodeFor('Dorsal'),other=nodeFor('LF_Sole'),session={};
  const a=await apply(node,'array',{axis:'X',mm:400,count:2});
  const b=await apply(other,'array',{axis:'X',mm:510,count:3},a.bytes);
  const {bytes}=await apply(other,'weightedNormals',{},b.bytes);
  const preview=async(source,mm,cache)=>{
    const result=await evaluateMesh(source,{preview:true,previewEncoding:'binary32',index:0,
      operation:{node,primitive:0,type:'array',mm,count:2,axis:'X'}},null,cache);
    return {faces:result.faceCount,selection:result.selection,parts:result.visibleParts.map(({mesh,packed,...part})=>
      ({...part,...(packed??previewGeometry(mesh,true,true))}))};
  };
  const initial=await preview(bytes,450,session);
  const saved=session.independent;
  assert.ok(saved.parts.has(other));
  initial.parts.find(p=>p.node===other).positions.fill(0);
  assert.deepEqual(await preview(bytes,520,session),await preview(bytes,520));
  assert.equal(session.independent,saved);
  const replacement=Buffer.from(bytes);
  assert.deepEqual(await preview(replacement,620,session),await preview(replacement,620));
  assert.notEqual(session.independent,saved);
  await preview(a.bytes,650,session);
  assert.equal(session.independent,null);
});

test('M-01 阵列增减、应用和法线排序保留 UV，删除已编辑副本会被拦截',async()=>{
  const node=nodeFor('Dorsal'),material=file.doc.materials[file.doc.meshes[file.doc.nodes[node].mesh].primitives[0].material].name;
  const array=count=>({type:'array',node,primitive:0,count,mm:400,axis:'X'});
  const layout=b=>readUVLayout(unpack(b),material).layout.find(p=>p.node===node);
  const uv=async(b,id)=>(await evaluateMesh(b,{operation:{type:'uvEdit',material,
    changes:[{node,primitive:0,points:[[id,.25,.375]]}]}})).bytes;
  const a=await uv((await evaluateMesh(source,{operation:array(2)})).bytes,0);
  const resize=async(b,count)=>(await evaluateMesh(b,{index:0,operation:array(count)})).bytes;
  const bigger=await resize(a,3);
  const normals=await apply(node,'weightedNormals',{},a);
  const stack=async(b,action,index=0,to)=>(await evaluateMesh(b,{stack:{node,action,index,to}})).bytes;
  for(const b of [bigger,await resize(bigger,2),await stack(a,'apply'),await stack(a,'duplicate'),
    await stack(normals.bytes,'move',1,0),await stack(normals.bytes,'apply',1)]){
    assert.deepEqual(layout(b).vertices[0],[.25,.375]);
  }
  const last=await uv(bigger,layout(bigger).vertices.length-1);
  await assert.rejects(resize(last,2),/UV/);
  const mirror=await apply(node,'mirror',{axis:'X',mm:800},a);
  await assert.rejects(stack(mirror.bytes,'move',1,0),/UV/);
});

test('M-01 移动上盖后可以排序、复制、应用修改器，位置不变',async()=>{
  const node=nodeFor('Dorsal');
  const a=await apply(node,'weightedNormals');
  const b=await apply(node,'array',{axis:'X',mm:500,count:2},a.bytes);
  const {doc,bin}=unpack(b.bytes),target=doc.nodes[node];
  const matrix=worldMatrix(doc,node).toArray();
  matrix[12]+=.1;
  delete target.translation;delete target.rotation;delete target.scale;
  target.matrix=matrix;
  const moved=writer(doc,bin).finish();
  for(const action of ['move','duplicate','apply']){
    const {bytes}=await evaluateMesh(b.bytes,{stack:{action,node,index:0,to:1}},moved);
    assert.deepEqual(unpack(bytes).doc.nodes[node].matrix,matrix);
    const types=meshHistory(bytes).map(s=>s.type);
    assert.deepEqual(types,action==='move'?['array','weightedNormals']:
      action==='duplicate'?['weightedNormals','weightedNormals','array']:['array']);
  }
});

test('M-01 上盖修改器可跨线束记录排序，应用后保留线束位置和修改器',async()=>{
  const node=nodeFor('Dorsal'),other=nodeFor('LF_Harness');
  const a=await apply(node,'weightedNormals');
  const b=await apply(other,'weightedNormals',{},a.bytes);
  const c=await apply(node,'array',{axis:'X',mm:500,count:2},b.bytes);
  const moved=await evaluateMesh(c.bytes,{stack:{action:'move',node,index:2,to:0}});
  assert.deepEqual(meshHistory(moved.bytes).map(s=>s.node),[node,other,node]);
  assert.equal(meshHistory(moved.bytes)[0].type,'array');
  const applied=await evaluateMesh(moved.bytes,{stack:{action:'apply',node,index:2}});
  assert.deepEqual(meshHistory(applied.bytes),[meshHistory(b.bytes)[1]]);
  const result=unpack(applied.bytes);
  assert.deepEqual(worldMatrix(result.doc,other),worldMatrix(file.doc,other));
  assert.equal(loadPart(result,node).faces.size,loadPart(file,node).faces.size*2);
});

test('M-01 上盖单边细分在 UV 缝两侧共用一个中点，环切后可直接标缝',async()=>{
  const node=nodeFor('Dorsal'),top=loadPart(file,node);
  const cut=await apply(node,'subdivideEdges',parts([75,74]));
  const m=loadPart(unpack(cut.bytes),node);
  assert.equal(m.triFaces.length,top.triFaces.length+2);
  assert.equal(new Set(m.renderIds).size,new Set(top.renderIds).size+1);
  assert.equal(boundary([...m.faces.values()]).length,0);
  const tagged=await apply(node,'markSeam',parts([75,74]));
  const split=await apply(node,'subdivideEdges',parts(tagged.selection.edges),tagged.bytes);
  assert.equal(inspectObject(split.bytes,node).boundary,0);
  assert.equal(loadPart(unpack(split.bytes),node).seams.length,2);
  await assert.rejects(apply(node,'extrudeEdges',{...parts([75,74]),offset:[0,.001,.001]}),/开放边/);
  const joined=await apply(node,'joinTriangles',parts(top.triFaces.map((_,i)=>i)));
  const loop=await apply(node,'loop',{edge:[0,1],factor:.5},joined.bytes);
  assert.equal(loop.selection.edges.length,40);
  const seam=await apply(node,'markSeam',parts([0,1]),joined.bytes);
  const crossed=await apply(node,'loop',{edge:seam.selection.edges,factor:.4,count:3},seam.bytes);
  assert.equal(inspectObject(crossed.bytes,node).boundary,0);
  assert.equal(loadPart(unpack(crossed.bytes),node).seams.length,4);
  const restored=await apply(node,'dissolveEdges',parts(crossed.selection.edges),crossed.bytes);
  const hull=loadPart(unpack(restored.bytes),node);
  assert.equal(hull.triFaces.length,300);
  assert.equal(new Set(hull.renderIds).size,152);
  assert.equal(hull.seams.length,1);
  assert.equal(inspectObject(restored.bytes,node).boundary,0);
  const retained=await apply(node,'dissolveEdges',{...parts(loop.selection.edges),useVerts:false},loop.bytes);
  assert.equal(loadPart(unpack(retained.bytes),node).triFaces.length,340);
  const marked=await apply(node,'markSeam',parts(loop.selection.edges),loop.bytes);
  assert.equal(loadPart(unpack(marked.bytes),node).seams.length,20);
});

test('M-01 前腿线束可沿两条边挤出或桥接两段边界',async()=>{
  const node=nodeFor('LF_Harness'),chain=[7,6,6,5];
  const extend=await apply(node,'extrudeEdges',{...parts(chain),offset:[0,-.001,0]});
  const bridge=await apply(node,'bridgeEdges',parts([...chain,196,197,197,198]));
  for(const {bytes} of [extend,bridge]){
    const mesh=loadPart(unpack(bytes),node);
    assert.equal(mesh.faces.size,loadPart(file,node).faces.size+2);
    const a=inspectObject(bytes,node);
    assert.equal(a.winding+a.degenerate+a.nonManifold,0);
  }
  assert.equal(extend.selection.edges.length,4);
  assert.equal(bridge.selection.edges.length,8);
  const bands=await apply(node,'bridgeEdges',{...parts([...chain,196,197]),segments:4,ease:true});
  const info=inspectObject(bands.bytes,node);
  assert.equal(info.degenerate+info.winding+info.nonManifold,0);
  assert.equal(loadPart(unpack(bands.bytes),node).faces.size,loadPart(file,node).faces.size+8);
});

test('M-01 两侧搬运扶手的检查结果可直接送入工作台选区',()=>{
  for(const name of ['Rail_L','Rail_R']){
    const node=nodeFor(name),audit=inspectObject(source,node,'nonManifold');
    const selection=createModelEditSelection((...item)=>item);
    try{
      for(const {primitive,selected} of audit.parts){
        const mesh=loadPart(file,node,primitive);
        selection.addRows(primitive,node,audit.mode,selected,null,mesh.renderIds);
        for(let i=0;i<selected.length;i+=2){
          const ids=selected.slice(i,i+2).map(row=>mesh.renderIds[row]);
          assert.ok([...mesh.faces.values()].filter(f=>ids.every(id=>f.some(c=>c.id===id))).length>2);
        }
      }
      assert.equal(selection.size,4);
    }finally{selection.dispose();}
  }
});

test('M-01 上盖局部重划不留裂缝，自动四边面副本保留原件',async()=>{
  const node=nodeFor('Dorsal');
  const local=await apply(node,'quadPatch',{triangles:[0]});
  const mesh=loadPart(unpack(local.bytes),node);
  assert.equal(boundary([...mesh.faces.values()]).length,0);
  assert.equal(local.selection.triangles.length,3);
  const auto=await apply(node,'autoQuad',{});
  const out=unpack(auto.bytes);
  assert.deepEqual(loadPart(out,node).triFaces,loadPart(file,node).triFaces);
  const copy=loadPart(out,auto.selection.node);
  assert.ok([...copy.faces.values()].every(f=>f.length===4));
  assert.equal(boundary([...copy.faces.values()]).length,0);
});

test('M-01 线束开放扇面可分别或连续顶点倒角，不留下退化面',async()=>{
  const node=nodeFor('LF_Harness'),before=loadPart(file,node);
  for(const vertices of [[7],[6],[5],[7,6,5]]){
    const {bytes,selection}=await apply(node,'vertexBevel',{vertices,mm:.1});
    const after=loadPart(unpack(bytes),node);
    const ids=selection.vertices.map(i=>after.renderIds[i]);
    assert.ok(ids.every(Number.isInteger));
    assert.equal(new Set(ids).size,new Set(after.renderIds).size-new Set(before.renderIds).size+vertices.length);
    const {winding,degenerate,nonManifold,duplicate}=inspectObject(bytes,node);
    assert.equal(winding+degenerate+nonManifold+duplicate,0);
    assert.equal(after.faces.size,before.faces.size+vertices.length);
  }
});

test('M-01 上盖三次切割共用缝上的顶点，全选三角形边时生成规则三角网格',async()=>{
  const node=nodeFor('Dorsal'),tagged=await apply(node,'markSeam',parts([75,74]));
  const split=await apply(node,'subdivideEdges',{...parts(tagged.selection.edges),count:3},tagged.bytes);
  const m=loadPart(unpack(split.bytes),node);
  assert.equal(m.seams.length,4);
  assert.equal(split.selection.edges.length,8);
  assert.equal(new Set(m.renderIds).size,155);
  const audit=inspectObject(split.bytes,node);
  assert.deepEqual([audit.triangles,audit.degenerate,audit.boundary,audit.nonManifold],[306,0,0,0]);
  const top=loadPart(file,node);
  const face=top.faces.values().next().value;
  const selected=face.flatMap((c,i)=>[c,face[(i+1)%face.length]].map(v=>top.renderIds.indexOf(v.id)));
  const grid=await apply(node,'subdivideEdges',{...parts(selected),count:2});
  const check=inspectObject(grid.bytes,node);
  assert.deepEqual([check.triangles,check.degenerate,check.boundary,check.nonManifold],[314,0,0,0]);
});

test('M-01 F9 调整细分和桥接沿用原选区，预览不追加步骤，拒绝不安全的重放',async()=>{
  for(const [name,type,selected,params] of [
    ['Dorsal','subdivideEdges',[75,74],{count:4}],
    ['LF_Harness','bridgeEdges',[7,6,6,5,196,197,197,198],{segments:4,ease:true}]
  ]){
    const node=nodeFor(name),op={type,node,...parts(selected)};
    const a=await evaluateMesh(source,{operation:op});
    const request={index:0,operation:{type,node,...params}};
    const preview=await evaluateMesh(a.bytes,{...request,preview:true});
    const b=await evaluateMesh(a.bytes,request);
    const direct=await evaluateMesh(source,{operation:{...op,...params}});
    assert.deepEqual(b.steps,direct.steps);
    assert.equal(preview.faceCount,b.faceCount);
    assert.deepEqual(b.selection,direct.selection);
    assert.ok(b.faceCount>a.faceCount||b.selection.edges.length>a.selection.edges.length);
    if(type==='subdivideEdges'){
      const mark=await apply(node,'markSeam',parts(a.selection.edges),a.bytes);
      await assert.rejects(evaluateMesh(mark.bytes,request),/后续/);
    }
  }
});

async function dorsalQuads(){
  const node=nodeFor('Dorsal'),top=loadPart(file,node);
  const {bytes}=await apply(node,'joinTriangles',parts(top.triFaces.map((_,i)=>i)));
  return {node,bytes};
}

test('M-01 顶盖封闭边环倒角保持四边布线，环切新边也可倒角',async()=>{
  const {node,bytes}=await dorsalQuads();
  const ring=await apply(node,'loop',{edge:[0,1],factor:.5},bytes);
  for(const [base,edge,faces,vertices] of [
    [bytes,[0,1,1,2,2,3,3,0],162,164],
    [ring.bytes,ring.selection.edges,230,232]
  ]){
    const result=await apply(node,'bevel',{edge,mm:.1,segments:3},base);
    const m=loadPart(unpack(result.bytes),node),audit=inspectObject(result.bytes,node);
    assert.deepEqual([m.faces.size,new Set(m.renderIds).size],[faces,vertices]);
    assert.ok([...m.faces.values()].every(f=>f.length===4));
    assert.equal(audit.boundary+audit.nonManifold+audit.degenerate+audit.winding,0);
    const next=await apply(node,'loop',{edge:[0,1],factor:.5},result.bytes);
    assert.ok(next.selection.edges.length>2);
  }
});

test('M-01 顶盖接缝跟随挤出与内插，边倒角后保留两侧标记和新选区',async()=>{
  const {node,bytes}=await dorsalQuads();
  const tagged=await apply(node,'markSeam',parts([0,1]),bytes);
  const m=loadPart(unpack(tagged.bytes),node);
  const pair=tagged.selection.edges.map(i=>m.renderIds[i]);
  const triangles=[...m.faces].filter(([,f])=>pair.every(id=>f.some(c=>c.id===id))).map(([id])=>m.triFaces.indexOf(id));
  assert.equal(triangles.length,2);
  for(const type of ['extrude','inset']){
    const result=await apply(node,type,{triangles,mm:.1},tagged.bytes);
    const top=loadPart(unpack(result.bytes),node);
    assert.equal(top.seams.length,1);
    for(const i of result.selection.triangles){
      const cap=top.faces.get(top.triFaces[i]);
      assert.ok(top.seams[0].every(id=>cap.some(c=>c.id===id)));
    }
  }
  const ring=await apply(node,'loop',{edge:[0,1],factor:.5},bytes);
  for(const [input,edge,n] of [[tagged.bytes,tagged.selection.edges,1],[ring.bytes,ring.selection.edges,20]]){
    const mark=n===1?tagged:await apply(node,'markSeam',parts(edge),input);
    const result=await apply(node,'bevel',{edge:mark.selection.edges,mm:.1,segments:3},mark.bytes);
    const after=loadPart(unpack(result.bytes),node);
    assert.equal(after.seams.length,n*2);
    assert.equal(result.selection.edges.length,n===1?22:280);
    assert.ok(result.selection.edges.every(i=>Number.isInteger(after.renderIds[i])));
    assert.ok(result.selection.triangles.length>=n*3);
  }
});

test('M-01 顶点倒角支持分段、F9 和窄三角面，保留新顶点与原开口',async()=>{
  const node=nodeFor('LF_Harness'),vertices=[7,6,5],type='vertexBevel',mm=.1;
  const one=await apply(node,type,{vertices,mm});
  const four=await evaluateMesh(one.bytes,{index:0,operation:{node,primitive:0,type,vertices,mm,segments:4}});
  assert.equal(four.steps.length,1);
  assert.ok(four.selection.vertices.length>one.selection.vertices.length);
  assert.equal(inspectObject(four.bytes,node).boundary,inspectObject(one.bytes,node).boundary);
  for(const [target,selection] of [[node,vertices],[nodeFor('Dorsal'),[75]]]){
    const many=await apply(target,type,{vertices:selection,mm,segments:32});
    const info=inspectObject(many.bytes,target);
    assert.equal(info.degenerate+info.nonManifold+info.winding+info.duplicate,0);
    assert.ok(many.selection.vertices.length>32);
    assert.doesNotThrow(()=>loadPart(unpack(many.bytes),target));
  }
  for(const segments of [0,1.2,33])await assert.rejects(apply(node,type,{vertices,mm,segments}),/段数/);
});

test('M-01 顶盖镜像、阵列和实体化的每一层都继承接缝',async()=>{
  const {node,bytes}=await dorsalQuads();
  const marked=await apply(node,'markSeam',parts([0,1]),bytes);
  for(const [type,params,count] of [
    ['mirror',{axis:'X',mm:500},2],['array',{axis:'X',count:3,mm:500},3],
    ['solidify',{mm:.25},2],['array',{axis:'X',mm:500,count:3,uniqueMaterial:true},3]
  ]){
    const result=await apply(node,type,params,marked.bytes),out=unpack(result.bytes);
    const slots=out.doc.meshes[out.doc.nodes[node].mesh].primitives;
    const marks=slots.map((_,i)=>loadPart(out,node,i).seams?.length??0);
    assert.deepEqual(marks,params.uniqueMaterial?[1,1,1]:[count]);
  }
});

test('M-01 顶盖局部边链倒角封闭两端，保留有效选区',async()=>{
  const {node,bytes}=await dorsalQuads();
  const ring=await apply(node,'loop',{edge:[0,1],factor:.5},bytes);
  for(const count of [1,2,3,10,19]){
    const edge=ring.selection.edges.slice(0,2*count);
    const result=await apply(node,'bevel',{edge,mm:.1,segments:3},ring.bytes);
    const info=inspectObject(result.bytes,node),m=loadPart(unpack(result.bytes),node);
    assert.equal(info.boundary+info.winding+info.degenerate+info.nonManifold+info.duplicate,0);
    assert.ok(result.selection.edges.length>edge.length);
    assert.ok(result.selection.edges.every(i=>Number.isInteger(m.renderIds[i])));
  }
});

async function dorsalRibbon(){
  const {node,bytes}=await dorsalQuads();
  const ring=await apply(node,'loop',{edge:[0,1],factor:.5},bytes);
  const band=await apply(node,'bevel',{edge:ring.selection.edges,mm:.25,segments:3},ring.bytes);
  const mesh=loadPart(unpack(band.bytes),node),adj=new Map();
  for(const f of [...mesh.faces.values()].slice(-60))f.forEach((a,i)=>{
    const b=f[(i+1)%4],pair=a.id<b.id?[a,b]:[b,a],key=pair.map(c=>c.id).join(':');
    if(!adj.has(key))adj.set(key,[]);
    adj.get(key).push(pair);
  });
  const internal=[...adj.values()].filter(e=>e.length===2);
  return {node,band,mesh,internal};
}

test('M-01 三段倒角只在闭环开口切开 UV，两条内环均可直接融并',async()=>{
  const {node,band,mesh,internal}=await dorsalRibbon();
  assert.equal(internal.length,100);
  const split=internal.filter(([a,b])=>a.some((v,i)=>v.uv.distanceTo(b[i].uv)>1e-6));
  assert.equal(split.length,3);
  const rails=internal.map(([pair])=>pair).filter(([a,b])=>a.p.distanceTo(b.p)>.0005);
  const seen=new Set();
  for(const [a] of rails){
    if(seen.has(a.id))continue;
    const ids=new Set([a.id]);
    for(const id of ids)for(const [u,v] of rails){
      if(u.id===id)ids.add(v.id);
      if(v.id===id)ids.add(u.id);
    }
    for(const id of ids)seen.add(id);
    const edge=rails.filter(([v])=>ids.has(v.id)).flatMap(pair=>pair.map(c=>mesh.renderIds.indexOf(c.id)));
    assert.equal(edge.length,40);
    const result=await apply(node,'dissolveEdges',parts(edge),band.bytes);
    const info=inspectObject(result.bytes,node);
    assert.equal(info.triangles,420);
    assert.equal(info.boundary+info.winding+info.nonManifold+info.degenerate,0);
  }
  assert.equal(seen.size,40);
});

test('M-01 融并默认保护 UV，显式插值只重建断开的面且不跨标记',async()=>{
  const {node,bytes}=await dorsalQuads(),options=parts([0,1]);
  const op={...options,uvMode:'interpolate'};
  await assert.rejects(apply(node,'dissolveEdges',options,bytes),/UV 不连续/);
  await assert.rejects(apply(node,'dissolveEdges',{...op,uvMode:'unknown'},bytes),/UV/);
  const result=await apply(node,'dissolveEdges',op,bytes);
  const mesh=loadPart(unpack(result.bytes),node),info=inspectObject(result.bytes,node);
  assert.equal(mesh.faces.size,149);
  assert.equal(info.boundary+info.nonManifold+info.degenerate+info.winding,0);
  const merged=mesh.faces.get(mesh.triFaces[result.selection.triangles[0]]);
  assert.equal(merged.length,6);
  assert.ok(merged.every(c=>c.uv.toArray().every(v=>v>0&&v<1)));
  const tagged=await apply(node,'markSeam',options,bytes);
  await assert.rejects(apply(node,'dissolveEdges',{...op,...parts(tagged.selection.edges)},tagged.bytes),/接缝或锐边/);
  const sharp=loadPart(unpack(bytes),node);
  sharp.sharpEdges=[sharp.renderIds.slice(0,2)];
  assert.throws(()=>editTopology({node,type:'dissolveEdges',...op},{part:()=>sharp}),/接缝或锐边/);
});

test('M-01 向外内插保留顶面轮廓，F9 修改有符号深度并保护邻面',async()=>{
  const {node,bytes}=await dorsalQuads(),src=unpack(bytes);
  const world=worldMatrix(src.doc,node),m=loadPart(src,node);
  const points=f=>f.map(c=>({p:c.p.clone().applyMatrix4(world)}));
  const orig=points(m.faces.get(m.triFaces[0])),normal=polygonNormal(orig);
  const op={node,primitive:0,type:'inset',mm:.1,triangles:[0],outset:true,depth:.1};
  const raised=await evaluateMesh(bytes,{operation:op});
  const lowered=await evaluateMesh(raised.bytes,{index:raised.steps.length-1,operation:{...op,depth:-.1}});
  assert.equal(raised.steps.length,lowered.steps.length);
  for(const [result,depth] of [[raised,.1],[lowered,-.1]]){
    const mesh=loadPart(unpack(result.bytes),node);
    const cap=points(mesh.faces.get(mesh.triFaces[result.selection.triangles[0]]));
    const info=inspectObject(result.bytes,node);
    assert.equal(info.boundary+info.nonManifold+info.winding+info.degenerate,0);
    assert.equal(mesh.faces.size,m.faces.size+orig.length);
    for(const c of orig){
      const target=c.p.clone().addScaledVector(normal,depth/1000);
      assert.ok(cap.some(v=>target.distanceTo(v.p)<1e-7));
    }
  }
  const folded=await apply(node,'inset',{...op,triangles:[0,2]},bytes);
  assert.equal(loadPart(unpack(folded.bytes),node).faces.size,m.faces.size+6);
  for(const bad of [{mm:500},{depth:Infinity},{outset:1},{individual:true}]){
    await assert.rejects(apply(node,'inset',{...op,...bad},bytes),/内插/);
  }
});

test('M-01 转角倒角的三角封口允许环切在边上终止',async()=>{
  const {node,bytes}=await dorsalQuads();
  const band=await apply(node,'bevel',{edge:[0,1,1,2],mm:.1,segments:3},bytes);
  const mesh=loadPart(unpack(band.bytes),node),adjacent=new Map();
  for(const face of mesh.faces.values())face.forEach(({id:a},i)=>{
    const b=face[(i+1)%face.length].id,key=[a,b].sort((x,y)=>x-y).join(':');
    if(!adjacent.has(key))adjacent.set(key,{ids:[a,b],sizes:[]});
    adjacent.get(key).sizes.push(face.length);
  });
  const ends=[...adjacent.values()].filter(({sizes})=>sizes.includes(3)&&sizes.includes(4));
  assert.ok(ends.length>=6);
  for(const {ids} of ends){
    const edge=ids.map(v=>mesh.renderIds.indexOf(v));
    const cut=await apply(node,'loop',{edge,factor:.5},band.bytes);
    const info=inspectObject(cut.bytes,node);
    assert.equal(info.boundary+info.nonManifold+info.winding+info.degenerate,0);
    assert.ok(cut.selection.edges.length);
  }
});

function internalUV(faces){
  const pairs=new Map();
  let shared=0,split=0;
  for(const f of faces)f.forEach((a,i)=>{
    const b=f[(i+1)%f.length],pair=a.id<b.id?[a,b]:[b,a],key=pair.map(c=>c.id).join(':');
    if(pairs.has(key)){
      shared++;
      if(pair.some((c,j)=>c.uv.distanceTo(pairs.get(key)[j].uv)>1e-6))split++;
    }
    pairs.set(key,pair);
  });
  return {shared,split};
}

test('M-01 顶盖弯曲开口可用 F 封口，自动栅格恢复面带并保持连续 UV 和选区',async()=>{
  const {node,bytes}=await dorsalQuads();
  for(const n of [1,2,3,4,8,16]){
    const cut=await apply(node,'deleteElements',{mode:'face',...parts(Array.from({length:n},(_,i)=>2*i))},bytes);
    const open=loadPart(unpack(cut.bytes),node);
    const edge=boundary([...open.faces.values()]).flatMap(pair=>pair.map(c=>open.renderIds.indexOf(c.id)));
    for(const type of ['fillEdges','gridFill']){
      const result=await apply(node,type,type==='gridFill'?{edge}:parts(edge),cut.bytes);
      const mesh=loadPart(unpack(result.bytes),node),info=inspectObject(result.bytes,node);
      assert.equal(info.boundary+info.nonManifold+info.winding+info.degenerate,0);
      const added=[...mesh.faces.values()].slice(open.faces.size);
      const selected=new Set(result.selection.triangles.map(i=>mesh.triFaces[i]));
      assert.deepEqual([...selected].map(i=>mesh.faces.get(i)),added);
      assert.ok(result.selection.edges.length>=edge.length);
      if(type==='fillEdges'){assert.equal(added.length,1);continue;}
      assert.equal(internalUV(added).split,0);
      if(n<=4){
        assert.equal(added.length,n);
        for(const f of added)for(const [i,c] of f.entries()){
          const angle=f[(i+1)%4].p.clone().sub(c.p).angleTo(f[(i+3)%4].p.clone().sub(c.p));
          assert.ok(angle>Math.PI/3&&angle<2*Math.PI/3);
        }
      }
    }
  }
});

test('M-01 三向与四向倒角交汇沿四边面延续，奇数段只在三向中心留三角面',async()=>{
  const {node,bytes}=await dorsalQuads(),m=loadPart(unpack(bytes),node);
  for(const [count,tris,quads] of [[2,2,183],[4,6,225],[8,8,294],[16,12,426]]){
    const edges=new Map();
    for(const face of [...m.faces.values()].slice(0,count))face.forEach(({id:a},i)=>{
      const b=face[(i+1)%4].id;
      edges.set([a,b].sort((x,y)=>x-y).join(':'),[a,b]);
    });
    const edge=[...edges.values()].flat().map(id=>m.renderIds.indexOf(id));
    const op={type:'bevel',node,primitive:0,edge,mm:.1,segments:3};
    const result=await apply(node,'bevel',op,bytes);
    const faces=[...loadPart(unpack(result.bytes),node).faces.values()];
    assert.equal(faces.filter(f=>f.length===3).length,tris);
    assert.equal(faces.filter(f=>f.length===4).length,quads);
    assert.equal(faces.length,tris+quads);
    const even=await evaluateMesh(result.bytes,{index:result.steps.length-1,operation:{...op,segments:4}});
    assert.ok([...loadPart(unpack(even.bytes),node).faces.values()].every(f=>f.length===4));
    for(const {bytes,selection} of [result,even]){
      const info=inspectObject(bytes,node);
      assert.equal(info.boundary+info.nonManifold+info.winding+info.degenerate+info.duplicate,0);
      assert.ok(selection.edges.length>edge.length);
    }
  }
});

test('M-01 顶盖内插和挤出侧壁、线束开放边挤出保留相连的侧面 UV',async()=>{
  const {node,bytes}=await dorsalQuads();
  for(const type of ['inset','extrude'])for(const n of [1,4]){
    const triangles=Array.from({length:n},(_,i)=>2*i);
    const result=await apply(node,type,{mm:.1,triangles},bytes);
    const mesh=loadPart(unpack(result.bytes),node),walls=[...mesh.faces.values()].slice(150);
    assert.deepEqual(internalUV(walls),{shared:2*n+2,split:0});
    for(const f of walls){
      const area=f.reduce((a,c,i)=>a+c.uv.cross(f[(i+1)%f.length].uv),0);
      assert.ok(Math.abs(area)>1e-12);
    }
  }
  const wire=nodeFor('LF_Harness');
  const result=await apply(wire,'extrudeEdges',{...parts([7,6,6,5]),offset:[0,-.001,0]});
  assert.deepEqual(internalUV([...loadPart(unpack(result.bytes),wire).faces.values()].slice(-2)),{shared:1,split:0});
});

function patchEdges(mesh,faces){
  const pairs=new Map();
  for(const face of faces)face.forEach(({id:a},i)=>{
    const b=face[(i+1)%face.length].id;
    pairs.set([Math.min(a,b),Math.max(a,b)].join(':'),[a,b].map(id=>mesh.renderIds.indexOf(id)));
  });
  return [...pairs.values()];
}

test('M-01 顶盖局部细分保留共线切点，三边细分在不同朝向按奇偶段收口',async()=>{
  const {node,bytes}=await dorsalQuads(),mesh=loadPart(unpack(bytes),node);
  const faces=[...mesh.faces.values()],edges=patchEdges(mesh,[faces[0]]);
  for(const count of [2,3,4,5,8,16]){
    for(let gap=0;gap<4;gap++){
      const result=await apply(node,'subdivideEdges',{count,...parts(edges.filter((_,i)=>i!==gap).flat())},bytes);
      const out=loadPart(unpack(result.bytes),node);
      const patch=[...new Set(result.selection.triangles.map(i=>out.triFaces[i]))].map(id=>out.faces.get(id));
      assert.ok(patch.every(f=>[3,4].includes(f.length)));
      assert.equal(patch.filter(f=>f.length===3).length,2+count%2);
      assert.equal(patch.length,2*Math.ceil(count/2)+Math.floor(count/2)+2);
      const scan=inspectObject(result.bytes,node);
      assert.equal(scan.winding+scan.boundary+scan.nonManifold+scan.degenerate,0);
    }
  }
});

test('M-01 四面各切三次后内部边和顶点全部选中，可继续标缝',async()=>{
  const {node,bytes}=await dorsalQuads(),mesh=loadPart(unpack(bytes),node);
  const edges=patchEdges(mesh,[...mesh.faces.values()].slice(0,4));
  const result=await apply(node,'subdivideEdges',{count:3,...parts(edges.flat())},bytes);
  const out=loadPart(unpack(result.bytes),node);
  const selected=[...new Set(result.selection.triangles.map(i=>out.triFaces[i]))];
  assert.equal(selected.length,64);
  const expected=patchEdges(out,selected.map(id=>out.faces.get(id)));
  const {vertices,edges:rows}=result.selection;
  assert.equal(vertices.length,85);
  assert.equal(rows.length/2,148);
  const key=([a,b])=>[Math.min(a,b),Math.max(a,b)].join(':');
  assert.deepEqual(new Set(expected.map(key)),new Set(Array.from({length:rows.length/2},(_,i)=>key(rows.slice(i*2,i*2+2)))));
  const marked=await apply(node,'markSeam',parts(rows),result.bytes);
  assert.equal(loadPart(unpack(marked.bytes),node).seams.length,148);
});

test('M-01 线束桥接的多段侧面共用连续 UV，原有贴图坐标不变',async()=>{
  const node=nodeFor('LF_Harness'),before=[...loadPart(file,node).faces.values()];
  for(const segments of [1,3,5])for(const end of [[196,197,197,198],[196,197]]){
    const result=await apply(node,'bridgeEdges',{...parts([7,6,6,5,...end]),segments,ease:end.length===2});
    const faces=[...loadPart(unpack(result.bytes),node).faces.values()];
    const band=faces.slice(before.length);
    assert.equal(band.length,2*segments);
    assert.deepEqual(internalUV(band),{shared:3*segments-2,split:0});
    for(const f of band){
      const area=f.reduce((a,c,i)=>a+c.uv.cross(f[(i+1)%f.length].uv),0);
      assert.ok(area < -1e-12);
    }
    for(const [i,f] of before.entries())assert.deepEqual(faces[i].map(c=>c.uv),f.map(c=>c.uv));
  }
});

test('M-01 顶盖多个独立开口按 F 一次补齐，边与顶点选区都保留，缺边时整体拒绝',async()=>{
  const {node,bytes}=await dorsalQuads();
  for(const selected of [[0,48],[0,48,180],[0,2,4,48,180]]){
    const cut=await apply(node,'deleteElements',{mode:'face',...parts(selected)},bytes);
    const open=loadPart(unpack(cut.bytes),node),edges=boundary([...open.faces.values()])
      .flatMap(pair=>pair.map(c=>open.renderIds.indexOf(c.id)));
    await assert.rejects(apply(node,'fillEdges',parts(edges.slice(2)),cut.bytes),/闭合/);
    const vertices=[...new Set(edges)];
    for(const [type,picks] of [['fillEdges',edges],['fillVertices',vertices]]){
      const result=await apply(node,type,parts(picks),cut.bytes);
      const info=inspectObject(result.bytes,node),mesh=loadPart(unpack(result.bytes),node);
      assert.equal(info.boundary+info.winding+info.nonManifold+info.degenerate+info.duplicate,0);
      const added=[...mesh.faces.keys()].slice(open.faces.size);
      assert.equal(added.length,Math.min(selected.length,3));
      assert.deepEqual([...new Set(result.selection.triangles.map(i=>mesh.triFaces[i]))],added);
      assert.equal((result.selection.edges??result.selection.vertices).length,picks.length);
      assert.equal(result.steps.length,cut.steps.length+1);
    }
  }
});

test('M-01 阵列重算和应用保留顶点位移，移除已改过的副本会中止',async()=>{
  const node=nodeFor('Dorsal');
  const array=count=>({node,type:'array',count,axis:'X',mm:400,primitive:0});
  const a=(await evaluateMesh(source,{operation:array(2)})).bytes;
  const part=doc=>doc.meshes[doc.nodes[node].mesh].primitives[0];
  const positions=file=>rows(file,part(file.doc).attributes.POSITION,'VEC3');
  function shift(bytes,index){
    const file=unpack(bytes),{doc,bin}=file,out=writer(doc,bin),p=part(doc);
    const pos=positions(file);
    pos.at(index)[1]+=.0003;
    const POSITION=out.attribute(pos.flat(),'VEC3',5126,doc.accessors[p.attributes.POSITION].extras);
    doc.nodes[node].mesh=doc.meshes.push({primitives:[{...p,attributes:{...p.attributes,POSITION}}]})-1;
    return out.finish();
  }
  const baked=shift(a,0);
  const larger=(await evaluateMesh(a,{index:0,operation:array(3)},baked)).bytes;
  const expected=positions(unpack(baked))[0];
  for(const b of [larger,(await evaluateMesh(larger,{index:0,operation:array(2)})).bytes,
    (await evaluateMesh(a,{stack:{action:'apply',node,index:0}},baked)).bytes,
    (await evaluateMesh(a,{stack:{action:'duplicate',node,index:0}},baked)).bytes]){
    assert.deepEqual(positions(unpack(b))[0],expected);
  }
  await assert.rejects(evaluateMesh(larger,{index:0,operation:array(2)},shift(larger,positions(unpack(a)).length)),/顶点/);
});

test('M-01 四只脚垫分别按自身拓扑计算比例编辑，共用一次确认',async()=>{
  const {BufferGeometry,Float32BufferAttribute,Mesh,Matrix4,Vector3}=await import('three');
  const {createDeformation}=await import('../public/model-deformation.mjs');
  const primitives=['RF_Sole','LF_Sole','RR_Sole','LR_Sole'].map((name,mesh)=>{
    const owner=nodeFor(name),p=file.doc.meshes[file.doc.nodes[owner].mesh].primitives[0];
    const geometry=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(rows(file,p.attributes.POSITION,'VEC3').flat(),3));
    const object=new Mesh(geometry);object.matrixWorld.copy(worldMatrix(file.doc,owner));
    const vertices=Array.from({length:geometry.attributes.position.count},(_,i)=>i);
    const faceTriangles=p.indices==null?vertices:rows(file,p.indices,'SCALAR',true);
    geometry.setIndex(faceTriangles);
    const faceBoundaries=[],faceSpans=[];
    for(let i=0;i<faceTriangles.length;i+=3){
      const [a,b,c]=faceTriangles.slice(i,i+3);
      faceBoundaries.push(a,b,b,c,c,a);faceSpans.push(i/3+1,i+3);
    }
    return {mesh,owner,object,geometry,topology:{vertices,faceTriangles,faceBoundaries,faceSpans}};
  });
  const run=parts=>{
    const seeds=parts.map(p=>({mesh:p.mesh,indices:[0]}));
    const plan=createDeformation({context:{updateModelBounds(){}},primitives:parts,seeds,mode:'proportional',edit:m=>m.geometry});
    plan.soften(new Matrix4().makeTranslation(0,.001,0),new Vector3(),false,.02,0);
    return plan.finish(true).targets;
  };
  const before=primitives.map(p=>p.geometry.attributes.position.array.slice());
  const expected=primitives.flatMap(p=>run([p]));
  primitives.forEach((p,i)=>p.geometry.attributes.position.array.set(before[i]));
  assert.equal(expected.length,4);
  assert.deepEqual(run(primitives),expected);
});

test('M-01 自动四边面只在副本分开扶手上接触的独立壳体',async()=>{
  for(const name of ['Rail_L','Rail_R']){
    const node=nodeFor(name);
    const r=await apply(node,'autoQuad',{});
    const result=unpack(r.bytes);
    assert.throws(()=>boundary([...loadPart(result,node).faces.values()]),/非流形/);
    for(const i of [0,1]){
      const m=loadPart(result,r.selection.node,i);
      assert.equal(m.material,loadPart(file,node,i).material);
      assert.ok([...m.faces.values()].every(f=>f.length===4));
      assert.equal(boundary([...m.faces.values()]).length,0);
    }
  }
});

test('M-01 双阵列按实例重排，局部顶点与 UV 留在原来的副本',async()=>{
  const node=nodeFor('Dorsal'),axis=(axis,count)=>({type:'array',node,primitive:0,axis,mm:400,count});
  const a=await evaluateMesh(source,{operation:axis('X',2)});
  const b=await evaluateMesh(a.bytes,{operation:axis('Y',3)});
  const {doc,bin}=unpack(b.bytes),obj=doc.nodes[node],primitive=doc.meshes[obj.mesh].primitives[0];
  const points=rows({doc,bin},primitive.attributes.POSITION,'VEC3'),unit=points.length/6;
  const out=writer(doc,bin),copy=structuredClone(doc.meshes[obj.mesh]);
  points[unit][2]+=.0002;
  copy.primitives[0].attributes.POSITION=out.attribute(points.flat(),'VEC3',5126);
  obj.mesh=doc.meshes.push(copy)-1;
  const material=doc.materials[primitive.material].name;
  const layout=readUVLayout(unpack(b.bytes),material).layout.find(m=>m.node===node);
  const id=layout.vertices.length/6;
  const edit=await evaluateMesh(b.bytes,{operation:{type:'uvEdit',material,
    changes:[{node,primitive:0,points:[[id,.31,.26]]}]}},out.finish());
  const sample=(bytes,n)=>{
    const f=unpack(bytes),attr=f.doc.meshes[f.doc.nodes[node].mesh].primitives[0].attributes;
    return [rows(f,attr.POSITION,'VEC3'),rows(f,attr.TEXCOORD_0,'VEC2')].map(a=>a.slice(n*unit,n*unit+unit));
  };
  const expected=sample(edit.bytes,1);
  assert.ok(expected[1].some(([u,v])=>Math.abs(u-.31)<1e-6&&Math.abs(v-.26)<1e-6));
  const moved=await evaluateMesh(edit.bytes,{stack:{action:'move',node,index:0,to:1}});
  assert.deepEqual(sample(moved.bytes,3),expected);
  const resized=await evaluateMesh(moved.bytes,{index:0,operation:axis('Y',4)});
  assert.deepEqual(sample(resized.bytes,4),expected);
  const back=await evaluateMesh(resized.bytes,{index:1,operation:axis('X',2),move:-1});
  assert.deepEqual(sample(back.bytes,1),expected);
});

test('M-01 几何节点可重放、改参并按面积散布，保持原有材质和 UV',async()=>{
  const node=nodeFor('Dorsal'),cutter=nodeFor('Cowl');
  const operation={type:'geometryNodes',node,cutter,graph:[
    {type:'scatter',count:5,seed:77},{type:'randomize',seed:11,angle:30,scale:.2}
  ]};
  const result=await evaluateMesh(source,{operation});
  const repeat=await evaluateMesh(source,{operation});
  assert.ok(result.bytes.equals(repeat.bytes));
  const geometry=bytes=>{
    const f=unpack(bytes),p=f.doc.meshes[f.doc.nodes[node].mesh].primitives[0];
    const uv=rows(f,p.attributes.TEXCOORD_0,'VEC2'),points=rows(f,p.attributes.POSITION,'VEC3');
    const ids=p.indices==null?uv.map((_,i)=>i):rows(f,p.indices,'SCALAR',true);
    return [p.material,Array.from(ids,i=>uv[i]),Array.from(ids,i=>points[i])];
  };
  const [material,uv]=geometry(source),[next,layout,positions]=geometry(result.bytes);
  assert.equal(material,next);
  assert.equal(layout.length,uv.length*5);
  assert.deepEqual(layout.slice(0,uv.length),uv);
  assert.notDeepEqual(positions[0],positions[uv.length]);
  const ring={...operation,graph:[{type:'ring',radius:25,count:3}]};
  const changed=await evaluateMesh(result.bytes,{index:0,operation:ring});
  assert.equal(geometry(changed.bytes)[1].length,uv.length*3);
  await assert.rejects(()=>evaluateMesh(source,{operation:{...operation,graph:[{type:'ring',count:1e9,radius:2}]}}),/预算/);
});

test('M-01 共享实例只传一份网格，保存后按需独立编辑，重算保留编号',async()=>{
  const node=nodeFor('Dorsal'),graph=[{type:'ring',count:12,radius:200}],operation={type:'geometryNodes',node,graph,shared:true};
  const preview=await evaluateMesh(source,{operation,preview:true,previewEncoding:'binary32',gpuInstances:true});
  const {matrices,indices}=preview.visibleParts[0].packed;
  assert.equal(matrices.length,12*16);
  const result=await evaluateMesh(source,{operation});
  const saved=unpack(result.bytes),first=saved.doc.nodes[node],other=file.doc.nodes.length;
  assert.equal(result.faceCount,preview.faceCount);
  assert.equal(indices.length/3*12,result.faceCount);
  assert.equal(saved.doc.nodes.length,other+11);
  assert.equal(saved.doc.nodes[other].mesh,first.mesh);
  for(let i=0;i<12;i++){
    const m=worldMatrix(saved.doc,i===0?node:other+i-1);
    const expected=worldMatrix(file.doc,node);
    expected.multiply(m.clone().fromArray(matrices,i*16));
    assert.ok(expected.elements.every((v,k)=>Math.abs(v-m.elements[k])<1e-5));
  }
  const changed=await apply(other,'array',{axis:'X',mm:50,count:2},result.bytes);
  const c=unpack(changed.bytes);
  assert.notEqual(c.doc.nodes[node].mesh,c.doc.nodes[other].mesh);
  assert.equal(c.doc.nodes[node].mesh,c.doc.nodes[other+1].mesh);
  await assert.rejects(()=>evaluateMesh(changed.bytes,{index:0,operation:{...operation,graph:[{...graph[0],count:3}]}}),/编号/);
});

test('M-01 新面能利用小于 1/128 的空隙，满图时独立，原 UV 保持不变',async()=>{
  const node=nodeFor('Dorsal'),operation={type:'extrude',node,triangles:[22],mm:1};
  for(const end of [.995,1]){
    const data=unpack(source),{doc}=data,out=writer(doc,data.bin);
    const p=doc.meshes[doc.nodes[node].mesh].primitives[0];
    p.material=doc.materials.push({name:'UV test'})-1;
    const uv=rows(data,p.attributes.TEXCOORD_0,'VEC2');
    uv[0]=[0,0];uv[6]=[0,1];uv[1]=[end,0];uv[7]=[end,1];
    p.attributes.TEXCOORD_0=out.attribute(uv.flat(),'VEC2',5126);
    const bytes=out.finish(),result=await evaluateMesh(bytes,{operation});
    assert.equal(!!result.isolatedUV,end===1);
    assert.ok(!result.temporaryUV);
    const before=loadPart(unpack(bytes),node,0),after=loadPart(unpack(result.bytes),node,0);
    for(const id of [0,1])assert.deepEqual(after.faces.get(id).map(c=>c.uv),before.faces.get(id).map(c=>c.uv));
    const walls=end===1?loadPart(unpack(result.bytes),node,1):after;
    if(end===1)assert.notEqual(walls.material,after.material);
    else for(const face of [...walls.faces.values()].slice(before.faces.size))assert.ok(face.every(c=>c.uv.x>end));
  }
});

test('M-01 阵列改间距和数量时按来源恢复选面，丢失部分需确认，重叠位置不串号',async()=>{
  const node=nodeFor('Dorsal'),array={type:'array',node,axis:'X',mm:400,count:3};
  const n=loadPart(file,node,0).triFaces.length;
  const a=await evaluateMesh(source,{operation:array});
  const b=await evaluateMesh(a.bytes,{operation:{type:'inset',mm:.05,node,triangles:[n+22,2*n+22]}});
  const change={operation:{...array,count:2,mm:800},index:0};
  await assert.rejects(evaluateMesh(b.bytes,change),/第 2 步.*缺失 1 项，可保留 1 项/);
  const c=await evaluateMesh(b.bytes,{...change,recoverSelection:true});
  assert.deepEqual(meshHistory(c.bytes)[1].triangles,[n+22]);
  assert.deepEqual(meshHistory(b.bytes)[1].triangles,[n+22,2*n+22]);
  const d=await evaluateMesh(c.bytes,{index:0,operation:{...array,mm:435}});
  assert.deepEqual(meshHistory(d.bytes)[1].triangles,[n+22]);
});

test('M-01 上盖带骨架和形态动画挤出后仍保留可播放的权重和顶点增量',async()=>{
  const node=nodeFor('Dorsal'),{doc,bin}=unpack(source),out=writer(doc,bin);
  const mesh=doc.meshes[doc.nodes[node].mesh],part=mesh.primitives[0];
  const count=doc.accessors[part.attributes.POSITION].count;
  const joint=doc.nodes.push({name:'Joint'})-1;
  doc.scenes[0].nodes.push(joint);
  doc.skins=[{joints:[joint]}];doc.nodes[node].skin=0;
  part.attributes.JOINTS_0=out.attribute(new Uint16Array(count*4),'VEC4',5123);
  part.attributes.WEIGHTS_0=out.attribute(Array.from({length:count*4},(_,i)=>+(i%4===0)),'VEC4',5126);
  mesh.weights=[0];
  part.targets=[{POSITION:out.attribute(Array.from({length:count*3},(_,i)=>i%3===1?.02:0),'VEC3',5126)}];
  doc.animations=[{samplers:[{input:out.attribute([0,1],'SCALAR',5126),output:out.attribute([0,1],'SCALAR',5126)}],
    channels:[{sampler:0,target:{node,path:'weights'}}]}];
  // External texture decoding is irrelevant to the animation mixer.
  doc.materials=doc.materials.map(({name})=>({name}));
  const {bytes}=await apply(node,'extrude',{triangles:[22],mm:1},out.finish());
  const result=unpack(bytes),d=result.doc,p=d.meshes[d.nodes[node].mesh].primitives[0];
  assert.deepEqual(d.skins,doc.skins);assert.deepEqual(d.animations,doc.animations);
  for(const attr of [p.attributes.JOINTS_0,p.attributes.WEIGHTS_0,p.targets[0].POSITION])
    assert.equal(d.accessors[attr].count,d.accessors[p.attributes.POSITION].count);
  assert.ok(d.accessors[p.attributes.POSITION].count>count);
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {AnimationMixer}=await import('three');
  const gltf=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
  const mixer=new AnimationMixer(gltf.scene);
  mixer.clipAction(gltf.animations[0]).play();
  mixer.setTime(.5);
  const animated=gltf.scene.getObjectByName('Dorsal');
  assert.ok(animated.isSkinnedMesh);
  assert.equal(animated.skeleton.bones[0].name,'Joint');
  assert.equal(animated.morphTargetInfluences[0],.5);
  const data=loadPart(result,node,0);
  for(const face of data.faces.values())for(const {extra} of face){
    assert.deepEqual(extra.WEIGHTS_0,[1,0,0,0]);
    assert.ok(Math.abs(extra.$morph_0_POSITION[1]-.02)<1e-6);
  }
});

test('M-01 阵列改数量、间距后保留副本顶点局部位移，删除目标时拒绝重放',async()=>{
  const node=nodeFor('Dorsal'),array={type:'array',node,axis:'X',mm:400,count:3};
  const a=await evaluateMesh(source,{operation:array});
  const positions=bytes=>{
    const f=unpack(bytes),p=f.doc.meshes[f.doc.nodes[node].mesh].primitives[0];
    return rows(f,p.attributes.POSITION,'VEC3');
  };
  const pts=positions(a.bytes),row=pts.length/3*2,xyz=pts[row].slice();
  xyz[2]+=.001;
  const b=await apply(node,'vertexPatch',{moves:[[row,xyz]]},a.bytes);
  for(const count of [3,4]){
    const operation={...array,count,mm:600};
    const c=await evaluateMesh(b.bytes,{index:0,operation});
    const baseline=positions((await evaluateMesh(source,{operation})).bytes);
    const points=positions(c.bytes);
    assert.equal(points.length,baseline.length);
    assert.ok(Math.abs(points[row][0]-baseline[row][0])<1e-6);
    assert.ok(Math.abs(points[row][2]-baseline[row][2]-.001)<1e-6);
    assert.deepEqual(points[0],baseline[0]);
    assert.equal(meshHistory(c.bytes).length,2);
  }
  await assert.rejects(evaluateMesh(b.bytes,{index:0,operation:{...array,count:2},recoverSelection:true}),/第 2 步/);
  assert.equal(meshHistory(b.bytes)[0].count,3);
});
