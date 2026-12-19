import {spawnSync} from 'node:child_process';
import {Vector2,Vector3,ShapeUtils} from 'three';
import {paintToolsExecutable} from './paint-tools.mjs';
import {triangles,polygonNormal,edgeKey} from './mesh-glb.mjs';
import {blendData} from './mesh-corner-data.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';

function rows(mesh){
  const list=[];
  for(const [id,face] of mesh.faces)for(const tri of triangles(face))list.push({id,c:tri.map(i=>face[i])});
  return list;
}

// Keep topology and attribute identity separate. Two sides of an existing
// seam must share an edge split but interpolate their own UVs and skin data.
function apply(mesh,list,patches){
  const byTriangle=new Map(patches),split=new Set(patches.map(([i])=>list[i].id));
  const inserted=new Map(),edges=new Map(),next=new Map();
  function corner(c,[x,y]){
    const w=[1-x-y,x,y].map(t=>Math.abs(t)<1e-8?0:t);
    if(w.some(t=>!Number.isFinite(t)||t<0||t>1+1e-7))throw Error('切口过窄，请调整切割位置');
    const active=[0,1,2].filter(i=>w[i]>0);
    if(active.length===1)return c[active[0]];
    const p=new Vector3(),uv=new Vector2();
    c.forEach((v,i)=>{p.addScaledVector(v.p,w[i]);uv.addScaledVector(v.uv,w[i]);});
    const ids=active.map(i=>c[i].id).sort((a,b)=>a-b);
    const key=ids.join('/')+'@'+p.toArray().map(Math.fround).join('/');
    let v=inserted.get(key);
    if(!v){
      inserted.set(key,v={id:mesh.nextVertex++,p});
      if(ids.length===2){
        const k=edgeKey(...ids);
        if(!edges.has(k))edges.set(k,[]);
        edges.get(k).push([w[c.findIndex(a=>a.id===ids[1])],v.id]);
      }
    }
    const n=c.every(v=>v.n)?c.reduce((r,v,i)=>r.addScaledVector(v.n,w[i]),new Vector3()).normalize():null;
    return {...v,n,uv,extra:blendData(c.map(v=>v.extra),w)};
  }
  for(const [i,{id,c}] of list.entries()){
    if(!split.has(id)){next.set(id,mesh.faces.get(id));continue;}
    const regions=byTriangle.get(i);
    if(!regions){next.set(mesh.nextFace++,c);continue;}
    const normal=polygonNormal(c);
    for(const shape of regions){
      const [ring,...holes]=shape.map(r=>r.map(([x,y])=>new Vector2(x,y)));
      const faces=ShapeUtils.triangulateShape(ring,holes),coords=[ring,...holes].flat();
      if(!faces.length)throw Error('投影轮廓过窄');
      for(const tri of faces){
        const f=tri.map(j=>corner(c,coords[j].toArray()));
        if(polygonNormal(f).dot(normal)<0)f.reverse();
        next.set(mesh.nextFace++,f);
      }
    }
  }
  for(const field of ['seams','sharpEdges'])if(mesh[field])mesh[field]=mesh[field].flatMap(([a,b])=>{
    const points=edges.get(edgeKey(a,b));if(!points)return [[a,b]];
    const chain=[Math.min(a,b),...points.sort((u,v)=>u[0]-v[0]).map(p=>p[1]),Math.max(a,b)];
    return chain.slice(1).map((v,i)=>[chain[i],v]);
  });
  mesh.faces=next;
}

export function cutMeshes(parts,op,projectors,matrix,world){
  const dim='XYZ'.indexOf(op.axis);
  if(dim<0)throw Error('请选择切割轴');
  const projection=op.type==='knifeProject';
  const flat=p=>[p.getComponent((dim+1)%3),p.getComponent((dim+2)%3)];
  const outline=projection?projectors.flatMap(m=>rows(m).map(({c})=>c.map(v=>flat(v.p.clone().applyMatrix4(matrix))))):null;
  const distance=projection?0:op.mm/1000/new Vector3().setFromMatrixColumn(world,dim).length();
  if(!Number.isFinite(distance))throw Error('剖切偏移无效');
  let changed=0;
  for(const mesh of parts){
    const list=rows(mesh);
    const job=spawnSync(paintToolsExecutable(),['mesh-cut'],{windowsHide:true,timeout:90000,
      input:JSON.stringify({outline,triangles:list.map(({c})=>c.map(v=>flat(v.p))),
        plane:projection?null:list.map(({c})=>c.map(v=>v.p.getComponent(dim)-distance))}),
      maxBuffer:Math.max(1024**2,Math.min(512*1024**2,capacity.faces*500))});
    if(job.error||job.status)throw Error(job.stderr?.toString().slice(-200)||'切割计算失败');
    const patches=JSON.parse(job.stdout);
    if(!patches.length)continue;
    changed+=patches.length;
    const old=new Set(mesh.faces.values());
    apply(mesh,list,patches);
    if(mesh.faces.size>capacity.faces)throw Error('切割结果超出面数预算');
    mesh.affected=new Set([...mesh.faces.values()].filter(f=>!old.has(f)));
  }
  if(!changed)throw Error('未穿过网格，请调整切割位置或投影轴');
}
