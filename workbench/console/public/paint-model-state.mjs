import {Matrix4} from 'three';
import {captureVertexPositions,rebuildModelGeometry,transformVertexPositions,writeVertexPositions} from './model-edit-steps.mjs';
import {planViewportModelReplay,replayModelVertexTransform} from './uv-selection-geometry.mjs';

// The Rust replay planner shares the hierarchy math used to export GLB.
// Three keeps its typed attribute storage, including interleaved attributes.
const baselines=new WeakMap();
const identity=new Matrix4().elements;

export function captureModelHistory(root,objectKey){
  const nodes=[null],frames=[[-1,null,identity]],meshNodes=[],meshRows=[];
  const rows=new Map(),objectRows=new Map();
  root.traverse(node=>{
    const row=nodes.length;
    rows.set(node,row);nodes.push(node);
    const key=objectKey(node);
    if(key!==undefined)objectRows.set(key,row);
    frames.push([rows.get(node.parent)??0,key===undefined?null:row,node.matrix.elements.slice()]);
    if(node.isMesh){meshNodes.push(node);meshRows.push(row);}
  });
  return {nodes,frames,meshNodes,plan(steps,preserveAffine=false){
    if(!steps.length)return {objects:[],vertices:[]};
    root.parent?.updateWorldMatrix(true,false);
    frames[0][2]=root.parent?.matrixWorld.elements??identity;
    return planViewportModelReplay({nodes:frames,meshes:meshRows,preserveAffine,
      steps:steps.map(({type,matrix,targets})=>{
        const absolute=type==='vertexPositions';
        return {type:absolute?type:undefined,matrix,targets:targets.map(({id,mesh})=>
          id!==undefined?{id:objectRows.get(id)}:{mesh:Number(mesh),vertices:[],positions:absolute?[]:undefined})};
      })});
  }};
}

export function replayModelVertices(steps,vertices,positionFor){
  const local=new Matrix4();
  let vertexIndex=0;
  for(const step of steps)for(const target of step.targets){
    if(target.id!==undefined)continue;
    const position=positionFor(Number(target.mesh)),matrix=vertices[vertexIndex++];
    if(!matrix)writeVertexPositions(position,target);
    else if(!replayModelVertexTransform(position,target.vertices,matrix))
      transformVertexPositions(position,target.vertices,captureVertexPositions(position,target.vertices),local.fromArray(matrix));
  }
}

function captureBaseline(root){
  const history=captureModelHistory(root,node=>node.userData.modelingObject),geometries=new Set();
  const shared=new Set();
  const meshes=history.meshNodes.map(node=>{
    if(geometries.has(node.geometry))shared.add(node.geometry);
    geometries.add(node.geometry);
    return node.geometry;
  });
  const sources=new Map();
  meshes.forEach((geometry,i)=>{if(shared.has(geometry))sources.set(i,geometry);});
  return {history,meshes,sources,objects:[],edited:new Map()};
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
  const {history,meshes}=baseline,{objects,vertices}=history.plan(steps);
  const previous=baseline.edited,edited=new Map();
  for(const [row] of baseline.objects)applyMatrix(history.nodes[row],history.frames[row][2]);
  for(const [row,matrix] of objects)applyMatrix(history.nodes[row],matrix);
  for(const [index,original] of previous)restoreAttributes(meshes[index],original);
  replayModelVertices(steps,vertices,index=>{
    const source=baseline.sources.get(index);
    if(source&&meshes[index]===source)meshes[index]=history.meshNodes[index].geometry=source.clone();
    const geometry=meshes[index];
    if(!edited.has(index))edited.set(index,previous.get(index)??captureAttributes(geometry));
    return geometry.attributes.position;
  });
  for(const index of previous.keys())if(!edited.has(index)&&baseline.sources.has(index)){
    meshes[index].dispose();
    meshes[index]=history.meshNodes[index].geometry=baseline.sources.get(index);
  }
  baseline.objects=objects;
  baseline.edited=edited;
  root.updateMatrixWorld(true);
  const rebuilt=new Set();
  for(const index of (initial?meshes.keys():new Set([...previous.keys(),...edited.keys()]))){
    if(rebuilt.has(meshes[index]))continue;
    rebuildModelGeometry(meshes[index],{normals:edited.has(index)});
    rebuilt.add(meshes[index]);
  }
}
