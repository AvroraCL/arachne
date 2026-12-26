import {Color} from 'three';
import {edgeKey,encodeMesh,rows,writer} from './mesh-glb.mjs';
import {planMeshMaterial} from './public/uv-selection-geometry.mjs';

export function assignmentOptions(op){
  const {mode,name,source,color}=op;
  if(!['new','existing','copy'].includes(mode)||mode!=='copy'&&typeof name!=='string'||
    mode==='new'&&(typeof color!=='string'||!/^#[a-fA-F0-9]{6}$/.test(color))||
    source!=null&&typeof source!=='string')throw Error('请检查材质设置');
  if(source!=null&&op.parts)throw Error('面选择不能再限定原材质槽');
  return {mode,...mode!=='copy'&&{name},...mode==='new'&&{color},...source!=null&&{source}};
}

// Flush only the selected nodes' in-flight geometry. Material-only changes
// point at existing accessors. A face assignment appends two index streams
// sharing every original vertex channel (including the weld IDs).
export function makePrivate(file,node,changed,count){
  const {doc}=file,owner=doc.nodes[node];
  if(doc.nodes.some(other=>other!==owner&&other.mesh===owner.mesh))
    owner.mesh=doc.meshes.push(structuredClone(doc.meshes[owner.mesh]))-1;
  const mesh=doc.meshes[owner.mesh];
  let out;
  for(let i=0;i<count;i++){
    const key=node+':'+i,item=changed.get(key);
    if(!item)continue;
    out??=writer(doc,file.bin);
    const p=mesh.primitives[i]??{},next=encodeMesh(item.mesh,out);
    mesh.primitives[i]={...p,...next,extras:{...p.extras,...next.extras}};
    changed.delete(key);
  }
  if(out)file.bin=out.binary();
  return mesh;
}

function fragment(file,out,part,indices,triangles){
  const result=structuredClone(part),extra=result.extras;
  const groups=part.extras?.arachneFaceGroups,ids=new Map(),tags=[],vertices=[];
  for(const row of triangles){
    if(groups){
      const face=groups[row];
      if(!ids.has(face))ids.set(face,ids.size);
      tags.push(ids.get(face));
    }
    vertices.push(indices[3*row],indices[3*row+1],indices[3*row+2]);
  }
  result.indices=out.attribute(vertices,'SCALAR',5125);
  if(groups)extra.arachneFaceGroups=tags;
  if(extra?.arachneSeams?.length||extra?.arachneSharpEdges?.length){
    const weld=file.doc.accessors[part.attributes.POSITION].extras?.arachneVertexGroups;
    const key=(a,b)=>edgeKey(weld?.[a]??a,weld?.[b]??b),present=new Set();
    for(let i=0;i<vertices.length;i+=3)for(let j=0;j<3;j++)present.add(key(vertices[i+j],vertices[i+(j+1)%3]));
    for(const name of ['arachneSeams','arachneSharpEdges'])
      if(extra[name])extra[name]=extra[name].filter(([a,b])=>present.has(key(a,b)));
  }
  return result;
}

export function assignMaterial(file,op,{changed,primitiveCount}){
  const {doc}=file,materials=doc.materials??=[],items=[];
  for(const node of op.nodes){
    const count=primitiveCount(node),mesh=makePrivate(file,node,changed,count);
    if(op.parts?.some(p=>p.primitive>=count))throw Error('材质选区已改变');
    for(const [primitive,part] of mesh.primitives.entries()){
      const selected=op.parts?.find(p=>p.primitive===primitive)?.selected;
      if(op.parts&&!selected)continue;
      if(op.source!=null&&materials[part.material]?.name!==op.source)continue;
      if((part.mode??4)!==4||part.extensions?.KHR_draco_mesh_compression)throw Error('请先转换为未压缩的三角网格');
      const length=doc.accessors[part.indices??part.attributes.POSITION].count;
      if(length%3)throw Error('材质槽的三角形索引无效');
      items.push({node,mesh,part,primitive,selected,count:length/3});
    }
  }
  const plan=planMeshMaterial({mode:op.mode,name:op.name,materials:materials.map(m=>m.name??null),
    parts:items.map(({node,part,selected,count})=>({node,material:part.material,count,selected,groups:selected?part.extras?.arachneFaceGroups:undefined}))});
  const materialCopies=[],fragments=[];
  for(const {from,name} of plan.created){
    const next=from!=null?structuredClone(materials[from]):{
      pbrMetallicRoughness:{baseColorFactor:[...new Color(op.color).toArray(),1],metallicFactor:0,roughnessFactor:.5}
    };
    next.name=name;next.extras={...next.extras,sourceMaterial:name};
    if(from!=null)materialCopies.push({source:materials[from].name,name});
    materials.push(next);
  }
  const selection={node:op.node,nodes:op.nodes,object:!op.parts},selected=[];
  let out;
  for(const [k,{to,picked}] of plan.changes.entries()){
    const {mesh,part,primitive,count}=items[k];
    if(!picked||part.material===to){
      part.material=to;
      if(op.parts)selected.push({primitive,triangles:picked??Array.from({length:count},(_,i)=>i)});
      continue;
    }
    out??=writer(doc,file.bin);
    const indices=part.indices==null?Array.from({length:count*3},(_,i)=>i):rows(file,part.indices,'SCALAR',true);
    const mask=new Set(picked),rest=[];
    for(let i=0;i<count;i++)if(!mask.has(i))rest.push(i);
    const a=fragment(file,out,part,indices,rest),b=fragment(file,out,part,indices,picked);
    mesh.primitives[primitive]=a;b.material=to;
    const slot=mesh.primitives.push(b)-1;
    fragments.push({primitive,slot});
    selected.push({primitive:slot,triangles:picked.map((_,i)=>i)});
  }
  if(out)file.bin=out.binary();
  if(op.parts)Object.assign(selection,selected[0],{parts:selected});
  selection.material=materials[plan.changes[0].to].name;
  return {selection,materialCopies,bindingFrames:{type:op.type,node:op.node,fragments}};
}
