import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BufferAttribute,Matrix4} from 'three';
import {modelDeformPlan,applyModelDeform,knifeScreen} from '../public/uv-selection-geometry.mjs';
import {traceKnife} from '../public/model-knife.mjs';

const world=new Matrix4();
function grid(){
  const vertices=[],faceSpans=[],faceTriangles=[],faceBoundaries=[],positions=[];
  for(let i=0;i<9;i++){vertices.push(i);positions.push(i%3,Math.floor(i/3),0);}
  vertices.push(9,4);positions.push(1,1,.01,1,1,0); // loose point, then a UV alias
  for(const i of [0,1,3,4]){
    const a=i===4?10:i,b=i+1,c=i+4,d=i+3;
    faceTriangles.push(a,b,c,c,d,a);
    faceBoundaries.push(a,b,b,c,c,d,d,a);
    faceSpans.push(faceTriangles.length/3,faceBoundaries.length/2);
  }
  return [{mesh:2,geometry:{attributes:{position:new BufferAttribute(new Float32Array(positions),3)}},
    topology:{vertices,faceSpans,faceTriangles,faceBoundaries}}];
}
const pick=(...indices)=>({mesh:2,indices});
test('比例编辑按世界距离衰减，仅相连模式跳过近邻孤点和隐藏三角线',()=>{
  const p=grid(),m=new Matrix4().makeScale(2,1,1);
  const [t]=modelDeformPlan(p,[pick(4)],'proportional',m).targets;
  assert.equal(t.distances[4],0);assert.equal(t.distances[10],0);
  assert.ok(t.distances[9]<.011);assert.equal(t.distances[3],2);
  const [c]=modelDeformPlan(p,[pick(4)],'connected',m).targets;
  assert.ok(!c.vertices.includes(9));assert.equal(c.distances[0],3);
  const frame=new Float64Array(55);
  frame.set(new Matrix4().makeTranslation(0,0,1).elements);
  const out=new Float64Array(c.positions.length);
  applyModelDeform(c.positions,c.distances,frame,2,0,out);
  assert.equal(out[4*3+2],1);assert.equal(out[1*3+2],.5);assert.equal(out[3*3+2],0);
  assert.equal(out.at(-1),1);
});
test('比例旋转走圆弧，半径内的点不会塌向枢轴',()=>{
  const frame=new Float64Array(55),out=new Float64Array(3);
  frame.set(world.elements,16);frame.set(world.elements,32);frame.set([0,0,0,0,0,1,Math.PI],48);
  applyModelDeform([1,0,0],[.5],frame,1,1,out);
  assert.ok(Math.abs(out[0])<1e-6);assert.equal(out[1],1);
});
test('顶点滑移遵循真实邻边，连续边逆向拾取也能获得一致的滑移方向',()=>{
  const vertex=modelDeformPlan(grid(),[pick(4)],'vertexSlide',world);
  assert.equal(vertex.rails[0].length,4);
  assert.deepEqual(vertex.targets[0].vertices,[4,10]);
  const slide=modelDeformPlan(grid(),[pick(4,3),pick(4,5)],'edgeSlide',world);
  assert.deepEqual(slide.targets[0].vertices,[3,4,5,10]);
  for(const [i,[a,b]] of slide.rails.entries()){
    assert.deepEqual(a,[i,2,0]);assert.deepEqual(b,[i,0,0]);
  }
  assert.throws(()=>modelDeformPlan(grid(),[pick(4,3),pick(4,5),pick(4,1)],'edgeSlide',world),/分叉/);
  const out=new Float64Array(3);
  applyModelDeform([1,1,0],[1,2,0],new Float64Array(55),.25,6,out);
  assert.deepEqual([...out],[1,1.25,0]);
});
test('切刀透视校正、精确中点和跨可见面追踪',()=>{
  const edges=[[0,1,[0,0,1],[120,0,2]]],cursor=[60,1];
  assert.equal(knifeScreen({edges,cursor})[0].anchor[2],1/3);
  const snap=knifeScreen({edges,cursor,midpoint:true})[0];
  assert.deepEqual(snap.point,[80,0]);
  assert.ok(Math.abs(snap.anchor[2]-.5)<1e-8);
  const side=i=>[2*i,2*i+1,[i*40,0,1],[i*40,100,1]];
  const cuts=traceKnife([0,50],[80,50],([x])=>{const row=Math.floor(x/40);return {row,edges:[side(row),side(row+1)]};});
  assert.deepEqual(cuts,[[0,[0,1,.5],[2,3,.5]],[1,[2,3,.5],[4,5,.5]]]);
  assert.throws(()=>traceKnife([0,50],[80,50],()=>null),/可见/);
});
test('各自原点按最近选中顶点分配，等距稳定，孤点和 UV 别名不会串组',()=>{
  const plan=mode=>modelDeformPlan(grid(),[pick(3),pick(5)],mode,world).targets[0];
  for(const mode of ['individual','individualConnected']){
    const t=plan(mode);
    assert.deepEqual(t.seeds.slice(0,9),[3,3,5,3,3,5,3,3,5]);
    assert.equal(t.seeds.at(-1),3);
    assert.equal(t.vertices.includes(9),mode==='individual');
  }
  assert.deepEqual(plan('individualSelected').vertices,[3,5]);
});
test('各自原点缩放和带衰减的旋转使用各组局部偏移',()=>{
  const frame=new Float64Array(55),out=new Float64Array(6);
  frame.set(new Matrix4().makeScale(2,2,2).elements);
  frame.set(world.elements,16);frame.set(world.elements,32);
  const source=[-2,0,0,4,0,0],extra=[0,0,-3,0,0,3,0,0];
  applyModelDeform(source,extra,frame,1,8,out);
  assert.deepEqual([...out],[-1,0,0,5,0,0]);
  extra[0]=extra[1]=.5;
  frame.set([0,0,0,0,0,1,Math.PI],48);
  applyModelDeform(source,extra,frame,1,9,out);
  assert.deepEqual([...out],[-3,1,0,3,1,0]);
});
