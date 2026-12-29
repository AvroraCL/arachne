import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,OrthographicCamera,Vector2,Vector3,Matrix4} from 'three';
import {attachLooseEdges,pickLooseEdges,wireSelection,wireDeformation} from '../public/model-loose-edges.mjs';
import {modelDeformPlan} from '../public/uv-selection-geometry.mjs';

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
