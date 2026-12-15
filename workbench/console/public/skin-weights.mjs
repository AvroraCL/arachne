import {capacity} from './uv-selection-geometry.mjs';
import {Vector3} from 'three';
import {weightNeighbors} from './uv-selection-geometry.mjs';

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
function adjacent(meshes){
  const links=[],groups=new Map(),p=new Vector3();
  for(const {geometry:g} of meshes){
    const base=links.length,a=g.attributes.position;
    for(let i=0;i<a.count;i++){
      const key=p.fromBufferAttribute(a,i).toArray().join(',');
      if(!groups.has(key))groups.set(key,new Set());
      links.push(groups.get(key));
    }
    for(let i=0;i<(g.index?.count??a.count);i+=3){
      const t=[0,1,2].map(j=>base+(g.index?.getX(i+j)??i+j));
      for(const v of t)for(const w of t)if(v!==w)links[v].add(w);
    }
    groups.clear();
  }
  return links;
}
export function manageWeights(bones,object,meshes,{action,threshold=.01,limit=4,target},destination){
  if(!['transfer','smooth','clean','limit'].includes(action)||!Number.isInteger(limit)||limit<1||
    !(threshold>=0&&threshold<=1))throw Error('权重选项无效');
  const transfer=action==='transfer',name=transfer?target:object;
  if(transfer&&(!target||object===target||!destination))throw Error('请选择另一个目标网格');
  const count=(destination||meshes).reduce((n,m)=>n+m.geometry.attributes.position.count,0);
  const map=transfer?weightNeighbors(positions(meshes),positions(destination)):null;
  const links=action==='smooth'?adjacent(meshes):null;
  const records=bones.map(b=>({b,src:skinOf(b,object),dst:skinOf(b,name),weights:{}})).filter(o=>o.src||o.dst);
  const locked=records.filter(o=>o.b.weightLocked&&o.dst),free=records.filter(o=>!o.b.weightLocked);
  if(!free.some(o=>o.src))throw Error('没有可编辑的权重');
  const get=(s,i)=>s?.weights?.[i]??s?.weight??0;
  let total=0;
  for(let i=0;i<count;i++){
    let budget=1,slots=limit;
    for(const {dst} of locked){
      const w=get(dst,i);budget-=w;if(w>0)slots--;
    }
    if(budget< -1e-7||action==='limit'&&slots<0)throw Error('锁定权重已超出限制');
    if(budget<=0)continue;
    const values=[];
    for(const r of free){
      let w=get(r.src,map?.[i]??i);
      if(links?.[i].size){
        let sum=0;for(const j of links[i])sum+=get(r.src,j);
        w=(w+sum/links[i].size)/2;
      }
      if(w>0)values.push({r,w});
    }
    if(action==='limit'||action==='clean'){
      values.sort((x,y)=>y.w-x.w);
      if(action==='limit')values.length=Math.min(values.length,slots);
      else while(values.length>1&&values.at(-1).w<threshold)values.pop();
    }
    const sum=values.reduce((s,o)=>s+o.w,0);
    for(const {r,w} of values){
      if(++total>capacity.weights)throw Error('权重数量超出工程限制');
      r.weights[i]=Math.min(1,w/sum*budget);
    }
  }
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
