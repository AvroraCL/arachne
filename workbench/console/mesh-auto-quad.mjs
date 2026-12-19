import {Matrix4} from 'three';
import {quadPatch,average} from './mesh-quad-patch.mjs';
import {reduce} from './mesh-modifiers.mjs';
import {cutMeshes} from './mesh-cut.mjs';
import {edgeKey,triangles} from './mesh-glb.mjs';
import {capacity,modelTools} from './public/uv-selection-geometry.mjs';

function refine(mesh,target,curvature){
  const points=[],vertices=new Map(),faces=[...mesh.faces.values()];
  const quads=faces.map(f=>f.map(c=>{
    if(!vertices.has(c.id))vertices.set(c.id,points.push(c.p.toArray())-1);
    return vertices.get(c.id);
  }));
  if(quads.some(f=>f.length!==4))throw Error('需要四边面才能加密');
  const {masks,count}=modelTools({mode:'strips',points,quads,target,curvature});
  if(count===faces.length||count>capacity.faces)return false;
  const mids=new Map(),out=new Map(),add=f=>out.set(out.size,f);
  function mid(a,b){
    const key=edgeKey(a.id,b.id);
    if(!mids.has(key))mids.set(key,mesh.nextVertex++);
    return average(mids.get(key),[a,b]);
  }
  faces.forEach((f,i)=>{
    if(!masks[i])return add(f);
    if(masks[i]===3){
      const center=average(mesh.nextVertex++,f),s=f.map((a,j)=>mid(a,f[(j+1)%4]));
      f.forEach((v,j)=>add([v,s[j],center,s[(j+3)%4]]));
    }else{
      const [a,b,c,d]=masks[i]===1?f:[f[1],f[2],f[3],f[0]];
      const u=mid(a,b),v=mid(c,d);
      add([a,u,v,d]);add([u,b,c,v]);
    }
  });
  for(const k of ['sharpEdges','seams'])if(mesh[k])mesh[k]=mesh[k].flatMap(([a,b])=>{
    const id=mids.get(edgeKey(a,b));return id==null?[[a,b]]:[[a,id],[id,b]];
  });
  mesh.faces=out;mesh.nextFace=out.size;return true;
}

function mirror(mesh){
  const ids=new Map();
  for(const f of [...mesh.faces.values()]){
    const opposite=f.map(c=>{
      const p=c.p.clone();p.x=-p.x;
      if(!ids.has(c.id))ids.set(c.id,Math.abs(p.x)<1e-9?c.id:mesh.nextVertex++);
      return {...c,id:ids.get(c.id),p,n:null,uv:c.uv.clone()};
    }).reverse();
    mesh.faces.set(mesh.nextFace++,opposite);
  }
  for(const k of ['sharpEdges','seams'])if(mesh[k])mesh[k].push(...mesh[k].filter(e=>e.every(v=>ids.has(v))).map(e=>e.map(v=>ids.get(v))));
}

export function autoQuad(mesh,op){
  const {targetFaces=0,curvature=0,symmetry=false,protect=true}=op;
  if(!Number.isSafeInteger(targetFaces)||targetFaces<0||targetFaces>capacity.faces||
     !Number.isFinite(curvature)||curvature<0||curvature>10)throw Error('目标面数或曲率权重无效');
  const target=symmetry?Math.ceil(targetFaces/2):targetFaces;
  if(symmetry){
    const rows=[...mesh.faces.values()];
    if(rows.some(f=>f.some(c=>c.p.x>1e-9)&&f.some(c=>c.p.x< -1e-9)))
      cutMeshes([mesh],{axis:'X',mm:0},null,null,new Matrix4());
    for(const [id,f] of mesh.faces)if(!f.some(c=>c.p.x>1e-9))mesh.faces.delete(id);
    if(!mesh.faces.size)throw Error('局部 X 正侧没有可镜像的表面');
  }
  if(!protect){mesh.seams=[];mesh.sharpEdges=[];}
  if(target){
    const n=[...mesh.faces.values()].reduce((s,f)=>s+triangles(f).length,0);
    if(target<n/2)reduce(mesh,Math.min(1,target/(3*n)),curvature,protect);
  }
  quadPatch(mesh);
  while(mesh.faces.size<target&&refine(mesh,target,curvature)){}
  if(symmetry)mirror(mesh);
  if(mesh.faces.size>capacity.faces)throw Error('四边面结果超过本机预算');
}
