import {Matrix4} from 'three';
import {captureVertexPositions,rebuildModelGeometry,transformVertexPositions,writeVertexPositions} from './model-edit-steps.mjs';
import {planViewportModelReplay} from './uv-selection-geometry.mjs';

// The Rust replay planner shares the hierarchy math used to export GLB.
// Three keeps its typed attribute storage, including interleaved attributes.
const baselines=new WeakMap();
const identity=new Matrix4().elements;

function captureBaseline(root){
  const nodes=[null],frames=[[-1,null,identity]],meshes=[],meshRows=[];
  const rows=new Map(),geometries=new Set();
  root.traverse(node=>{
    const row=nodes.length;
    rows.set(node,row);nodes.push(node);
    frames.push([rows.get(node.parent)??0,node.userData.modelingObject??null,node.matrix.elements.slice()]);
    if(!node.isMesh)return;
    if(geometries.has(node.geometry))node.geometry=node.geometry.clone();
    geometries.add(node.geometry);
    meshes.push(node.geometry);meshRows.push(row);
  });
  return {nodes,frames,meshes,meshRows,objects:[],edited:new Map()};
}

function replayPlan(root,baseline,steps){
  if(!steps.length)return {objects:[],vertices:[]};
  root.parent?.updateWorldMatrix(true,false);
  baseline.frames[0][2]=root.parent?.matrixWorld.elements??identity;
  return planViewportModelReplay({nodes:baseline.frames,meshes:baseline.meshRows,
    steps:steps.map(({type,matrix,targets})=>({type,matrix,targets:targets.map(({id,mesh})=>
      id!==undefined?{id}:{mesh,vertices:[],positions:type==='vertexPositions'?[]:undefined})}))});
}

function applyMatrix(node,values){
  node.matrix.fromArray(values);
  node.matrix.decompose(node.position,node.quaternion,node.scale);
}

function captureAttributes(geometry){
  const {position,normal}=geometry.attributes;
  const arrays=new Map([[position.array,position.array.slice()]]);
  if(normal&&!arrays.has(normal.array))arrays.set(normal.array,normal.array.slice());
  return {arrays,normal};
}

function restoreAttributes(geometry,{arrays,normal}){
  for(const [array,source] of arrays)array.set(source);
  if(normal)normal.needsUpdate=true;
  else geometry.deleteAttribute('normal');
  geometry.attributes.position.needsUpdate=true;
}

export function applyModelState(root,state){
  if(!root)return;
  let baseline=baselines.get(root);
  const initial=!baseline;
  if(initial){
    baseline=captureBaseline(root);
    baselines.set(root,baseline);
  }
  const steps=state?.steps??[];
  const {objects,vertices}=replayPlan(root,baseline,steps);
  const previous=baseline.edited,edited=new Map();
  for(const [row] of baseline.objects)applyMatrix(baseline.nodes[row],baseline.frames[row][2]);
  for(const [row,matrix] of objects)applyMatrix(baseline.nodes[row],matrix);
  for(const [index,original] of previous)restoreAttributes(baseline.meshes[index],original);

  const local=new Matrix4();
  let vertexIndex=0;
  for(const step of steps)for(const target of step.targets){
    if(target.id!==undefined)continue;
    const index=target.mesh,geometry=baseline.meshes[index],position=geometry.attributes.position;
    if(!edited.has(index))edited.set(index,previous.get(index)??captureAttributes(geometry));
    const matrix=vertices[vertexIndex++];
    if(matrix)transformVertexPositions(position,target.vertices,captureVertexPositions(position,target.vertices),local.fromArray(matrix));
    else writeVertexPositions(position,target);
  }
  baseline.objects=objects;
  baseline.edited=edited;
  root.updateMatrixWorld(true);
  for(const index of (initial?baseline.meshes.keys():new Set([...previous.keys(),...edited.keys()])))
    rebuildModelGeometry(baseline.meshes[index],{normals:edited.has(index)});
}
