import {looseEdges} from './public/uv-selection-geometry.mjs';
import {patchVertices} from './mesh-buffer-edit.mjs';

const index=i=>Number.isSafeInteger(i)&&i>=0;
const invalid=()=>Error('混合选区已变化，请重新选择');

// One history record for every touched node, including material seams. Keep
// selection rows out of persisted history; only the initiating viewport needs them.
export function mixedTransformStep(request,count){
  const {node,targets}=request.operation;
  if(request.index!=null||request.preview||request.beforeModifiers||!index(node)||node>=count||
     !Array.isArray(targets)||targets.length<2||!targets.some(t=>t?.primitive===-1))throw invalid();
  const seen=new Set();
  const parts=targets.map(t=>{
    const {node,primitive,vertices,positions}=t??{};
    const key=node+':'+primitive;
    if(!index(node)||node>=count||!(primitive===-1||index(primitive))||seen.has(key)||
       !Array.isArray(vertices)||!vertices.length||!vertices.every(index)||new Set(vertices).size!==vertices.length||
       !Array.isArray(positions)||positions.length!==vertices.length*3||!positions.every(Number.isFinite))throw invalid();
    seen.add(key);
    return {node,primitive,vertices,positions};
  });
  return {type:'transformGeometry',node,targets:parts};
}

// The caller only installs the resulting GLB after every part succeeds.
// Surface edits may expand indexed geometry to corners. Return the new rows
// so the next gesture starts with the same selected vertices, edges and faces.
export function applyMixedTransform(op,{doc,part,hidden,primitiveCount,indexSelection},last){
  const remap=[];
  for(const {node,primitive,vertices,positions} of op.targets){
    const owner=doc.nodes[node];
    if(!owner||hidden.has(node))throw invalid();
    if(primitive===-1){
      const edges=owner.extras?.arachneLooseEdges;
      if(!edges?.length)throw invalid();
      owner.extras.arachneLooseEdges=looseEdges({edges,mode:'move',selected:vertices,positions});
      continue;
    }
    if(owner.mesh==null||primitive>=primitiveCount(node))throw invalid();
    const mesh=part(node,primitive),before=mesh.renderIds;
    patchVertices(mesh,vertices.map((id,i)=>[id,positions.slice(i*3,i*3+3)]));
    indexSelection(mesh);
    if(last&&(before.length!==mesh.renderIds.length||before.some((id,i)=>mesh.renderIds[i]!==id))){
      const first=new Map();
      mesh.renderIds.forEach((id,i)=>{if(!first.has(id))first.set(id,i);});
      const rows=before.map(id=>first.get(id)??-1);
      if(rows.some((id,i)=>id!==i))remap.push({node,primitive,rows});
    }
  }
  op.nodeName=doc.nodes[op.node].name;
  return {node:op.node,remap};
}
