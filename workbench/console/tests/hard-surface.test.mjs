import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,writer,boundary,triangles} from '../mesh-glb.mjs';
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
