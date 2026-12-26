import {quadPatch,average} from './mesh-quad-patch.mjs';
import {reduce,clipMirror} from './mesh-modifiers.mjs';
import {quadPairs} from './mesh-quad-plan.mjs';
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
  const mids=new Map(),out=new Map(),slots=mesh.slots&&new Map();
  const parents=slots&&Array.from(mesh.faces.keys(),id=>mesh.slots.get(id));
  function mid(a,b){
    const key=edgeKey(a.id,b.id);
    if(!mids.has(key))mids.set(key,mesh.nextVertex++);
    return average(mids.get(key),[a,b]);
  }
  faces.forEach((f,i)=>{
    const add=face=>{slots?.set(out.size,parents[i]);out.set(out.size,face);};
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
  if(slots)mesh.slots=slots;
  mesh.faces=out;mesh.nextFace=out.size;return true;
}

function mirror(mesh){
  const ids=new Map();
  for(const [id,f] of [...mesh.faces]){
    // Pack the two halves independently in each source UV tile.
    const tile=Math.floor(f.reduce((sum,c)=>sum+c.uv.x,0)/f.length);
    mesh.faces.set(id,f.map(c=>({...c,uv:c.uv.clone().setX((tile+c.uv.x)/2)})));
    const opposite=f.map(c=>{
      const p=c.p.clone();p.x=-p.x;
      if(!ids.has(c.id))ids.set(c.id,p.x===0?c.id:mesh.nextVertex++);
      return {...c,id:ids.get(c.id),p,n:null,uv:c.uv.clone().setX(tile+1-(c.uv.x-tile)/2)};
    }).reverse();
    mesh.slots?.set(mesh.nextFace,mesh.slots.get(id));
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
    // Pair first so a diagonal crossing the plane does not generate an
    // extra vertex on every ring and force a global quad split.
    for(const {id,drop,quad} of quadPairs(mesh,new Set(mesh.faces.keys()),true)){
      mesh.faces.set(id,quad);mesh.faces.delete(drop);
    }
    clipMirror(mesh,'x',0,false);
  }
  if(!protect){mesh.seams=[];mesh.sharpEdges=[];}
  if(target){
    const n=[...mesh.faces.values()].reduce((s,f)=>s+triangles(f).length,0);
    if(target<n/2){
      // A simplified patch may need more quads than the intact input when
      // locked seams prevent reduction. Keep the closer of the two layouts.
      const reduced={...mesh,faces:new Map(mesh.faces),slots:mesh.slots&&new Map(mesh.slots)};
      reduce(reduced,target/(3*n),curvature,protect);
      if(reduced.faces.size!==mesh.faces.size||reduced.nextFace!==mesh.nextFace){
        quadPatch(reduced);
        quadPatch(mesh);
        if(Math.abs(reduced.faces.size-target)<Math.abs(mesh.faces.size-target))Object.assign(mesh,reduced);
      }
    }
  }
  quadPatch(mesh);
  while(mesh.faces.size<target&&refine(mesh,target,curvature)){}
  if(symmetry)mirror(mesh);
  if(mesh.faces.size>capacity.faces)throw Error('四边面结果超过本机预算');
}
