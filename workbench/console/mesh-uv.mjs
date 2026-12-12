// The worker reads only the active material. Keep glTF's top-left convention
// throughout the round trip. The editor converts V for display and input.
import {rows,writer,triangles} from './mesh-glb.mjs';
import {uvMeshTopology} from './public/uv-selection-geometry.mjs';

function parts(file,name){
  const {doc}=file,seen=new Set(),result=[];
  function visit(node){
    if(seen.has(node))return;
    seen.add(node);
    const object=doc.nodes[node];
    if(!object)return;
    for(const child of object.children??[])visit(child);
    const mesh=doc.meshes[object.mesh];
    mesh?.primitives.forEach((part,primitive)=>{
      if(doc.materials[part.material]?.name!==name||part.attributes.TEXCOORD_0==null)return;
      if((part.mode??4)!==4||part.extensions?.KHR_draco_mesh_compression)throw Error('UV 编辑需要未压缩的三角网格');
      result.push({node,primitive,name:object.name||mesh.name||'物体 '+node,part});
    });
  }
  for(const node of doc.scenes[doc.scene??0].nodes)visit(node);
  if(!result.length)throw Error('当前材质没有可用的 UV');
  return result;
}
function topology(file,part){
  const {POSITION,TEXCOORD_0}=part.attributes;
  const positions=rows(file,POSITION,'VEC3'),uv=rows(file,TEXCOORD_0,'VEC2');
  const indices=part.indices==null?positions.map((_,i)=>i):rows(file,part.indices,'SCALAR').flat();
  const groups=file.doc.accessors[POSITION].extras?.arachneVertexGroups;
  return {...uvMeshTopology({positions,uv,indices,groups}),uv};
}
export function readUVLayout(file,name){
  return {layout:parts(file,name).map(({node,primitive,name,part})=>{
    const {vertices,corners,islands}=topology(file,part);
    return {node,primitive,name,vertices,corners,islands,faces:part.extras?.arachneFaceGroups};
  })};
}

export function planUVEdit(file,{material,changes}){
  const targets=new Map(parts(file,material).map(item=>[item.node+':'+item.primitive,item.part]));
  if(!Array.isArray(changes)||!changes.length)throw Error('请选择要调整的 UV');
  return changes.map(({node,primitive,points})=>{
    const key=node+':'+primitive,part=targets.get(key);
    if(!Number.isSafeInteger(node)||!Number.isSafeInteger(primitive)||!part||!targets.delete(key))throw Error('UV 目标已变化');
    const {rows,vertices,corners,uv}=topology(file,part),edits=new Map();
    if(!Array.isArray(points)||!points.length||points.length>vertices.length)throw Error('UV 选区无效');
    for(const [id,u,v] of points){
      if(!Number.isSafeInteger(id)||!vertices[id]||edits.has(id)||![u,v].every(n=>Number.isFinite(n)&&n>=0&&n<=1))
        throw Error('请将 UV 保持在 0–1 贴图范围内');
      edits.set(id,[Math.fround(u),Math.fround(v)]);
    }
    const offsets=[];
    corners.forEach((id,i)=>{if(edits.has(id))offsets.push([i,...vertices[id],...edits.get(id)]);});
    return {node,primitive,offsets,values:uv.flatMap((pair,i)=>edits.get(rows[i])??pair)};
  });
}

// With no modifier stack the only changed accessor is TEXCOORD_0. In
// particular, do not re-triangulate, weld or drop other vertex attributes.
export function writeUVLayout(file,edits){
  const {doc,bin}=file,out=writer(doc,bin);
  for(const {node,primitive,values} of edits){
    const object=doc.nodes[node];
    if(doc.nodes.some(other=>other!==object&&other.mesh===object.mesh))
      object.mesh=doc.meshes.push(structuredClone(doc.meshes[object.mesh]))-1;
    const part=doc.meshes[object.mesh].primitives[primitive];
    const original=doc.accessors[part.attributes.TEXCOORD_0];
    if(original.count*2!==values.length)throw Error('UV 顶点数量已变化');
    part.attributes.TEXCOORD_0=out.attribute(values,'VEC2',5126,original.extras);
    delete part.attributes.TANGENT;
  }
  return out.finish();
}

// Replay edits at their exact stack position. Reject an upstream modifier
// change if it would silently redirect the stored UV selection.
export function applyUVFrame(mesh,offsets){
  const corners=[];
  for(const face of mesh.faces.values())for(const tri of triangles(face))for(const i of tri)corners.push(face[i]);
  for(const [i,u,v] of offsets){
    const p=corners[i]?.uv;
    if(!p||Math.abs(p.x-u)>1e-6||Math.abs(p.y-v)>1e-6)throw Error('建模操作与后续 UV 调整冲突');
  }
  for(const [i,,,u,v] of offsets)corners[i].uv.set(u,v);
}
