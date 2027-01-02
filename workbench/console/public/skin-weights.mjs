import {projector} from './surface-sampler.mjs';
import {Vector3} from 'three';
import {weightNeighbors,sparseWeights} from './uv-selection-geometry.mjs';

export const skinOf=(b,name)=>b.object===name?b:Object.hasOwn(b.bindings??{},name)?b.bindings[name]:null;
function positions(meshes){
  const out=new Float64Array(meshes.reduce((n,m)=>n+m.geometry.attributes.position.count*3,0)),p=new Vector3();
  let k=0;
  for(const m of meshes){
    const a=m.geometry.attributes.position;
    for(let i=0;i<a.count;i++,k+=3)p.fromBufferAttribute(a,i).applyMatrix4(m.matrixWorld).toArray(out,k);
  }
  return out;
}
function surfaceMap(meshes,destination){
  const ids=[];
  let offset=0;
  for(const {geometry:g} of meshes){
    const n=g.attributes.position.count,m=g.index?.count??n;
    if(m%3)throw Error('表面传递需要三角网格');
    for(let i=0;i<m;i++)ids.push(offset+(g.index?g.index.getX(i):i));
    offset+=n;
  }
  const project=projector(positions(meshes),ids),v=new Vector3();
  const points=positions(destination),out=new Float64Array(points.length*2);
  for(let i=0;i<points.length;i+=3){
    const hit=project(v.fromArray(points,i));
    out.set(hit.ids,2*i);out.set(hit.weights,2*i+3);
  }
  return out;
}
export function manageWeights(bones,object,meshes,{action,threshold=.01,limit=4,target,surface=false},destination){
  if(!['transfer','smooth','clean','limit'].includes(action)||!Number.isInteger(limit)||limit<1||
    !(threshold>=0&&threshold<=1))throw Error('权重选项无效');
  const transfer=action==='transfer',name=transfer?target:object;
  if(transfer&&(!target||object===target||!destination))throw Error('请选择另一个目标网格');
  const count=(destination||meshes).reduce((n,m)=>n+m.geometry.attributes.position.count,0);
  const map=transfer?(surface?surfaceMap(meshes,destination):weightNeighbors(positions(meshes),positions(destination))):null;
  const records=bones.map(b=>{
    const src=skinOf(b,object),dst=skinOf(b,name),locked=b.weightLocked;
    return {b,src,dst,locked,skin:locked?dst:src,weights:{}};
  }).filter(o=>o.src||o.dst);
  const free=records.filter(o=>!o.locked);
  if(!free.some(o=>o.src))throw Error('没有可编辑的权重');
  sparseWeights(records,count,{action:transfer&&surface?"surface":action,threshold,limit,map,meshes},(i,id,w)=>{records[id].weights[i]=w;});
  const result=new Map();
  for(const {b,src,weights} of free){
    const skin={weight:0,weights};
    if(b.object===name)result.set(b,{...b,...skin});
    else{
      const bindings={...b.bindings};
      if(src)bindings[name]=skin;else delete bindings[name];
      result.set(b,{...b,bindings});
    }
  }
  return bones.map(b=>result.get(b)||b);
}

// Reuse brush/automatic tools for a secondary mesh without moving the joint
// or letting its vertex numbers leak into the primary mesh.
export function editSkin(bones,name,edit){
  const selection=bones.filter(b=>skinOf(b,name)).map(b=>({...b,...skinOf(b,name),object:name}));
  const result=new Map(edit(selection).map(b=>[b.id,b]));
  return bones.map(b=>{
    const v=result.get(b.id);
    if(!v||b.weightLocked)return b;
    const skin={weight:v.weight,weights:v.weights};
    return b.object===name?{...b,...skin}:{...b,bindings:{...b.bindings,[name]:skin}};
  });
}
