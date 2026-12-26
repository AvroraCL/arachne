import {capacity} from './public/uv-selection-geometry.mjs';
// The native planner handles frames, selection partitions and node identity.
// This adapter reuses the workbench's polygon writer and undoable GLB recipe.
import {spawnSync} from 'node:child_process';
import {Box3,Matrix4,Vector3} from 'three';
import {paintToolsExecutable} from './paint-tools.mjs';
import {cleanTopology} from './mesh-inspection.mjs';
import {deletionStep} from './mesh-delete.mjs';
import {chartFaces} from './mesh-operators.mjs';
import {editTopology,topologyTypes,topologyParts} from './mesh-topology-edit.mjs';
import {editSurface,edgeSurfaceTypes,surfaceTypes} from './mesh-surface.mjs';
import {assignmentOptions,assignMaterial} from './mesh-material.mjs';

const partitions=new Set(['duplicateFaces','separateFaces','separateMaterial','separateLoose']);
export const assemblyTypes=new Set(['cleanTopology',...partitions,...surfaceTypes,...topologyTypes,'duplicateObjects','joinObjects','parentObjects',
  'unparentObjects','applyTransform','setOrigin','assignMaterial']);

export function assemblyStep(request,count){
  const {operation,index,preview,beforeModifiers}=request;
  if(index!=null||preview&&!['bridgeEdges','subdivideEdges','dissolveEdges'].includes(operation.type)||beforeModifiers)throw Error('请直接在当前网格上操作');
  const {type,node,mode,offset=[0,0,0]}=operation;
  const nodes=type==='cleanTopology'||partitions.has(type)||surfaceTypes.has(type)||topologyTypes.has(type)||type==='assignMaterial'&&operation.parts?[node]:operation.nodes;
  if(!Array.isArray(nodes)||!nodes.length||nodes.length>count||!nodes.includes(node)||
     nodes.some(i=>!Number.isSafeInteger(i)||i<0||i>=count)||new Set(nodes).size!==nodes.length)
    throw Error('请重新选择要处理的网格');
  const step={type,node,nodes};
  if(['flipNormals','normalsOutside','normalsInside'].includes(type))step.copyTriangles=true;
  // Old separation recipes used slot-local IDs and must keep their node order.
  if(type==='separateLoose')Object.assign(step,{sharedPositions:true,framePositions:true});
  // Raw glTF may repeat a position on each side of an attribute seam.
  // Keep legacy recipes on their original accessor-based indexing.
  if(surfaceTypes.has(type)||topologyTypes.has(type))step.geometricEdges=true;
  if(type==='bridgeEdges'){
    const {segments=1,twist=0,ease=false}=operation;
    if(!Number.isInteger(segments)||segments<1||segments>64||!Number.isInteger(twist)||Math.abs(twist)>4096)throw Error('桥接参数无效');
    Object.assign(step,{segments,twist,ease:ease===true,bridgeUV:true});
  }
  if(topologyTypes.has(type))step.parts=topologyParts(operation,count);
  if(type==='subdivideEdges'){
    const cuts=operation.count??operation.cuts??1;
    if(!Number.isInteger(cuts)||cuts<1||cuts>64)throw Error('切割次数应为 1 到 64');
    step.count=cuts;
    step.subdivisionV2=true;
  }
  if(type==='dissolveEdges'){
    const uvMode=operation.uvMode??'preserve';
    if(!['preserve','interpolate'].includes(uvMode))throw Error('请选择有效的 UV 处理方式');
    if(uvMode==='interpolate')step.uvMode=uvMode;
    if(operation.useVerts!=null&&typeof operation.useVerts!=='boolean')throw Error('清理顶点参数无效');
    step.useVerts=operation.useVerts??step.parts.some(p=>p.selected.length>2);
  }
  if(type==='extrudeEdges')step.wallUV=true;
  if(type==='assignMaterial')Object.assign(step,assignmentOptions(operation));
  if(type==='extrudeEdges'||type==='duplicateObjects'||type==='duplicateFaces'||type==='setOrigin'&&mode==='cursor'){
    if(!Array.isArray(offset)||offset.length!==3||!offset.every(v=>Number.isFinite(v)&&Math.abs(v)<1e10))throw Error('位置超出范围');
    step.offset=offset;
  }
  if(type==='setOrigin'||type==='applyTransform'){
    if(typeof mode!=='string')throw Error('请选择变换方式');
    step.mode=mode;
  }
  if(type==='duplicateFaces'||type==='separateFaces'||surfaceTypes.has(type)||type==='assignMaterial'&&operation.parts){
    const mode=edgeSurfaceTypes.has(type)?'edge':type==='fillVertices'?'vertex':'face';
    step.parts=deletionStep({operation:{...operation,type:'deleteElements',mode}},count).parts;
  }
  return step;
}

function planScene(doc,op,centers,parts){
  const nodes=doc.nodes.map(({name,mesh,children,matrix,translation,rotation,scale})=>
    ({name,mesh,children,matrix,translation,rotation,scale}));
  const {type,node,nodes:ids,mode,offset}=op;
  const input=JSON.stringify({nodes,roots:doc.scenes[doc.scene??0].nodes,centers,parts,edit:{type,node,nodes:ids,mode,offset}});
  const result=spawnSync(paintToolsExecutable(),['mesh-assembly'],{input,encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(result.stderr.trim()||'无法处理选中的网格');
  return JSON.parse(result.stdout);
}

function cloneFace(face,remap=id=>id){
  const copy=face.map(c=>({id:remap(c.id),extra:c.extra,p:c.p.clone(),uv:c.uv.clone(),n:c.n?.clone()??null}));
  if(face.sourceTriangles)copy.sourceTriangles=face.sourceTriangles.map(tri=>tri.slice());
  return copy;
}

function clonePart(mesh,faces=mesh.faces){
  return {channelNames:mesh.channelNames,staleTangent:mesh.staleTangent,material:mesh.material,nextFace:mesh.nextFace,nextVertex:mesh.nextVertex,
    faces:new Map(Array.from(faces,([id,f])=>[id,cloneFace(f)])),
    sharpEdges:mesh.sharpEdges?.map(pair=>pair.slice()),seams:mesh.seams?.map(pair=>pair.slice())};
}

// A reflected parent frame reverses front-face order. Store the same visible
// winding after baking the matrix, retaining the source polygon diagonals.
function bakeFrame(mesh,values,transform){
  const matrix=new Matrix4().fromArray(values);
  transform(mesh,matrix);
  if(matrix.determinant()<0){
    for(const face of mesh.faces.values()){
      face.reverse();
      if(face.sourceTriangles)face.sourceTriangles=face.sourceTriangles.map(t=>t.map(i=>face.length-1-i).reverse());
    }
  }
}

function duplicateFaces(mesh,labels,matrix,transform,indexSelection){
  const vertices=new Map(),appended=new Set();
  const vertex=id=>{
    if(!vertices.has(id))vertices.set(id,mesh.nextVertex++);
    return vertices.get(id);
  };
  const newFaces=new Map();
  let i=0;
  for(const face of mesh.faces.values()){
    if(!labels[i++])continue;
    const id=mesh.nextFace++;
    newFaces.set(id,cloneFace(face,vertex));appended.add(id);
  }
  if(mesh.faces.size+newFaces.size>capacity.faces)throw Error('复制后超过 本机 '+capacity.faces+' 面预算');
  for(const marks of [mesh.sharpEdges,mesh.seams]){
    if(!marks)continue;
    const extra=marks.filter(pair=>pair.every(id=>vertices.has(id))).map(pair=>pair.map(vertex));
    for(const pair of extra)marks.push(pair);
  }
  bakeFrame({faces:newFaces},matrix,transform);
  for(const [id,face] of newFaces)mesh.faces.set(id,face);
  indexSelection(mesh);
  return mesh.triFaces.flatMap((id,row)=>appended.has(id)?[row]:[]);
}

export function assembleMesh(op,{file,doc,changed,hidden,part,primitiveCount,indexSelection,transform,reserveAtlas}){
  const {type,node}=op;
  for(const id of op.nodes){
    const item=doc.nodes[id];
    if(item?.mesh==null||hidden.has(id)||item.skin!=null||doc.meshes[item.mesh].primitives.some(p=>p.targets))
      throw Error('请选择可编辑的静态网格物体');
  }
  op.nodeName=doc.nodes[node].name;
  if(type==='cleanTopology'){
    for(let i=0;i<primitiveCount(node);i++)cleanTopology(part(node,i),indexSelection);
    return {selection:{node,object:true}};
  }
  if(type==='assignMaterial')return assignMaterial(file,op,{changed,primitiveCount});
  if(topologyTypes.has(type))return editTopology(op,{part,indexSelection,reserveAtlas,chartFaces});
  if(surfaceTypes.has(type))return editSurface(op,{doc,indexSelection,part,reserveAtlas});
  const source=id=>doc.meshes[doc.nodes[id].mesh];
  const partsOf=(id,frameOnly=false)=>Array.from({length:primitiveCount(id)},(_,i)=>part(id,i,frameOnly));
  function put(id,i,mesh){
    indexSelection(mesh);changed.set(id+':'+i,{node:id,i,mesh});
  }
  function forget(id){
    for(const [key,item] of changed)if(item.node===id)changed.delete(key);
  }
  const centers={};
  if(type==='setOrigin'&&op.mode==='bounds'){
    for(const id of op.nodes){
      const box=new Box3();
      for(const mesh of partsOf(id,true))for(const face of mesh.faces.values())for(const c of face)box.expandByPoint(c.p);
      centers[id]=box.getCenter(new Vector3()).toArray();
    }
  }
  // In-flight edits can allocate new IDs independently for each slot.
  // Frame edits preserve vertex IDs. Scope them to the original instance
  // as joined objects can reference the same accessor at different transforms.
  const positions=[],groupsBySource=new Map();
  if(op.sharedPositions)for(const [i,p] of source(node).primitives.entries()){
    const entry=changed.get(node+':'+i);
    const key=entry?(op.framePositions?entry.mesh?.framePosition:undefined):p?.attributes?.POSITION;
    if(key==null)continue;
    if(!groupsBySource.has(key))groupsBySource.set(key,groupsBySource.size);
    positions[i]=groupsBySource.get(key);
  }
  const inputs=partitions.has(type)?partsOf(node):[];
  if(op.parts?.some(p=>!inputs[p.primitive]))throw Error('选中的面已变化，请重新选择');
  const parts=inputs.map((mesh,i)=>{
    const out={count:mesh.faces.size,material:mesh.material};
    if(type==='separateLoose'){
      out.position=positions[i];
      out.faces=Array.from(mesh.faces.values(),face=>face.map(c=>c.id));
    }
    const picked=op.parts?.find(p=>p.primitive===i);
    if(picked){
      const rows=new Map([...mesh.faces.keys()].map((id,j)=>[id,j]));
      out.picked=picked.selected;out.triangles=mesh.triFaces.map(id=>rows.get(id));
    }
    return out;
  });
  const {selection,changes,created,groups}=planScene(doc,op,centers,parts);
  const roots=doc.scenes[doc.scene??0].nodes;
  function attach(id,parent){
    const children=parent==null?roots:(doc.nodes[parent].children??=[]);
    children.push(id);
  }
  const copies=[];
  for(const {from,node:id,name,matrix} of created){
    if(id!==doc.nodes.length)throw Error('物体编号与操作记录不一致');
    const original=doc.nodes[from];
    const sourceName=original.name??'';
    doc.nodes.push({name,matrix});
    copies.push({from,node:id,name,sourceName});
  }
  for(const item of created)attach(item.node,item.parent);
  if(type==='duplicateObjects'){
    for(const {from,node:id,name} of created){
      const mesh=structuredClone(source(from));mesh.name=name;
      doc.nodes[id].mesh=doc.meshes.push(mesh)-1;
      // Unedited accessor buffers are immutable and copied on write. A
      // previous modeling step might already have private, in-flight polygons.
      const count=primitiveCount(from);
      for(let i=0;i<count;i++){
        const entry=changed.get(from+':'+i);
        if(entry)put(id,i,clonePart(entry.mesh));
      }
    }
  }else if(type==='joinObjects'){
    // Keep each material primitive, UV seams, face loops and custom normals.
    // A transform-only node stays behind if it still carries child objects.
    const base=structuredClone(source(node));
    doc.nodes[node].mesh=doc.meshes.push(base)-1;
    let j=primitiveCount(node);
    for(const {node:id,geometry} of changes){
      const pieces=partsOf(id,true);
      if(j+pieces.length>1024)throw Error('合并后材质分段超过 1024 个');
      for(const [i,mesh] of pieces.entries()){
        base.primitives[j]=structuredClone(source(id).primitives[i]??{});
        bakeFrame(mesh,geometry,transform);put(node,j++,mesh);
      }
      forget(id);delete doc.nodes[id].mesh;
    }
  }else if(type==='duplicateFaces'){
    const picked=[];
    for(const [i,input] of inputs.entries()){
      if(!groups[i].includes(1))continue;
      const triangles=duplicateFaces(input,groups[i],changes[0].geometry,transform,indexSelection);
      picked.push({primitive:i,triangles});
    }
    return {selection:{node,parts:picked,...picked[0]},bindingFrames:{type,node,groups,copies}};
  }else if(partitions.has(type)){
    const original=source(node);
    const targets=[node,...created.map(c=>c.node)];
    const outputs=targets.map(id=>({name:doc.nodes[id].name,primitives:[]}));
    forget(node);
    for(const [i,input] of inputs.entries()){
      const partitions=new Map();
      let j=0;
      for(const [key,face] of input.faces){
        const label=groups[i][j++];
        if(!partitions.has(label))partitions.set(label,new Map());
        partitions.get(label).set(key,face);
      }
      for(const [group,faces] of partitions){
        const entry=structuredClone(original.primitives[i]??{});
        const next=outputs[group].primitives.push(entry)-1;
        put(targets[group],next,clonePart(input,faces));
      }
    }
    for(const [index,id] of targets.entries())doc.nodes[id].mesh=doc.meshes.push(outputs[index])-1;
    // Splitting can move a whole slot away from the old object, unlike a
    // full duplication. Record only slots that actually have faces per part.
    const slots=targets.map(()=>new Set());
    for(const [i,input] of inputs.entries()){
      const name=doc.materials?.[input.material]?.name;
      if(name)for(const group of new Set(groups[i]))slots[group].add(name);
    }
    const keptSlots=[...slots[0]];
    for(const [index,copy] of copies.entries()){
      copy.keptSlots=keptSlots;copy.slots=[...slots[index+1]];
    }
  }else{
    const reparenting=new Set(changes.filter(c=>'parent'in c).map(c=>c.node));
    if(reparenting.size){
      for(const parent of doc.nodes)if(parent.children)parent.children=parent.children.filter(i=>!reparenting.has(i));
      for(let i=roots.length-1;i>=0;i--)if(reparenting.has(roots[i]))roots.splice(i,1);
    }
    for(const {node:id,matrix,geometry,parent} of changes){
      const item=doc.nodes[id];
      if(parent!==undefined)attach(id,parent);
      if(geometry)for(const mesh of partsOf(id,true)){bakeFrame(mesh,geometry,transform);indexSelection(mesh);}
      delete item.translation;delete item.scale;delete item.rotation;item.matrix=matrix;
    }
  }
  // Reuse the exact local frame solved by the native planner for rig deltas.
  const bindingFrames=type==='setOrigin'&&op.mode==='bounds'?
    op.nodes.map(node=>({node,geometry:changes.find(c=>c.node===node)?.geometry})):
    type==='setOrigin'||type==='applyTransform'?changes.filter(c=>c.geometry):undefined;
  const bindings=type==='joinObjects'?{type,node,changes}:
    partitions.has(type)||type==='duplicateObjects'?{type,node,groups,copies}:bindingFrames;
  return {selection,copies,bindingFrames:bindings};
}
