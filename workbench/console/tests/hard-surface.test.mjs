import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,writer,boundary,triangles,encodeMesh} from '../mesh-glb.mjs';
import {Vector2,Vector3} from 'three';
import {chartFaces} from '../mesh-operators.mjs';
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
