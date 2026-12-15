// Read-only context for small static meshes. Only the current workbench can
// supply a snapshot. No file name, external resource or script comes from a tool.
import {Vector3} from 'three';
import {unpack,rows,worldMatrix} from '../../mesh-glb.mjs';

const maxBytes=4*1024*1024,maxVertices=20000,maxIndices=60000;
const round=(value,places=6)=>Number(value.toFixed(places));
const requireMesh=ok=>{if(!ok)throw Error('unsupported static mesh');};
const edge=(a,b)=>a<b?a*maxVertices+b:b*maxVertices+a;

function countEdges(faces){
  const counts=new Map();
  for(const face of faces)for(let i=0;i<3;i++){
    const key=edge(face[i],face[(i+1)%3]);
    counts.set(key,(counts.get(key)??0)+1);
  }
  return counts;
}

// A planar end cap must have exactly one closed boundary. Reject islands and
// holes rather than guessing a profile from the bounding box or vertex order.
function boundary(faces){
  const adjacent=new Map();
  for(const [key,count] of countEdges(faces)){
    if(count!==1)continue;
    const a=Math.floor(key/maxVertices),b=key%maxVertices;
    if((adjacent.get(a)?.length??0)>=2||(adjacent.get(b)?.length??0)>=2)return;
    adjacent.set(a,[...(adjacent.get(a)??[]),b]);
    adjacent.set(b,[...(adjacent.get(b)??[]),a]);
  }
  if(adjacent.size<3||adjacent.size>512||[...adjacent.values()].some(list=>list.length!==2))return;
  const [start]=adjacent.keys(),loop=[];
  let index=start;
  do{
    if(loop.length>=adjacent.size)return;
    const next=adjacent.get(index).find(i=>i!==loop.at(-1));
    loop.push(index);index=next;
  }while(index!==start);
  if(loop.length===adjacent.size)return loop;
}

function crossSection(points,faces,axis,lo,hi){
  if(hi<=lo||!points.every(p=>p[axis]===lo||p[axis]===hi))return;
  const cap=value=>boundary(faces.filter(f=>f.every(i=>points[i][axis]===value)))?.map(i=>
    points[i].filter((_,k)=>k!==axis));
  const top=cap(hi),bottom=cap(lo);
  if(!top||top.length!==bottom?.length)return;
  const segments=loop=>loop.map((p,i)=>[p.join(','),loop[(i+1)%loop.length].join(',')].sort().join('|')).sort();
  if(segments(top).join('/')!==segments(bottom).join('/'))return;
  const n=top.length,center=[0,1].map(k=>top.reduce((sum,p)=>sum+p[k],0)/n);
  const area=top.reduce((s,[x,y],i)=>s+x*top[(i+1)%n][1]-y*top[(i+1)%n][0],0);
  if(!area)return;
  const groups=new Map();
  for(let i=0;i<n;i++){
    const [x,y]=top[i],[ax,ay]=top[(i+n-1)%n],[bx,by]=top[(i+1)%n];
    const cross=(ax-x)*(by-y)-(ay-y)*(bx-x),dot=(ax-x)*(bx-x)+(ay-y)*(by-y);
    const angle=Math.atan2(Math.abs(cross),dot)*180/Math.PI;
    const radius=round(Math.hypot(x-center[0],y-center[1]),4);
    const angle_deg=round(area*cross>0?360-angle:angle,2);
    const key=radius+'/'+angle_deg;
    const group=groups.get(key)??{count:0,radius,angle_deg};
    group.count++;groups.set(key,group);
  }
  return {axis:'XYZ'[axis],thickness:round(hi-lo),plane:'XYZ'.replace('XYZ'[axis],''),
    center:center.map(v=>round(v)),vertices:n,
    ...(groups.size<=8?{corners:[...groups.values()].sort((a,b)=>b.radius-a.radius)}:{})};
}

export function meshSummary(bytes){
  requireMesh(bytes.length<=maxBytes);
  const file=unpack(bytes),{doc,bin}=file;
  const offset=20+bytes.readUInt32LE(12),size=bytes.readUInt32LE(offset);
  requireMesh(doc.asset?.version==='2.0'&&offset+8+size===bytes.length&&size>=bin.length&&size-bin.length<=3&&
    doc.buffers.length===1&&doc.buffers[0].byteLength===bin.length&&!doc.buffers[0].uri&&
    !doc.animations?.length&&doc.nodes.length<=256&&!doc.extensionsRequired?.length);
  let vertices=0,indices=0,meshes=0;
  const points=[],faces=[],ids=new Map(),seen=new Set(),stack=[...doc.scenes[doc.scene??0].nodes];
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  function read(id,vector){
    const a=doc.accessors[id],v=doc.bufferViews[a.bufferView];
    requireMesh(Number.isSafeInteger(id)&&!a.normalized&&
      (vector?a.componentType===5126:[5121,5123,5125].includes(a.componentType)));
    const width=vector?12:a.componentType===5121?1:a.componentType===5123?2:4;
    const start=a.byteOffset??0,step=v.byteStride??width,base=v.byteOffset??0;
    requireMesh([start,step,base,v.byteLength,a.count].every(x=>Number.isSafeInteger(x)&&x>=0)&&
      start+(a.count-1)*step+width<=v.byteLength&&base+v.byteLength<=bin.length);
    if(vector)requireMesh((vertices+=a.count)<=maxVertices);
    else requireMesh((indices+=a.count)<=maxIndices);
    return rows(file,id,vector?'VEC3':'SCALAR');
  }
  while(stack.length){
    const id=stack.pop(),node=doc.nodes[id];
    requireMesh(Number.isSafeInteger(id)&&node&&!seen.has(id)&&node.skin===undefined&&
      !node.extensions?.EXT_mesh_gpu_instancing&&(node.children?.length??0)<=256);
    seen.add(id);
    for(const child of node.children??[])stack.push(child);
    if(node.mesh===undefined)continue;
    meshes++;
    const matrix=worldMatrix(doc,id);
    for(const prim of doc.meshes[node.mesh].primitives){
      requireMesh((prim.mode??4)===4&&!prim.targets?.length&&!prim.extensions?.KHR_draco_mesh_compression);
      const local=read(prim.attributes.POSITION,true);
      const order=prim.indices===undefined?local.map((_,i)=>i):read(prim.indices,false).flat();
      if(prim.indices===undefined)requireMesh((indices+=order.length)<=maxIndices);
      requireMesh(order.length%3===0);
      const used=new Map();
      function vertex(i){
        if(used.has(i))return used.get(i);
        requireMesh(local[i]);
        const p=new Vector3().fromArray(local[i]).applyMatrix4(matrix).toArray().map(x=>round(x));
        requireMesh(p.every(x=>Number.isFinite(x)&&Math.abs(x)<1e12));
        const key=meshes+'|'+p.join(',');
        if(!ids.has(key)){
          ids.set(key,points.length);points.push(p);
          for(let j=0;j<3;j++){min[j]=Math.min(min[j],p[j]);max[j]=Math.max(max[j],p[j]);}
        }
        used.set(i,ids.get(key));return ids.get(key);
      }
      for(let i=0;i<order.length;i+=3){
        const tri=order.slice(i,i+3).map(vertex);
        requireMesh(new Set(tri).size===3);
        faces.push(tri);
      }
    }
  }
  requireMesh(faces.length);
  const counts=[...countEdges(faces).values()],extent=max.map((v,i)=>round(v-min[i]));
  const summary={read_back:true,meshes,positions:points.length,triangles:faces.length,size_xyz:extent,
    min_xyz:min,max_xyz:max,boundary_edges:counts.filter(v=>v===1).length,nonmanifold_edges:counts.filter(v=>v!==2).length};
  if(meshes===1&&!summary.nonmanifold_edges){
    for(const i of [0,1,2].sort((a,b)=>extent[a]-extent[b])){
      const shape=crossSection(points,faces,i,min[i],max[i]);
      if(shape){summary.profile=shape;break;}
    }
  }
  return summary;
}

export async function modelContext({project,revision,origin,signal,request=fetch}){
  let r;
  try{
    r=await request(origin+'/api/projects/'+project+'/paint/model-glb',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({revision}),signal,redirect:'error'});
    const length=Number(r.headers.get('content-length'));
    if(!r.ok||r.headers.get('x-paint-revision')!==String(revision))return {read_back:false,reason:'unavailable'};
    if(!Number.isSafeInteger(length)||length<28||length>maxBytes)return {read_back:false,reason:'size_limit'};
    const bytes=Buffer.alloc(length);
    let offset=0;
    for await(const chunk of r.body){
      requireMesh(offset+chunk.length<=length);
      bytes.set(chunk,offset);offset+=chunk.length;
    }
    requireMesh(offset===length);
    return meshSummary(bytes);
  }catch{
    return {read_back:false,reason:'unsupported_snapshot'};
  }finally{
    if(r?.body&&!r.bodyUsed)await r.body.cancel().catch(()=>{});
  }
}
