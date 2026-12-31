import test from 'node:test';
import assert from 'node:assert/strict';
import {BufferAttribute,Group,OrthographicCamera,Vector2,Vector3,Matrix4} from 'three';
import {attachLooseEdges,pickLooseEdges,wireSelection,wireDeformation} from '../public/model-loose-edges.mjs';
import {splitOrigins} from '../public/model-origins.mjs';
import {modelDeformPlan,modelWireSources} from '../public/uv-selection-geometry.mjs';

function wire(){
  const owner=new Group();
  owner.userData.original={userData:{arachneLooseEdges:[0,0,0,1,0,0,1,0,0,1,1,0]}};
  const graph=attachLooseEdges(owner,[]);
  owner.updateMatrixWorld();
  return graph;
}
test('松散边命中考虑缩放、遮挡和隐藏，点和边的拾取容差保持像素大小',()=>{
  const mesh=wire(),camera=new OrthographicCamera(-2,2,2,-2,.01,100);
  camera.position.z=5;camera.updateMatrixWorld();
  const pick=(x,y,vertex=false,hit,visible=true)=>pickLooseEdges([mesh],()=>visible,{
    camera,cursor:new Vector2(x,y),width:400,height:400,hit
  },vertex)?.indices;
  assert.deepEqual(pick(250,205),[0,1]);
  assert.deepEqual(pick(299,201,true),[1]);
  assert.equal(pick(250,210),undefined);
  assert.equal(pick(250,200,false,{point:new Vector3(.5,0,1)}),undefined);
  assert.equal(pick(250,200,false,null,false),undefined);
  camera.zoom=.5;camera.updateProjectionMatrix();
  assert.deepEqual(pick(225,205),[0,1]);
  assert.equal(pick(225,210),undefined);
});
test('松散边支持选区转换和沿线距离衰减，网格不含渲染三角形',()=>{
  const mesh=wire(),rows=[{mesh,indices:[0,1]},{mesh,indices:[1,2]}];
  assert.deepEqual(wireSelection(rows,'vertex'),[0,1,2]);
  assert.deepEqual(wireSelection(rows.slice(1),'edge'),[1,2]);
  assert.deepEqual(wireSelection(rows,'face'),[]);
  assert.equal(mesh.geometry.index.count,0);
  const p={mesh:0,geometry:mesh.geometry,topology:wireDeformation(mesh)};
  const [t]=modelDeformPlan([p],[{mesh:0,indices:[0]}],'connected',new Matrix4()).targets;
  assert.deepEqual(t.distances,[0,1,2]);
});

test('比例编辑沿松散边穿过共享端点到达表面，独立顶点编号不冲突',()=>{
  const graph=wire(),position=new BufferAttribute(new Float32Array([1,1,0,2,1,0,1,2,0]),3);
  const source=new Int32Array([5,7,8]);
  graph.userData.wire.vertices=modelWireSources(graph.geometry.attributes.position,[{position,source}]);
  assert.deepEqual([...graph.userData.wire.vertices],[9,10,5]);
  const primitives=[
    {mesh:0,geometry:graph.geometry,topology:wireDeformation(graph)},
    {mesh:1,geometry:{attributes:{position}},topology:{vertices:source,faceTriangles:[0,1,2],
      faceBoundaries:[0,1,1,2,2,0],faceSpans:[1,3]}}
  ];
  const {targets}=modelDeformPlan(primitives,[{mesh:0,indices:[0]}],'connected',new Matrix4());
  assert.deepEqual(targets.find(t=>t.mesh===1).distances,[2,3,3]);
});

test('各自原点通过松散边连接两个表面选点，共享顶点不重复计权',()=>{
  const graph=wire(),owner=graph.parent;
  const position=new BufferAttribute(new Float32Array([0,0,0,1,0,0]),3);
  const surface={geometry:{attributes:{position}},matrixWorld:new Matrix4()};
  const vertices=new Int32Array([2,3]);
  graph.userData.wire.vertices=modelWireSources(graph.geometry.attributes.position,[{position,source:vertices}]);
  const groups=splitOrigins([{mesh:0,vertices:[0,1]},{mesh:1,vertices:[0,1]}],
    [0,1].map(i=>({mesh:surface,indices:[i]})),[surface,graph],
    mesh=>mesh===surface?{vertices}:graph.userData.wire,()=>owner);
  assert.equal(groups.length,2);
  for(const g of groups)assert.deepEqual(g.origin.toArray(),[.5,0,0]);
});

test('各自原点跳过未选中的端点，稀疏和密集选区对首个顶点及其别名分组相同',()=>{
  for(const count of [5,48]){
    const position=new BufferAttribute(new Float32Array(count*3),3);
    position.setX(2,4);position.setX(3,8);
    const mesh={geometry:{attributes:{position}},matrixWorld:new Matrix4().makeScale(-1,1,1)};
    const topology={vertices:[0,1,2,3,0],edgeIndices:[0,1,1,2,2,3]};
    const groups=splitOrigins([{mesh:0,vertices:[0,2,3,4]}],
      [0,2,3].map(i=>({mesh,indices:[i]})),[mesh],()=>topology,()=>mesh);
    assert.deepEqual(groups.map(g=>g.vertices),[[0,4],[2,3]]);
    assert.deepEqual(groups.map(g=>g.origin.x),[0,-6]);
  }
});
