import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,writer,rows,boundary,triangles,encodeMesh,worldMatrix} from '../mesh-glb.mjs';
import {Vector2,Vector3,Matrix3} from 'three';
import {chartFaces,editMesh} from '../mesh-operators.mjs';
import {previewGeometry} from '../mesh-preview.mjs';
import {combinePrimitives} from '../mesh-boolean.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','盖板']);
const edit=(bytes,operation,index)=>evaluateMesh(bytes,{operation:{node:0,primitive:0,...operation},index});
const part=bytes=>loadPart(unpack(bytes),0);
function volume(mesh){
  let v=0;
  for(const f of mesh.faces.values())for(const [a,b,c] of triangles(f))v+=f[a].p.dot(f[b].p.clone().cross(f[c].p))/6;
  return v;
}
function near(actual,wanted){assert.ok(Math.abs(actual-wanted)<1e-5,`${actual} != ${wanted}`);}
test('成对三角形还原四边面时保留首条外边、分缝 UV 和原始三角索引',()=>{
  const read=(a,b=[6,4,5])=>{
    const doc={nodes:[{mesh:0}],meshes:[],accessors:[],bufferViews:[],buffers:[{}]};
    const out=writer(doc,Buffer.alloc(0)),points=[0,0,0,1,0,0,1,1,0,0,1,0];
    const attributes={POSITION:out.attribute([...points,...points],'VEC3',5126),
      TEXCOORD_0:out.attribute(Array.from({length:8},(_,i)=>[i,0]).flat(),'VEC2',5126)};
    doc.meshes.push({primitives:[{attributes,indices:out.attribute([...a,...b],'SCALAR',5125),
      extras:{arachneFaceGroups:[7,7]}}]});
    return part(out.finish()).faces.get(7);
  };
  for(const [tri,uv,source] of [
    [[0,2,3],[2,3,4,5],[[2,0,1],[0,2,3]]],
    [[3,0,2],[3,4,5,2],[[0,1,3],[3,1,2]]],
    [[2,3,0],[2,3,4,5],[[0,1,2],[0,2,3]]]
  ]){
    const face=read(tri);
    assert.deepEqual(face.map(c=>c.uv.x),uv);
    assert.deepEqual(face.sourceTriangles,source);
  }
  assert.throws(()=>read([0,2,3],[4,6,5]),/面绕序/);
});
test('四边面与三角面混合写入时，索引、分缝角点和法线使用同一行号',()=>{
  const doc={nodes:[{mesh:0}],meshes:[],accessors:[],bufferViews:[],buffers:[{}]};
  const out=writer(doc,Buffer.alloc(0));
  const corner=(id,x,y)=>({id,p:new Vector3(x,y,0),uv:new Vector2(x,y)});
  const quad=[corner(0,0,0),corner(1,1,0),corner(2,1,1),corner(3,0,1)];
  quad.sourceTriangles=[[2,3,0],[0,1,2]];
  const tri=[corner(1,1,0),corner(4,2,0),corner(2,1,1)];
  tri[0].uv.x=.25;tri[0].n=new Vector3(0,1,0);
  const p=encodeMesh({faces:new Map([[10,quad],[32,tri]])},out);
  doc.meshes.push({primitives:[p]});
  const file=unpack(out.finish());
  assert.deepEqual(rows(file,p.indices,'SCALAR',true),[2,3,0,0,1,2,4,5,6]);
  assert.deepEqual(p.extras.arachneFaceGroups,[0,0,2]);
  const mesh=loadPart(file,0);
  assert.deepEqual(mesh.renderIds,[0,1,2,3,1,5,2]);
  assert.deepEqual(mesh.faces.get(2)[0].uv.toArray(),[.25,0]);
  assert.deepEqual(mesh.faces.get(2)[0].n.toArray(),[0,1,0]);
  assert.deepEqual(mesh.faces.get(2)[1].n.toArray(),[0,0,1]);
});
test('跨材质合并保留同位置的独立顶点，并用首个材质中最后一个源编号连接后续接缝',()=>{
  const corner=(id,x)=>({id,p:new Vector3(x,0,0)});
  const piece=face=>({faces:new Map([[12,face]])});
  const parts=[
    piece([corner(42,-0),corner(81,0),corner(73,1)]),
    piece([corner(0,0),corner(1,0),corner(2,1+Number.EPSILON)]),
    piece([corner(2,-0),corner(3,1),corner(4,1+Number.EPSILON)])
  ];
  const merged=combinePrimitives(parts);
  assert.equal(merged.nextVertex,4);
  assert.deepEqual([...merged.faces.values()].map(f=>f.map(c=>c.id)),[[0,1,2],[1,1,3],[1,2,3]]);
  assert.deepEqual(merged.bindings.map(b=>[...b.local.values()]),[[0,1,2],[1,1,3],[1,2,3]]);
  assert.deepEqual([...merged.slots.values()],[0,1,2]);
  assert.equal(parts[0].faces.get(12)[0].id,42);
});
test('10 mm 区域挤出保留未选面 UV、材质和接缝连接；零距离拒绝',async()=>{
  const bytes=cube(),before=part(bytes),op={type:'extrude',mm:10,triangles:[0,1]};
  const result=await edit(bytes,op),after=part(result.bytes);
  assert.equal(after.faces.size,10);assert.equal(after.material,before.material);
  const coords=f=>f.map(c=>[...c.p.toArray(),...c.uv.toArray()].join(',')).sort();
  assert.deepEqual(coords([...after.faces.values()][1]),coords([...before.faces.values()][1]));
  assert.equal(boundary([...after.faces.values()]).length,0);near(volume(after)-volume(before),.04);
  assert.deepEqual((await edit(bytes,op)).bytes,result.bytes);
  await assert.rejects(edit(bytes,{...op,mm:0}));await assert.rejects(edit(bytes,{...op,triangles:[999]}));
  const plane=execFileSync(paintToolsExecutable(),['primitive-glb','plane','薄板']);
  for(const mm of [10,-10]){
    const solid=part((await edit(plane,{...op,mm})).bytes);
    assert.equal(boundary([...solid.faces.values()]).length,0);near(volume(solid),.04);
  }
});
test('内插后下挤形成凹槽，倒角和环切保持封闭',async()=>{
  const bytes=cube(),inset=await edit(bytes,{type:'inset',mm:200,triangles:[0]});
  const lid=await edit(inset.bytes,{type:'extrude',mm:-100,triangles:[0]});
  const m=part(lid.bytes);near(volume(m),8-1.6*1.6*.1);assert.equal(boundary([...m.faces.values()]).length,0);
  for(const op of [{type:'bevel',edge:[0,2],mm:25,segments:4},{type:'loop',edge:[0,2],factor:.3}]){
    const m=part((await edit(bytes,op)).bytes);
    assert.equal(boundary([...m.faces.values()]).length,0);assert.ok(volume(m)<=8.00001);
  }
  await assert.rejects(edit(bytes,{type:'inset',mm:1200,triangles:[0]}));
});
test('环切区分高编号顶点的相邻有向边，只拒绝切线经过的非流形边',()=>{
  for(const n of [8,2**27]){
    const face=(...ids)=>ids.map(id=>({id,p:new Vector3(id,0,0),uv:new Vector2()}));
    const start=face(n-1,0,2,3),other=face(n-1,1,4,5);
    const op={type:'loop',edge:[0,1],factor:.5};
    const source=extra=>({faces:new Map([start,other,extra].entries()),renderIds:[n-1,0],nextFace:3,nextVertex:n});
    const mesh=source(other);
    assert.deepEqual(editMesh(mesh,op).get(0),[[n,n+1]]);
    assert.equal(mesh.faces.size,4);
    assert.throws(()=>editMesh(source(start),op),/非流形边/);
  }
});
test('多次环切保持封闭，滑移与数量可重算',async()=>{
  const op={type:'loop',edge:[0,2],factor:.3,count:3};
  const result=await edit(cube(),op),mesh=part(result.bytes);
  assert.equal(result.selection.edges.length,24);
  const marked=await edit(result.bytes,{type:'markSeam',parts:[{primitive:0,selected:result.selection.edges}]});
  assert.equal(part(marked.bytes).seams.length,12);
  assert.equal(mesh.faces.size,18);near(volume(mesh),8);
  assert.equal(boundary([...mesh.faces.values()]).length,0);
  assert.equal(part((await edit(result.bytes,{...op,count:2},0)).bytes).faces.size,14);
  await assert.rejects(edit(cube(),{...op,count:65}));
});
test('保存后修改阵列，镜像和间距随输入重新求值',async()=>{
  const array={type:'array',axis:'X',mm:3000,count:4},bytes=cube();
  const row=await edit(bytes,array),both=await edit(row.bytes,{type:'mirror',axis:'Z',mm:2000});
  const revised=await edit(both.bytes,{...array,count:6},0);
  assert.equal(part(revised.bytes).faces.size,6*6*2);
  assert.equal(meshHistory(revised.bytes)[0].count,6);
  near(volume(part(revised.bytes)),8*6*2);
  const propagated=await evaluateMesh(revised.bytes,{beforeModifiers:true,operation:{node:0,type:'extrude',triangles:[0],mm:10}});
  near(volume(part(propagated.bytes)),8.04*6*2);
  const slots=unpack((await edit(bytes,{...array,uniqueMaterial:true})).bytes).doc;
  assert.equal(new Set(slots.meshes[slots.nodes[0].mesh].primitives.map(p=>p.material)).size,4);
  const external=unpack(row.bytes);external.doc.nodes[0].name='新版固定件';
  const replacement=writer(external.doc,external.bin).finish();
  await assert.rejects(edit(replacement,array),/操作栈之后源模型已更新/);
  const reset=await evaluateMesh(replacement,{useCurrentMesh:true,operation:{node:0,type:'mirror',axis:'Z',mm:2000}});
  assert.equal(unpack(reset.bytes).doc.nodes[0].name,'新版固定件');
});
test('切割体阵列从六孔改八孔，保留原始操作并排除导出场景中的切割体',async()=>{
  const {doc,bin}=unpack(cube());doc.nodes[0].scale=[1,.05,.5];
  doc.nodes.push({mesh:0,name:'切割体',scale:[.03,.15,.04],translation:[-.75,0,0]});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish(),array={type:'array',node:1,axis:'X',mm:200,count:6};
  const row=await edit(bytes,array),shell=await edit(row.bytes,{type:'difference',cutter:1});
  const original=part(shell.bytes);
  const edge=[1,-1].map(z=>{
    const corner=[...original.faces.values()].flat().find(c=>c.p.x===-1&&c.p.y===-1&&c.p.z===z);
    return original.renderIds.indexOf(corner.id);
  });
  const beveled=await edit(shell.bytes,{type:'bevel',edge,mm:1,segments:1});
  const revised=await edit(beveled.bytes,{...array,count:8},0);
  assert.deepEqual(meshHistory(revised.bytes).map(s=>s.type),['array','difference','bevel']);
  assert.equal(boundary([...part(revised.bytes).faces.values()]).length,0);
  for(const [count,result] of [[6,shell],[8,await edit(shell.bytes,{...array,count:8},0)]]){
    const m=part(result.bytes);near(volume(m)*.025,.2-count*.06*.08*.1);
    assert.deepEqual(unpack(result.bytes).doc.scenes[0].nodes,[0]);assert.equal(boundary([...m.faces.values()]).length,0);
  }
});

test('凹槽允许回改宽度并保留深度',async()=>{
  const bytes=cube(),first={type:'inset',mm:50,triangles:[0]};
  const inset=await edit(bytes,first),groove=await edit(inset.bytes,{type:'extrude',mm:-10,triangles:inset.selection.triangles});
  const widened=await edit(groove.bytes,{...first,mm:60},0);
  near(volume(part(widened.bytes)),8-1.88**2*.01);
  assert.equal(meshHistory(widened.bytes)[1].mm,-10);
  assert.equal(boundary([...part(widened.bytes).faces.values()]).length,0);
});

test('UV 三角形仅占图集一半时，在空白半区安置新面',()=>{
  const corner=(x,y)=>({uv:new Vector2(x,y),p:new Vector3(x,y,0)});
  const triangle=[corner(0,0),corner(1,0),corner(0,1)];
  for(const shared of [true,false]){
    const fresh=[corner(0,0),corner(.1,0),corner(0,.1)];
    const mesh={faces:new Map([[1,fresh]]),reservedUv:[]};
    if(shared)mesh.reservedUv.push(triangle.map(c=>c.uv));else mesh.faces.set(0,triangle);
    chartFaces(mesh,[fresh]);assert.ok(fresh.every(c=>c.uv.x+c.uv.y>1));
  }
});

test('盖板整圈多段倒角构成封闭实体；开放四边面带也可滑移',async()=>{
  const bytes=cube(),m=part(bytes),face=[...m.faces.values()][0];
  const edge=face.flatMap((c,i)=>[m.renderIds.indexOf(c.id),m.renderIds.indexOf(face[(i+1)%face.length].id)]);
  const beveled=part((await edit(bytes,{type:'bevel',mm:40,segments:3,edge})).bytes);
  assert.equal(boundary([...beveled.faces.values()]).length,0);
  assert.ok(beveled.faces.size>10&&volume(beveled)<8);
  const plane=execFileSync(paintToolsExecutable(),['primitive-glb','plane','薄板']);
  const p=part(plane),side=[...p.faces.values()][0].slice(0,2).map(c=>p.renderIds.indexOf(c.id));
  const divided=part((await edit(plane,{type:'loop',edge:side,factor:.3})).bytes);
  assert.equal(divided.faces.size,2);
});

test('多材质拼缝可以参加布尔开孔，保留原材质槽和孔壁',async()=>{
  const bytes=cube(),file=unpack(bytes),out=writer(file.doc,file.bin);
  const m=part(bytes),faces=[...m.faces];
  file.doc.materials.push({...file.doc.materials[0],name:'侧壁'});
  file.doc.meshes[0].primitives=[faces.slice(0,3),faces.slice(3)].map((rows,i)=>
    encodeMesh({...m,faces:new Map(rows),material:i},out));
  file.doc.nodes.push({mesh:0,name:'多材质切割体',scale:[.3,2,.3]});file.doc.scenes[0].nodes.push(1);
  const result=await edit(out.finish(),{type:'difference',cutter:1});
  const after=unpack(result.bytes),parts=[0,1].map(i=>loadPart(after,0,i));
  assert.deepEqual(parts.map(p=>p.material),[0,1]);
  const solid=combinePrimitives(parts);
  assert.equal(boundary([...solid.faces.values()]).length,0);near(volume(solid),8-.6*.6*2);
});

test('交互预览超过 166666 个三角形仍返回完整索引、UV 和法线',()=>{
  const face=[{p:new Vector3(),uv:new Vector2()},{p:new Vector3(1,0,0),uv:new Vector2(1,0)},
    {p:new Vector3(0,1,0),uv:new Vector2(0,1)}];
  const count=166667,faces=new Map();for(let i=0;i<count;i++)faces.set(i,face);
  const preview=previewGeometry({faces},true);
  for(const [key,n] of Object.entries({positions:9,normals:9,uvs:6,indices:3}))
    assert.equal(Buffer.from(preview[key],'base64').length,count*n*4);
});

test('多物体按距离合并独立处理相同坐标，调整距离复用同一历史步骤',async()=>{
  const {seamModel}=await import('./mesh-seam-fixture.mjs');
  const {doc,bin}=unpack(seamModel(0));
  doc.nodes.push({mesh:0,name:'副本'});
  doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish();
  const targets=[0,1].map(node=>({node,primitive:0,vertices:[1,2,4,7]}));
  const operation={type:'weld',...targets[0],targets,mm:.1};
  const counted=await evaluateMesh(bytes,{operation,preview:true,countOnly:true});
  assert.equal(counted.mergedCount,4);
  const result=await evaluateMesh(bytes,{operation,weldStart:0});
  assert.equal(result.mergedCount,4);
  assert.deepEqual(result.selection.parts.map(p=>[p.node,p.vertices.length]),[[0,2],[1,2]]);
  const file=unpack(result.bytes);
  for(const node of [0,1]){
    const mesh=loadPart(file,node,0,true);
    assert.equal(new Set(mesh.renderIds).size,6);
    assert.deepEqual([...mesh.faces.values()].flat().map(c=>c.uv),[...loadPart(unpack(bytes),node,0,true).faces.values()].flat().map(c=>c.uv));
  }
  const adjusted=await evaluateMesh(result.bytes,{operation:{...operation,mm:.2},index:0});
  assert.equal(adjusted.steps.length,1);
  assert.equal(adjusted.mergedCount,4);
  await assert.rejects(evaluateMesh(bytes,{operation:{...operation,targets:[targets[0],targets[0]]}}),/重复/);
});

test('按距离焊接只处理选中点，预览与提交一致，UV 岛和原贴图独立保留',async()=>{
  const {seamModel}=await import('./mesh-seam-fixture.mjs');
  for(const gap of [.0005,0]){
    const bytes=seamModel(gap),operation={node:0,type:'weld',vertices:[1,2,4,7],mm:1};
    const count=async patch=>(await evaluateMesh(bytes,{preview:true,countOnly:true,operation:{...operation,...patch}})).mergedCount;
    assert.equal(await count({vertices:[4,7]}),0);
    assert.equal(await count({vertices:[1,2],useUnselected:true}),2);
    assert.equal(await count({vertices:[1],useUnselected:true}),1);
    const selectedSide={...operation,vertices:[1,2],useUnselected:true};
    const anchored=await edit(bytes,selectedSide);
    const positions=buf=>[...loadPart(unpack(buf),0,0,true).faces.values()].map(face=>face.map(c=>c.p.toArray()));
    const [moving,fixed]=positions(anchored.bytes);
    assert.deepEqual(fixed,positions(bytes)[1]);
    assert.equal(moving.filter(p=>fixed.some(q=>p.every((v,i)=>v===q[i]))).length,2);
    assert.equal(meshHistory(anchored.bytes)[0].useUnselected,true);
    const disabled=await edit(anchored.bytes,{...selectedSide,useUnselected:false},0);
    assert.deepEqual(positions(disabled.bytes),positions(bytes));
    assert.equal(new Set(part(disabled.bytes).renderIds).size,8);
    if(gap)assert.equal(await count({mm:.1}),0);
    assert.equal(await count({}),2);
    await assert.rejects(edit(bytes,{...operation,vertices:[4,7]}),/没有可合并/);
    const result=await edit(bytes,operation),out=unpack(result.bytes),source=unpack(bytes);
    const m=loadPart(out,0),[left,right]=[...m.faces.values()];
    const same=left.filter(c=>right.some(d=>d.id===c.id));
    assert.equal(same.length,2);assert.equal(m.faces.size,2);
    assert.ok(same.every(c=>Math.abs(c.uv.x-.4)<1e-6&&right.some(d=>c.id===d.id&&d.p.equals(c.p)&&Math.abs(d.uv.x-.6)<1e-6)));
    const pixels=file=>{const view=file.doc.bufferViews[file.doc.images[0].bufferView];return file.bin.subarray(view.byteOffset,view.byteOffset+view.byteLength);};
    assert.deepEqual(pixels(out),pixels(source));assert.deepEqual(out.doc.materials,source.doc.materials);
    assert.deepEqual(meshHistory(result.bytes)[0].vertices,operation.vertices);
  }
});

test('折叠接缝按自定义法线标记锐边，平滑只影响新焊缝，贴图与 UV 独立',async()=>{
  const {seamModel}=await import('./mesh-seam-fixture.mjs');
  const bytes=seamModel(.0005,{folded:true});
  const op={node:0,type:'weld',vertices:[1,2],useUnselected:true,mm:1};
  const corners=buf=>[...part(buf).faces.values()].flat();
  const source=corners(bytes);
  const smooth=await edit(bytes,{...op,sharpEdges:false});
  const sharp=await edit(smooth.bytes,{...op,sharpEdges:true},0);
  const a=corners(smooth.bytes),b=corners(sharp.bytes);
  assert.equal(part(sharp.bytes).sharpEdges.length,1);
  assert.equal(part(smooth.bytes).sharpEdges?.length??0,0);
  for(let i=0;i<8;i++){
    assert.ok(b[i].n.equals(source[i].n));assert.ok(b[i].p.equals(a[i].p));
    assert.ok(b[i].uv.equals(source[i].uv)&&a[i].uv.equals(source[i].uv));
    if([1,2,4,7].includes(i))assert.ok(a[i].n.distanceTo(b[i].n)>.1);
    else assert.ok(a[i].n.equals(b[i].n));
  }
  assert.ok(a[1].n.equals(a[4].n)&&a[2].n.equals(a[7].n));
  const noNormals=await edit(seamModel(.0005,{folded:true,normals:false}),{...op,sharpEdges:true});
  assert.equal(part(noNormals.bytes).sharpEdges?.length??0,0);
  const continuous=unpack(bytes),out=writer(continuous.doc,continuous.bin);
  continuous.doc.meshes[0].primitives[0].attributes.NORMAL=out.attribute(Array.from({length:8},()=>[0,1,0]).flat(),'VEC3',5126);
  const aligned=await edit(out.finish(),{...op,sharpEdges:true});
  assert.equal(part(aligned.bytes).sharpEdges?.length??0,0);
});

test('新增网格保留原几何与操作栈，重复添加后仍可单独编辑',async()=>{
  const original=await edit(cube(),{type:'inset',mm:100,triangles:[0]});
  const add=(bytes,shape)=>evaluateMesh(bytes,{operation:{type:'addPrimitive',shape,position:[2,3,4]}});
  const first=await add(original.bytes,'cube'),second=await add(first.bytes,'cube');
  const file=unpack(second.bytes),describe=(bytes,node)=>Array.from(loadPart(unpack(bytes),node).faces.values(),
    face=>face.map(c=>[...c.p.toArray(),...c.n.toArray(),...c.uv.toArray()]));
  assert.deepEqual(describe(second.bytes,0),describe(original.bytes,0));
  assert.deepEqual(file.doc.scenes[0].nodes,[0,1,2]);
  assert.deepEqual(file.doc.nodes[1].translation,[2,4,-3]);
  assert.deepEqual(file.doc.nodes.map(n=>n.name),['盖板','立方体','立方体.001']);
  assert.notEqual(file.doc.meshes[1].primitives[0].material,file.doc.meshes[2].primitives[0].material);
  for(const node of [1,2]){
    const material=file.doc.materials[file.doc.meshes[file.doc.nodes[node].mesh].primitives[0].material];
    assert.equal(material.extras.sourceMaterial,material.name);
  }
  const revised=await edit(second.bytes,{node:1,type:'extrude',mm:100,triangles:[0,1]});
  assert.notDeepEqual(describe(revised.bytes,1),describe(second.bytes,1));
  assert.deepEqual(describe(revised.bytes,2),describe(second.bytes,2));
  assert.deepEqual(meshHistory(revised.bytes).map(step=>step.type),['inset','addPrimitive','addPrimitive','extrude']);
});

test('吸附到中线以后按原顶点编号焊接，保留两侧 UV',async()=>{
  const {seamModel}=await import('./mesh-seam-fixture.mjs');
  const bytes=seamModel(.02),{doc,bin}=unpack(bytes);
  const out=writer(doc,bin),part=doc.meshes[0].primitives[0];
  const position=out.attribute([-1,0,1,0,0,1,0,0,-1,-1,0,-1,0,0,1,1,0,1,1,0,-1,0,0,-1],'VEC3',5126);
  doc.nodes[0].mesh=doc.meshes.push({primitives:[{...part,attributes:{...part.attributes,POSITION:position}}]})-1;
  const result=await evaluateMesh(bytes,{operation:{type:'weld',node:0,primitive:0,vertices:[1,2,4,7],mm:.0001}},out.finish());
  assert.equal(result.mergedCount,2);
  const [a,b]=[...loadPart(unpack(result.bytes),0,0,true).faces.values()];
  assert.equal(a.filter(x=>b.some(y=>x.id===y.id&&!x.uv.equals(y.uv))).length,2);
});

test('布尔并集和交集保留封闭边界，停用恢复两件原模型',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,name:'工具体',translation:[1,0,0]});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish();
  for(const [type,expected] of [['union',12],['intersection',4]]){
    const op={type,cutter:1},result=await edit(bytes,op),mesh=part(result.bytes);
    near(volume(mesh),expected);assert.equal(boundary([...mesh.faces.values()]).length,0);
    const reset=await edit(result.bytes,{...op,disabled:true},0);
    near(volume(part(reset.bytes)),8);assert.deepEqual(unpack(reset.bytes).doc.scenes[0].nodes,[0,1]);
  }
});
test('相邻阵列和镜像可重新排序，重开顺序与几何一致',async()=>{
  const row=await edit(cube(),{type:'array',count:2,axis:'X',mm:3000});
  const mirror={type:'mirror',axis:'X',mm:-2000,node:0};
  const both=await edit(row.bytes,mirror);
  const moved=await evaluateMesh(both.bytes,{operation:mirror,index:1,move:-1});
  assert.deepEqual(meshHistory(moved.bytes).map(s=>s.type),['mirror','array']);
  near(volume(part(moved.bytes)),32);
  await assert.rejects(evaluateMesh(moved.bytes,{operation:mirror,index:0,move:-1}));
});
test('新建圆柱体可回改段数和比例，不更改其他实例',async()=>{
  const op={type:'addPrimitive',shape:'cylinder'};
  const first=await evaluateMesh(cube(),{operation:op});
  const copies=await edit(first.bytes,{node:1,type:'array',axis:'X',mm:5000,count:2});
  const rebuilt=await evaluateMesh(copies.bytes,{index:0,operation:{...op,node:1,segments:12,scale:2}});
  assert.equal(loadPart(unpack(rebuilt.bytes),1,0,false,true).faces.size,28);
  const changed=await evaluateMesh(first.bytes,{index:0,operation:{...op,node:1,segments:12,scale:2}});
  const mesh=loadPart(unpack(changed.bytes),1,0,false,true);
  assert.equal(mesh.faces.size,14);
  near(Math.max(...Array.from(mesh.faces.values()).flat().map(c=>c.p.y)),2);
  near(volume(part(changed.bytes)),8);
});

test('两个物体一次挤出，各自保持封闭与选区，回改同时生效',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,name:'第二个',translation:[4,0,0]});doc.scenes[0].nodes.push(1);
  const op={type:'extrude',mm:100,targets:[0,1].map(node=>({node,primitive:0,triangles:[0]}))};
  const both=await edit(writer(doc,bin).finish(),op);
  const next=await edit(both.bytes,{...op,mm:200},0);
  for(const node of [0,1]){
    const m=loadPart(unpack(next.bytes),node);
    near(volume(m),8.8);assert.equal(boundary([...m.faces.values()]).length,0);
  }
  assert.deepEqual(next.selection.parts.map(p=>p.node),[0,1]);
});
test('折面整体内插与逐面内插可切换，跨材质保留接缝和材质',async()=>{
  const bytes=cube(),file=unpack(bytes),out=writer(file.doc,file.bin),m=part(bytes),faces=[...m.faces];
  file.doc.materials.push({...file.doc.materials[0],name:'侧壁'});
  file.doc.meshes[0].primitives=[faces.slice(0,3),faces.slice(3)].map((rows,i)=>
    encodeMesh({...m,faces:new Map(rows),material:i},out));
  const op={type:'inset',mm:50,targets:[0,1].map(primitive=>({node:0,primitive,triangles:[0]}))};
  const input=out.finish(),region=await edit(input,op);
  const individual=await edit(region.bytes,{...op,individual:true},0);
  const restored=await edit(individual.bytes,op,0);
  for(const [result,count] of [[region,12],[individual,14],[restored,12]]){
    const pieces=[0,1].map(i=>loadPart(unpack(result.bytes),0,i));
    assert.deepEqual(pieces.map(p=>p.material),[0,1]);
    if(count===12)assert.deepEqual(pieces.map(p=>p.faces.size),[6,6]);
    const merged=combinePrimitives(pieces);
    assert.equal(merged.faces.size,count);near(volume(merged),8);
    assert.equal(boundary([...merged.faces.values()]).length,0);
  }
  const old=unpack(individual.bytes),step=old.doc.asset.extras.arachneHardSurface.steps[0];
  delete step.regionInset;step.individual=false;
  const legacy=await edit(writer(old.doc,old.bin).finish(),{...op,mm:60},0);
  assert.equal(legacy.faceCount,14);
});

test('原生细分保留 UV 和封闭性，指定折痕改变边界轮廓',async()=>{
  const op={type:'subdivide',count:1};
  const smooth=part((await edit(cube(),op)).bytes);
  const sharp=part((await edit(cube(),{...op,edge:[0,2],factor:1})).bytes);
  assert.equal(sharp.faces.size,24);assert.equal(boundary([...sharp.faces.values()]).length,0);
  assert.ok(volume(sharp)>volume(smooth));
  assert.ok([...sharp.faces.values()].flat().every(c=>Number.isFinite(c.uv.x+c.uv.y)));
});
test('体素化生成独立副本，未改动原件',async()=>{
  const result=await edit(cube(),{type:'voxel',count:10});
  const m=loadPart(unpack(result.bytes),1);
  near(volume(part(result.bytes)),8);
  assert.equal(m.faces.size,600);assert.ok(volume(m)>7);
  assert.equal(boundary([...m.faces.values()]).length,0);
});
test('自定义法线、加权法线和动态拓扑长边切分可重开',async()=>{
  const bytes=cube(),m=part(bytes);
  const set=await edit(bytes,{type:'setNormals',axis:[0,1,0],triangles:[0]});
  assert.deepEqual([...part(set.bytes).faces.values()][0][0].n.toArray(),[0,1,0]);
  const weighted=await edit(bytes,{type:'weightedNormals'});
  near(Math.abs([...part(weighted.bytes).faces.values()][0][0].n.x),Math.sqrt(1/3));
  const p=[...m.faces.values()][0].find(c=>c.id===m.renderIds[0]).p;
  const dynamic=await edit(bytes,{type:'dynamic',vertices:[0],positions:p.clone().multiplyScalar(1.05).toArray(),mm:500});
  const out=part(dynamic.bytes);
  assert.ok(out.faces.size>6);assert.equal(boundary([...out.faces.values()]).length,0);
});

function splitCube(){
  const bytes=cube(),file=unpack(bytes),out=writer(file.doc,file.bin),m=part(bytes),faces=[...m.faces];
  file.doc.materials.push({...file.doc.materials[0],name:'侧面'});
  file.doc.meshes[0].primitives=[faces.slice(0,3),faces.slice(3)].map((rows,i)=>
    encodeMesh({...m,faces:new Map(rows),material:i,seams:[rows[0][1].slice(0,2).map(c=>c.id)]},out));
  return out.finish();
}

test('多材质网格整壳细分并继承缝合边',async()=>{
  const input=splitCube(),operation={node:0,type:'subdivide',count:2};
  const result=await edit(input,operation);
  const full=await evaluateMesh(input,{operation,preview:true});
  const fast=await evaluateMesh(input,{operation,preview:true,previewEncoding:'indexed32'});
  assert.equal(fast.faceCount,96);
  assert.deepEqual(fast.visibleParts.map(p=>[p.primitive,p.materialName,p.replaceNode]),
    full.visibleParts.map(p=>[p.primitive,p.materialName,p.replaceNode]));
  for(const [i,p] of fast.visibleParts.entries())
    comparePacked(previewGeometry(full.visibleParts[i].mesh,true),p.packed);
  const pieces=[0,1].map(i=>loadPart(unpack(result.bytes),0,i));
  assert.deepEqual(pieces.map(p=>p.faces.size),[48,48]);
  assert.ok(pieces.every(p=>p.seams.length>=4));
  assert.equal(boundary([...combinePrimitives(pieces).faces.values()]).length,0);
});

test('曲线放样按控制截面生成独立网格，支持扭转、开口和 F9 回改',async()=>{
  const op={type:'loft',sections:[[0,0,0,100,80],[0,0,400,80,60],[220,0,700,50,50]],twist:30,count:8,
    segments:16,cap:true,position:[0,0,0]};
  const result=await evaluateMesh(cube(),{operation:op});
  const mesh=loadPart(unpack(result.bytes),1);
  assert.equal(mesh.faces.size,258);assert.ok(volume(mesh)>0);
  assert.equal(boundary([...mesh.faces.values()]).length,0);
  const next=await evaluateMesh(result.bytes,{operation:{...op,cap:false,node:1},index:0});
  assert.equal(boundary([...loadPart(unpack(next.bytes),1).faces.values()]).length,32);
  await assert.rejects(evaluateMesh(cube(),{operation:{...op,sections:[]}}));
});

test('阵列增减后重放原面选区，移除已选副本时保留原栈并指出冲突步骤',async()=>{
  const op={type:'array',count:2,axis:'X',mm:3000};
  const row=await edit(cube(),op);
  const shell=await edit(row.bytes,{type:'inset',triangles:[12],mm:30});
  const next=await edit(shell.bytes,{...op,count:3},0);
  assert.equal(meshHistory(next.bytes)[1].type,'inset');
  assert.equal(part(next.bytes).faces.size,part(shell.bytes).faces.size+6);
  const moved=await edit(next.bytes,{...op,count:3,mm:3100},0);
  assert.deepEqual(meshHistory(moved.bytes)[1].triangles,[12]);
  await assert.rejects(edit(next.bytes,{...op,count:1},0),/阵列/);
  assert.equal(meshHistory(next.bytes)[0].mm,3000);
});
test('solidify replays thickness from source, switches direction and rim',async()=>{
  const bytes=execFileSync(paintToolsExecutable(),['primitive-glb','plane','板']);
  const op={type:'solidify',node:0,mm:5};
  const a=await edit(bytes,op);
  assert.equal(boundary([...part(a.bytes).faces.values()]).length,0);
  near(volume(part(a.bytes)),.02);
  const b=await evaluateMesh(a.bytes,{operation:{...op,mm:10,direction:'both',rim:false},index:0});
  assert.equal(boundary([...part(b.bytes).faces.values()]).length,8);
  assert.equal(meshHistory(b.bytes).length,1);
});

test('solidify measures both walls along the world normal under a reflected, scaled parent',async()=>{
  const {doc,bin}=unpack(execFileSync(paintToolsExecutable(),['primitive-glb','plane','板']));
  const angle=Math.PI/8;
  doc.nodes[0].rotation=[0,0,Math.sin(angle),Math.cos(angle)];
  doc.nodes.push({children:[0],scale:[-2,3,1],translation:[1e9,0,0]});doc.scenes[0].nodes=[1];
  const world=worldMatrix(doc,0),linear=new Matrix3().setFromMatrix4(world);
  const normal=new Vector3(0,1,0).applyNormalMatrix(new Matrix3().getNormalMatrix(world));
  const bytes=writer(doc,bin).finish(),base=[...part(bytes).faces.values()][0];
  const op={type:'solidify',node:0,mm:5,direction:'out',rim:false};
  const outer=await edit(bytes,op);
  const check=(result,distances)=>{
    const walls=[...part(result.bytes).faces.values()];
    assert.equal(walls.length,2);
    walls.forEach((face,i)=>face.forEach(c=>{
      const wanted=base.find(a=>a.uv.equals(c.uv)).p.clone().applyMatrix3(linear).addScaledVector(normal,distances[i]);
      near(c.p.clone().applyMatrix3(linear).distanceTo(wanted),0);
    }));
  };
  check(outer,[.005,0]);
  check(await edit(outer.bytes,{...op,direction:'in'},0),[0,-.005]);
  check(await edit(outer.bytes,{...op,mm:12,direction:'both'},0),[.006,-.006]);
  const old=unpack(outer.bytes);delete old.doc.asset.extras.arachneHardSurface.steps[0].worldThickness;
  const legacy=await edit(writer(old.doc,old.bin).finish(),op,0);
  for(const c of [...part(legacy.bytes).faces.values()][0])near(c.p.y,.005);
});

test('dragging after a face edit reuses an immutable cage without changing later previews',async()=>{
  const base=await edit(cube(),{type:'extrude',triangles:[0],mm:2});
  const cache={};
  for(const mm of [1,4,2,1]){
    const request={preview:true,operation:{type:'extrude',node:0,triangles:[0],mm}};
    const view=async session=>{
      const {visibleParts:[{mesh}]}=await evaluateMesh(base.bytes,request,null,session);
      return previewGeometry(mesh,true);
    };
    assert.deepEqual(await view(cache),await view());
  }
  assert.ok(cache.cage);
});

test('indexed subdivision preview preserves triangle order, split UVs, normals and affected faces',async()=>{
  const bytes=cube(),operation={node:0,type:'subdivide',count:2};
  const preview=previewEncoding=>evaluateMesh(bytes,{operation,preview:true,previewEncoding});
  const full=previewGeometry((await preview()).visibleParts[0].mesh,true);
  const packed=(await preview('indexed32')).visibleParts[0].packed;
  comparePacked(full,packed);
});

function comparePacked(full,packed){
  assert.ok(packed.positions.length<full.positions.length);
  function trianglesOf(view,field,width){
    const indices=Buffer.from(view.indices,'base64'),values=Buffer.from(view[field],'base64');
    const output=[];
    for(let i=0;i<indices.length;i+=4){
      const start=indices.readUInt32LE(i)*width*4;
      output.push(values.subarray(start,start+width*4));
    }
    return Buffer.concat(output);
  }
  for(const [name,width] of [['positions',3],['uvs',2],['normals',3]])
    assert.ok(trianglesOf(full,name,width).equals(trianglesOf(packed,name,width)),name);
  assert.equal(packed.affected,full.affected);
}

test('secondary UVs, colors and joint weights survive topology edits and reopen',async()=>{
  const {doc,bin}=unpack(cube()),out=writer(doc,bin);
  const a=doc.meshes[0].primitives[0].attributes;
  const count=doc.accessors[a.POSITION].count;
  const stream=fn=>Array.from({length:count},(_,i)=>fn(i)).flat();
  a.TEXCOORD_1=a.TEXCOORD_0;
  a._ARACHNE_41=out.attribute(Array(count).fill(.25),'SCALAR',5126);
  a.JOINTS_0=out.attribute(stream(()=>[0,1,0,0]),'VEC4',5123);
  a.WEIGHTS_0=out.attribute(stream(i=>i%2?[0,1,0,0]:[1,0,0,0]),'VEC4',5126);
  a.COLOR_0=out.attribute(stream(()=>[.25,.5,.75,1]),'VEC4',5126);
  doc.nodes[0].skin=0;
  const joint=doc.nodes.push({name:'root',children:[doc.nodes.length+1]},{name:'child'})-2;
  doc.scenes[0].nodes.push(joint);
  doc.skins=[{joints:[joint,joint+1]}];
  const source=out.finish();
  for(const op of [
    {type:'extrude',mm:10,triangles:[0,1]}, {type:'mirror',axis:'X',mm:3000},
    {type:'loop',edge:[0,2],factor:.5},{type:'bevel',edge:[0,2],mm:15,segments:3},
    {type:'subdivide',count:2}
  ]){
    const result=await edit(source,op),file=unpack(result.bytes);
    assert.deepEqual(file.doc.skins,doc.skins);
    assert.equal(file.doc.nodes[0].skin,0);
    const corners=[...loadPart(file,0).faces.values()].flat();
    for(const {uv,extra} of corners){
      assert.deepEqual(extra.TEXCOORD_1,uv.toArray());
      assert.deepEqual(extra.COLOR_0,[.25,.5,.75,1]);
      assert.deepEqual(extra._ARACHNE_41,[.25]);
      assert.ok(extra.JOINTS_0.every(id=>id===0||id===1));
      near(extra.WEIGHTS_0.reduce((a,b)=>a+b,0),1);
    }
    if(op.type==='subdivide')assert.ok(corners.some(c=>c.extra.WEIGHTS_0[0]===.5));
  }
});

test('loop cuts recover only the traversed quad strip in triangulated sources',async()=>{
  const source=await edit(cube(),{type:'triangulateFaces',parts:[{primitive:0,selected:Array.from({length:12},(_,i)=>i)}]});
  const before=part(source.bytes);
  assert.equal(before.faces.size,12);
  const [a,b]=before.faces.values();
  const diagonal=a.flatMap((c,i)=>b.some(d=>d.id===c.id)?[i]:[]);
  const side=[diagonal[0],[0,1,2].find(i=>!diagonal.includes(i))];
  const loop=edge=>edit(source.bytes,{type:'loop',edge,factor:.5,count:1});
  await assert.rejects(loop(diagonal),/对角线/);
  const after=part((await loop(side)).bytes);
  assert.equal([...after.faces.values()].filter(f=>f.length===4).length,8);
  assert.equal([...after.faces.values()].filter(f=>f.length===3).length,4);
  assert.equal(boundary([...after.faces.values()]).length,0);
});

test('bevel clamps only when enabled, reports width and replays profile changes',async()=>{
  const bytes=cube(),op={type:'bevel',edge:[0,2],mm:3000,segments:4,profile:.25};
  const preview=await evaluateMesh(bytes,{operation:{...op,node:0},preview:true});
  assert.ok(preview.bevelMm>0&&preview.bevelMm<op.mm);
  await assert.rejects(edit(bytes,{...op,clampOverlap:false}),/宽度/);
  await assert.rejects(edit(bytes,{...op,profile:1}),/轮廓/);
  const first=await edit(bytes,op);
  const second=await edit(first.bytes,{...op,profile:.75},0);
  assert.equal(meshHistory(second.bytes)[0].profile,.75);
  for(const r of [first,second])assert.equal(boundary([...part(r.bytes).faces.values()]).length,0);
  assert.ok(volume(part(second.bytes))>volume(part(first.bytes)));
});

test('local bevel preserves a triangulated shell and rejects coplanar diagonals',async()=>{
  const {bytes}=await edit(cube(),{type:'triangulateFaces',parts:[{primitive:0,selected:Array.from({length:12},(_,i)=>i)}]});
  const original=part(bytes),[a,b]=original.faces.values();
  const diagonal=a.flatMap((c,i)=>b.some(d=>d.id===c.id)?[i]:[]);
  const edge=[diagonal[0],[0,1,2].find(i=>!diagonal.includes(i))];
  const op={type:'bevel',edge,mm:30,segments:3};
  await assert.rejects(edit(bytes,{...op,edge:diagonal}),/夹角|凸角/);
  const result=await edit(bytes,op),mesh=part(result.bytes);
  assert.equal(mesh.faces.size,12+4+9);
  assert.equal(boundary([...mesh.faces.values()]).length,0);
  assert.ok(volume(mesh)<8&&volume(mesh)>7.9);
  const preview=await evaluateMesh(bytes,{operation:{node:0,...op,mm:5000,targets:[{node:0,primitive:0,edge}]},preview:true});
  assert.ok(preview.bevelMm>0&&preview.bevelMm<5000);
});

test('direct cylinder caps accept planar fans, but reject a displaced interior UV',async()=>{
  const bytes=execFileSync(paintToolsExecutable(),['primitive-glb','cylinder','圆柱体','--metric-uv']);
  const m=part(bytes),side=[...m.faces.values()][0];
  const i=side.findIndex((c,i)=>Math.abs(c.p.y-side[(i+1)%4].p.y)>1);
  const edge=[side[i].id,side[(i+1)%4].id];
  for(const op of [{type:'loop',edge,factor:.5},{type:'bevel',edge,mm:10,segments:3},
    {type:'subdivide',count:1},{type:'extrude',triangles:[0],mm:10}]){
    const after=part((await edit(bytes,op)).bytes);
    assert.ok(after.faces.size>m.faces.size);
    assert.equal(boundary([...after.faces.values()]).length,0);
  }
  const {doc,bin}=unpack(bytes),p=doc.meshes[0].primitives[0];
  const index=m.renderIds.findIndex(id=>![...m.faces.values()].some(f=>f.some(c=>c.id===id)));
  assert.ok(index>=0);
  const a=doc.accessors[p.attributes.TEXCOORD_0];
  bin.writeFloatLE(.01,(doc.bufferViews[a.bufferView].byteOffset??0)+(a.byteOffset??0)+8*index);
  assert.throws(()=>part(writer(doc,bin).finish()),/内部顶点/);
});

test('loop cut tolerates unrelated defects but refuses an ambiguous crossing',async()=>{
  const bytes=cube(),file=unpack(bytes),out=writer(file.doc,file.bin),m=part(bytes);
  const base=[...m.faces.values()][0];
  const duplicate=base.map(c=>({...c,id:c.id+100,p:c.p.clone().addScalar(5)}));
  m.faces.set(100,duplicate);m.faces.set(101,duplicate);
  file.doc.meshes[0].primitives=[encodeMesh(m,out)];
  const input=out.finish(),source=part(input);
  const edge=f=>f.slice(0,2).map(c=>source.renderIds.indexOf(c.id));
  const rows=[...source.faces.values()];
  const cut={type:'loop',factor:.5,edge:edge(rows[0])};
  assert.equal(part((await edit(input,cut)).bytes).faces.size,12);
  await assert.rejects(edit(input,{...cut,edge:edge(rows.at(-1))}),/非流形/);
});

test('open bent sheet bevel shares arc vertices across a two-edge strip and replays',async()=>{
  const bytes=cube(),file=unpack(bytes),out=writer(file.doc,file.bin),m=part(bytes);
  const corner=(i,j)=>({id:i*3+j,p:new Vector3(i,j===0?1:0,j===2?1:0),uv:new Vector2(.2*i,.2*j)});
  m.faces=new Map();
  for(let i=0;i<2;i++)for(let j=0;j<2;j++)
    m.faces.set(m.faces.size,[corner(i,j),corner(i+1,j),corner(i+1,j+1),corner(i,j+1)]);
  file.doc.meshes[0].primitives=[encodeMesh(m,out)];
  const input=out.finish(),source=part(input);
  const ids=[0,1,2].map(x=>[...source.faces.values()].flat().find(c=>c.p.equals(new Vector3(x,0,0))).id);
  const op={type:'bevel',edge:[ids[0],ids[1],ids[1],ids[2]],mm:50,segments:3};
  const result=await edit(input,op);
  for(const [r,n] of [[result,3],[await edit(result.bytes,{...op,segments:5},0),5]]){
    const faces=[...part(r.bytes).faces.values()];
    assert.equal(faces.length,4+2*n);
    assert.equal(boundary(faces).length,8+2*n);
    const mid=faces.flat().filter(c=>c.p.x===1);
    assert.equal(new Set(mid.map(c=>c.id)).size,n+3);
    assert.ok(mid.every(c=>c.p.y+c.p.z>0));
  }
  await assert.rejects(edit(input,{...op,edge:[0,1]}),/两个面共享/);
});

test('布尔修复只在启用时封口、合并相交切割壳体，重放保留参数',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,scale:[.3,1.5,.3]});doc.scenes[0].nodes.push(1);
  const source=writer(doc,bin).finish();
  const cutter={type:'difference',cutter:1};
  const array=await edit(source,{node:1,type:'array',axis:'X',count:2,mm:400});
  await assert.rejects(edit(array.bytes,cutter));
  const joined=await edit(array.bytes,{...cutter,repair:true});
  assert.equal(meshHistory(joined.bytes)[1].repair,true);
  near(volume(part(joined.bytes)),8-2*.6*1);
  const opened=await edit(source,{type:'deleteElements',mode:'face',parts:[{primitive:0,selected:[0,1]}]});
  await assert.rejects(edit(opened.bytes,cutter));
  const sealed=await edit(opened.bytes,{...cutter,repair:true});
  near(volume(part(sealed.bytes)),8-2*.6*.6);
  assert.equal(boundary([...part(sealed.bytes).faces.values()]).length,0);
});

test('modifier profiling isolates viewport replay and assigns the live checkpoint only once',async()=>{
  const {profileModifiers}=await import('../modifier-profile.mjs');
  const op={type:'array',axis:'X',mm:3000,count:2};
  const a=await edit(cube(),op);
  const b=await edit(a.bytes,{...op,axis:'Y'});
  const session={};
  const request={index:1,preview:true,operation:{...op,node:0,primitive:0,axis:'Y'}};
  await evaluateMesh(b.bytes,request,null,session);
  const checkpoint=session.prefix;
  const {rows,cacheBytes}=await profileModifiers(b.bytes,0,session);
  assert.ok(cacheBytes>0);
  assert.deepEqual(rows.map(r=>r.cacheBytes),[cacheBytes,0]);
  assert.ok(rows.every(r=>r.ms>=0));
  assert.equal(session.prefix,checkpoint);
  assert.equal((await profileModifiers(a.bytes,0,session)).cacheBytes,0);
  const off=await edit(b.bytes,{...op,axis:'Y',disabled:true},1);
  assert.equal((await profileModifiers(off.bytes,0)).rows[1].ms,null);
});

test('saturated UV0 permits extrusion, isolates the walls and keeps the original surface mapped',async()=>{
  const file=unpack(execFileSync(paintToolsExecutable(),['primitive-glb','plane','板']));
  const p=file.doc.meshes[0].primitives[0],out=writer(file.doc,file.bin);
  const uv=rows(file,p.attributes.TEXCOORD_0,'VEC2').flat().map(Math.round);
  p.attributes.TEXCOORD_0=out.attribute(uv,'VEC2',5126);
  const bytes=out.finish(),op={type:'extrude',mm:2,triangles:[0,1],node:0,primitive:0};
  const preview=await evaluateMesh(bytes,{operation:op,preview:true});
  const result=await evaluateMesh(bytes,{operation:op});
  assert.equal(preview.isolatedUV,true);
  assert.equal(result.isolatedUV,true);
  assert.ok(!result.temporaryUV);
  const sides=loadPart(unpack(result.bytes),0,1);
  assert.notEqual(sides.material,part(result.bytes).material);
  const faces=[...part(result.bytes).faces.values(),...sides.faces.values()];
  assert.equal(faces.length,6);
  const mapping=f=>f.map(c=>[...c.p.toArray(),...c.uv.toArray()]).sort();
  const original=mapping([...part(bytes).faces.values()][0]);
  assert.deepEqual(mapping(faces.find(f=>f.every(c=>original.some(row=>c.p.toArray().every((x,i)=>x===row[i]))))),original);
  assert.ok(faces.every(f=>f.every(c=>c.uv.toArray().every(v=>v>=0&&v<=1))));
});

test('shared material corners use one handle and remain welded even at viewport level zero',async()=>{
  const operation={type:'subdivide',node:0,count:1,viewportLevels:0};
  const {bytes}=await evaluateMesh(splitCube(),{operation});
  const read=(b,displayMode)=>evaluateMesh(b,{displayMode,preview:true,previewEncoding:'binary32'});
  const {positions}= (await read(bytes,'cage')).visibleParts[0].packed;
  assert.equal(positions.length,8*3);
  const moves=Array.from({length:8},(_,row)=>Array.from(positions.slice(3*row,3*row+3),v=>v*.9));
  let edited=bytes;
  for(const [row,position] of moves.entries())edited=(await evaluateMesh(edited,{operation:{type:'cageMove',node:0,row,position}})).bytes;
  const low=(await read(edited,'viewport')).visibleParts.map(p=>p.mesh);
  for(const m of low)for(const f of m.faces.values())for(const c of f)assert.deepEqual(c.p.toArray().map(Math.abs),moves[0].map(v=>Math.abs(Math.fround(v))));
  for(const pieces of [low,[0,1].map(i=>loadPart(unpack(edited),0,i))]){
    assert.deepEqual(pieces.map(m=>m.material),[0,1]);
    assert.equal(boundary([...combinePrimitives(pieces).faces.values()]).length,0);
  }
});

test('quad tools split shared borders without mixing the two materials',async()=>{
  const input=splitCube(),targets=[0,1].map(primitive=>({node:0,primitive,triangles:[0]}));
  for(const operation of [{type:'quadPatch',triangles:[0]},{type:'quadPatch',triangles:[0],targets},
    {type:'autoQuad',targetFaces:50,protect:false},{type:'autoQuad',targetFaces:24,symmetry:true}]){
    const result=await edit(input,operation),file=unpack(result.bytes);
    const parts=[0,1].map(i=>loadPart(file,result.selection.node,i));
    assert.deepEqual(parts.map(p=>p.material),[0,1]);
    assert.equal(boundary([...combinePrimitives(parts).faces.values()]).length,0);
    if(operation.type==='autoQuad'){
      assert.equal(file.doc.materials.length,unpack(input).doc.materials.length);
      assert.ok(parts.every(p=>[...p.faces.values()].every(f=>f.length===4)));
    }else assert.equal(result.selection.parts.length,operation.targets?.length??1);
  }
});

test('automatic quad copy rejects a branching sheet with no closed pairing',async()=>{
  const {planMeshFaces}=await import('../public/uv-selection-geometry.mjs');
  const faces=[[0,1,2],[1,0,3],[0,1,4]].map(row=>row.map(i=>[i,
    [[0,0,0],[1,0,0],[0,1,0],[0,-1,0],[0,0,1]][i],[0,0]]));
  assert.throws(()=>planMeshFaces({mode:'autoPairs',faces,selected:[0,1,2],nextVertex:5}),/非流形/);
});

test('锁轴挤出使用世界方向，翻转薄板的封闭体仍朝外',async()=>{
  const sheet=execFileSync(paintToolsExecutable(),['primitive-glb','plane','薄板']);
  const {doc,bin}=unpack(sheet);
  const n=[...part(sheet).faces.values()][0][0].n;
  const axis=Math.abs(n.y)>.9?'Z':'Y';
  doc.nodes[0].rotation=[1,0,0,0];
  doc.nodes[0].scale=[1,2,3];
  const bytes=writer(doc,bin).finish();
  for(const mm of [-10,10]){
    const result=await edit(bytes,{type:'extrude',axis,triangles:[0],mm});
    const mesh=part(result.bytes);
    assert.ok(volume(mesh)>0);
    const world=worldMatrix(doc,0);
    const positions=[...mesh.faces.values()].flatMap(f=>f.map(c=>c.p.clone().applyMatrix4(world)));
    const heights=positions.map(p=>axis==='Z'?p.y:-p.z);
    near(Math.max(...heights),Math.max(0,mm/1000));
    near(Math.min(...heights),Math.min(0,mm/1000));
  }
  await assert.rejects(edit(bytes,{type:'extrude',triangles:[0],axis:'X',mm:10}),/平行/);
  await assert.rejects(edit(bytes,{type:'extrude',triangles:[0],axis:'invalid',mm:10}),/挤出轴/);
});

test('倒角只在两侧延续接缝和锐边，重开时保留未编辑壳体的独立标记',async()=>{
  const file=unpack(cube()),mesh=loadPart(file,0),out=writer(file.doc,file.bin);
  const faces=new Map(),seams=[];
  for(let i=0;i<12;i++){
    const start=faces.size;
    for(const face of mesh.faces.values())faces.set(faces.size,face.map(c=>({
      ...c,id:c.id+i*mesh.nextVertex,p:c.p.clone().setX(c.p.x+3*i)
    })));
    seams.push(faces.get(start).slice(0,2).map(c=>c.id));
  }
  file.doc.meshes[0].primitives=[encodeMesh({...mesh,faces,seams,sharpEdges:[seams[0]]},out)];
  const bytes=out.finish(),before=part(bytes),edge=before.seams[0].map(id=>before.renderIds.indexOf(id));
  const after=part((await edit(bytes,{type:'bevel',mm:40,segments:5,edge})).bytes);
  assert.equal(after.seams.length,13);
  assert.deepEqual(after.sharpEdges,after.seams.slice(0,2));
});

test('重排自定义元数据的键不影响建模历史，修改数组内容仍会阻止回放',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes[0].extras={...doc.nodes[0].extras,settings:[{title:'外壳',rows:[[8,3,5],[1,0,2]]}]};
  const result=await edit(writer(doc,bin).finish(),{type:'extrude',mm:10,triangles:[0]});
  const edited=unpack(result.bytes),settings=edited.doc.nodes[0].extras.settings;
  const {rows,title}=settings[0];
  settings[0]={rows,title};
  const save=()=>writer(edited.doc,edited.bin).finish();
  assert.deepEqual(meshHistory(save()),meshHistory(result.bytes));
  rows[1][0]=2;
  assert.throws(()=>meshHistory(save()),/操作栈之后源模型已更新/);
});
