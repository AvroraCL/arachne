import {Vector2,Vector3} from 'three';
import {edgeKey,triangles} from './mesh-glb.mjs';
import {blendData} from './mesh-corner-data.mjs';
import {plan,quadPairs} from './mesh-quad-plan.mjs';

export function average(id,corners){
  const p=new Vector3(),uv=new Vector2(),w=1/corners.length;
  for(const c of corners){p.addScaledVector(c.p,w);uv.addScaledVector(c.uv,w);}
  return {id,p,uv,n:null,extra:blendData(corners.map(c=>c.extra),corners.map(()=>w))};
}

// Pair compatible triangles first. A partially paired region gets a linear
// quad split, including matching edge points on adjacent unselected faces.
export function quadPatch(mesh,selection){
  const ids=selection??new Set(mesh.faces.keys());
  if(!ids.size||ids.has(undefined))throw Error('请选择要重划的面');
  for(const id of [...ids]){
    const face=mesh.faces.get(id);
    if(face.length<=4)continue;
    mesh.faces.delete(id);ids.delete(id);
    for(const tri of triangles(face)){
      mesh.slots?.set(mesh.nextFace,mesh.slots.get(id));
      ids.add(mesh.nextFace);mesh.faces.set(mesh.nextFace++,tri.map(i=>face[i]));
    }
  }
  for(const {id,drop,quad} of quadPairs(mesh,ids,!selection)){
    mesh.faces.set(id,quad);mesh.faces.delete(drop);ids.delete(drop);
  }
  if(!selection&&[...mesh.faces.values()].every(f=>f.length===4))return;
  const {patches,splits,next}=plan(mesh,ids,'quadPatch',[],{nextVertex:mesh.nextVertex});
  const rows=[...mesh.faces],mid=new Map(splits.map(([a,b,m])=>[edgeKey(a,b),m]));
  mesh.nextVertex=next;
  for(const [i,center,half] of patches){
    const [id,f]=rows[i],len=f.length;
    const sides=half.map((m,j)=>m==null?null:average(m,[f[j],f[(j+1)%len]]));
    if(center==null){
      mesh.faces.set(id,f.flatMap((c,j)=>sides[j]?[c,sides[j]]:[c]));
      continue;
    }
    const pivot=average(center,f);
    ids.delete(id);mesh.faces.delete(id);
    for(let j=0;j<len;j++){
      mesh.slots?.set(mesh.nextFace,mesh.slots.get(id));
      ids.add(mesh.nextFace);
      mesh.faces.set(mesh.nextFace++,[f[j],sides[j],pivot,sides[(j+len-1)%len]]);
    }
  }
  for(const name of ['seams','sharpEdges'])if(mesh[name])mesh[name]=mesh[name].flatMap(([a,b])=>{
    const m=mid.get(edgeKey(a,b));return m==null?[[a,b]]:[[a,m],[m,b]];
  });
}
