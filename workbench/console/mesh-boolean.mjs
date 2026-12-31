import {weldModelPositions} from './public/uv-selection-geometry.mjs';
import {surfaceGeometry} from './mesh-refinement.mjs';
import {plan} from './mesh-quad-plan.mjs';
import Module from 'manifold-3d';
import {spawnSync} from 'node:child_process';
import {Box3,Vector2,Vector3} from 'three';
import {ExtendedTriangle} from 'three-mesh-bvh';
import {polygonNormal,triangles} from './mesh-glb.mjs';
import {chartFaces} from './mesh-operators.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

let kernel;
// Base-level strokes only need the shared vertex map.
export function bindPrimitiveVertices(parts){
  // Record the first position of each local ID once, in corner order.
  const positions=[],locals=[];
  for(const part of parts){
    const local=new Map();
    for(const face of part.faces.values())for(const {id,p} of face)if(!local.has(id)){
      local.set(id,positions.length/3);
      positions.push(p.x,p.y,p.z);
    }
    locals.push(local);
  }
  // Preserve double precision, including small offsets on imported seams.
  const aliases=weldModelPositions({array:positions,count:positions.length/3,itemSize:3});
  let start=0,nextVertex=0;
  for(const local of locals){
    // Equal positions in the first primitive containing them stay distinct.
    // The last of those IDs is the seam representative for later primitives.
    // Rust always points to the first row. Reuse that row only after reading it.
    for(const [id,row] of local){
      const first=aliases[row];
      if(first<start)local.set(id,aliases[first]);
      else{
        aliases[first]=nextVertex;
        local.set(id,nextVertex++);
      }
    }
    start+=local.size;
  }
  return {locals,nextVertex};
}

export function combinePrimitives(parts){
  const {locals,nextVertex}=bindPrimitiveVertices(parts),bindings=[];
  const faces=new Map(),slots=new Map();
  for(const [slot,part] of parts.entries()){
    const local=locals[slot],ids=new Map();
    bindings.push({ids,local});
    for(const [source,face] of part.faces){
      const id=faces.size;slots.set(id,slot);ids.set(source,id);
      const merged=face.map(c=>({...c,id:local.get(c.id)}));
      merged.sourceTriangles=face.sourceTriangles;faces.set(id,merged);
    }
  }
  return {faces,slots,bindings,nextVertex,nextFace:faces.size};
}
function checkIntersectionsNative(tris){
  const count=tris.length;
  if(count<2)return true;
  let exe;
  try{exe=paintToolsExecutable();}catch{return false;}
  const idsBytes=count*12,vertsBytes=count*72;
  const buf=Buffer.allocUnsafe(4+idsBytes+vertsBytes);
  buf.writeUInt32LE(count,0);
  let ioff=4,voff=4+idsBytes;
  for(let i=0;i<count;i++){
    const {ids,points}=tris[i];
    buf.writeUInt32LE(ids[0]>>>0,ioff);
    buf.writeUInt32LE(ids[1]>>>0,ioff+4);
    buf.writeUInt32LE(ids[2]>>>0,ioff+8);
    ioff+=12;
    const [a,b,c]=points;
    buf.writeDoubleLE(a.x,voff);buf.writeDoubleLE(a.y,voff+8);buf.writeDoubleLE(a.z,voff+16);
    buf.writeDoubleLE(b.x,voff+24);buf.writeDoubleLE(b.y,voff+32);buf.writeDoubleLE(b.z,voff+40);
    buf.writeDoubleLE(c.x,voff+48);buf.writeDoubleLE(c.y,voff+56);buf.writeDoubleLE(c.z,voff+64);
    voff+=72;
  }
  const run=spawnSync(exe,['mesh-intersect'],{input:buf,windowsHide:true,maxBuffer:1024*1024});
  if(run.error||run.status!==0)return false;
  const reply=run.stdout.toString('utf8').trim();
  if(reply==='intersect')throw Error('实体包含自交或互相接触的独立表面');
  return reply==='ok';
}
function checkIntersectionsFallback(raw){
  const tris=raw.map(({ids,points})=>({ids,triangle:new ExtendedTriangle(...points),box:new Box3().setFromPoints(points)}));
  tris.sort((a,b)=>a.box.min.x-b.box.min.x);
  let comparisons=0;
  for(let i=0;i<tris.length;i++){
    const a=tris[i];
    for(let j=i+1;j<tris.length&&tris[j].box.min.x<=a.box.max.x;j++){
      if(++comparisons>12_000_000)throw Error('实体过于密集，无法在交互预算内检查自交');
      const b=tris[j];
      if(!a.box.intersectsBox(b.box)||a.ids.some(id=>b.ids.includes(id)))continue;
      if(a.triangle.intersectsTriangle(b.triangle))throw Error('实体包含自交或互相接触的独立表面');
    }
  }
}
function checkIntersections(tris){
  if(!checkIntersectionsNative(tris))checkIntersectionsFallback(tris);
}
export async function booleanMesh(target,cutter,matrix,wallSlot=0,mode='difference',repair=false,others=[],tolerant=false){
  const lib=await (kernel??=Module().then(lib=>{lib.setup();return lib;}));
  const first=lib.Manifold.reserveIDs(2),owned=[];
  const area=(a,b,c)=>b.clone().sub(a).cross(c.clone().sub(a)).length()/2;
  const originalArea=new Map(),remainingArea=new Map();
  const patched=new Set();
  function operand(mesh,id,transform){
    try{return exact(mesh,id,transform);}
    catch(error){
      if(!tolerant)throw error;
      if(mesh.slots&&id===first)throw Error('多材质目标不能重建 UV，请先清理目标网格');
      const rebuilt={...mesh};
      surfaceGeometry(rebuilt,{type:'voxel',count:48,windingRepair:true});
      if(id===first){
        originalArea.clear();
        for(const key of rebuilt.faces.keys())patched.add(key);
      }
      return solid(rebuilt,id,transform);
    }
  }
  function exact(mesh,id,transform){
    if(!repair)return solid(mesh,id,transform);
    const {caps,reverse,shells}=plan(mesh,new Set(),'repairSolid');
    const rows=Array.from(mesh.faces);
    if(caps.length){
      const points=new Map();
      for(const [,face] of rows)for(const c of face)points.set(c.id,c);
      let next=mesh.nextFace;
      for(const ring of caps){
        if(id===first)patched.add(next);
        rows.push([next++,ring.map(i=>({...points.get(i),n:null}))]);
      }
    }
    for(const index of reverse){
      const face=rows[index][1];
      rows[index][1]=face.slice().reverse().map(c=>({...c,n:null}));
    }
    // Keep the original face IDs on every operand for material lookup.
    const parts=shells.map(shell=>solid({faces:shell.map(i=>rows[i])},id,transform));
    if(parts.length===1)return parts[0];
    const union=lib.Manifold.union(parts);owned.push(union);
    if(union.status()!=='NoError'||union.isEmpty())throw Error('独立壳体无法合并');
    return union;
  }
  function solid(mesh,id,transform){
    const props=[],indices=[],from=[],to=[],vertices=new Map(),faceIDs=[],collision=[];
    for(const [faceID,face] of mesh.faces){
      const start=props.length/8,normal=polygonNormal(face);
      for(const c of face){
        const pos=transform?c.p.clone().applyMatrix4(transform):c.p,index=props.length/8;
        if(vertices.has(c.id)){from.push(index);to.push(vertices.get(c.id));}else vertices.set(c.id,index);
        props.push(pos.x,pos.y,pos.z,c.uv.x,c.uv.y,...(c.n??normal).toArray());
      }
      for(const tri of triangles(face)){
        const points=tri.map(i=>face[i].p);
        collision.push({points,ids:tri.map(i=>face[i].id)});
        if(transform&&transform.determinant()<0)tri.reverse();
        indices.push(...tri.map(i=>i+start));
        faceIDs.push(faceID);
        if(id===first)originalArea.set(faceID,(originalArea.get(faceID)??0)+area(...tri.map(i=>face[i].p)));
      }
    }
    checkIntersections(collision);
    const raw=new lib.Mesh({numProp:8,vertProperties:Float32Array.from(props),triVerts:Uint32Array.from(indices),faceID:Uint32Array.from(faceIDs),
      mergeFromVert:Uint32Array.from(from),mergeToVert:Uint32Array.from(to),
      runIndex:Uint32Array.of(0,indices.length),runOriginalID:Uint32Array.of(id)});
    const result=new lib.Manifold(raw);owned.push(result);
    if(result.status()!=='NoError'||!(result.volume()>0))throw Error('布尔运算需要法线朝外的封闭流形实体');
    return result;
  }
  try{
    const a=operand(target,first),tools=[operand(cutter,first+1,matrix),
      ...others.map(({mesh,matrix})=>operand(mesh,first+1,matrix))];
    const b=tools.length===1?tools[0]:lib.Manifold.union(tools);
    if(tools.length>1)owned.push(b);
    if(b.status()!=='NoError'||b.isEmpty())throw Error('无法合并切割集合');
    const result=mode==='union'?a.add(b):mode==='intersection'?a.intersect(b):a.subtract(b);owned.push(result);
    if(result.status()!=='NoError'||result.isEmpty())throw Error('运算结果为空或网格无效');
    if(mode==='difference'&&!(a.volume()-result.volume()>Math.max(1e-16,a.volume()*1e-12)))throw Error('切割体未穿入目标实体');
    const raw=result.getMesh(),verts=raw.vertProperties,stride=raw.numProp,canonical=new Map(),walls=[];
    raw.mergeFromVert.forEach((v,i)=>canonical.set(v,raw.mergeToVert[i]));
    const origins=new Map(),outputSlots=new Map();
    target.faces.clear();target.nextFace=0;target.nextVertex=verts.length/stride;
    for(let run=0;run<raw.runOriginalID.length;run++){
      for(let i=raw.runIndex[run];i<raw.runIndex[run+1];i+=3){
        const cut=raw.runOriginalID[run]===first+1||patched.has(raw.faceID[i/3]),face=Array.from(raw.triVerts.subarray(i,i+3),index=>{
          const j=index*stride;return {id:canonical.get(index)??index,p:new Vector3(...verts.subarray(j,j+3)),
            uv:new Vector2(verts[j+3],verts[j+4]),n:cut?null:new Vector3(...verts.subarray(j+5,j+8)).normalize()};
        });
        polygonNormal(face);const id=target.nextFace++;target.faces.set(id,face);
        outputSlots.set(id,cut?wallSlot:(target.slots?.get(raw.faceID[i/3])??0));
        if(cut)walls.push(face);
        else{const id=raw.faceID[i/3];origins.set(face,id);
          remainingArea.set(id,(remainingArea.get(id)??0)+area(...face.map(c=>c.p)));}
      }
    }
    if(target.slots){
      const sameMaterial=new Map([...target.faces].filter(([id])=>target.materials[outputSlots.get(id)]===target.materials[wallSlot]));
      const charts={...target,faces:sameMaterial};
      chartFaces(charts,walls);
      if(charts.temporaryUV)target.temporaryUV=true;
      target.slots=outputSlots;
    }else chartFaces(target,walls);
    target.affected=new Set(walls);
    for(const [face,id] of origins)if(Math.abs(originalArea.get(id)-remainingArea.get(id))>Math.max(1e-13,originalArea.get(id)*1e-5))
      target.affected.add(face);
  }catch(error){throw Error('布尔运算失败：'+(error.message||String(error)));}
  finally{for(const item of owned.reverse())item.delete();}
}
