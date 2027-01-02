import {subdivisionInput} from './mesh-subdivision-cage.mjs';
import {blendData,refineCornerData} from './mesh-corner-data.mjs';
import {capacity,weightedEditNormals} from './public/uv-selection-geometry.mjs';
import {combinePrimitives} from './mesh-boolean.mjs';
import {spawnSync} from 'node:child_process';
import {Vector2,Vector3} from 'three';
import {paintToolsExecutable} from './paint-tools.mjs';
import {boundary,edgeKey,polygonNormal,triangles} from './mesh-glb.mjs';

// Rust emits a transient, UV-aware indexed surface. Keep the worker's
// external reply schema stable and avoid materializing editable JS corners.
function packedSurface(bytes,highlight=true,binary=false){
  if(bytes.length<12||bytes.toString('ascii',0,4)!=='MSP1')throw Error('细分预览数据无效');
  const faceCount=bytes.readUInt32LE(4),rows=bytes.readUInt32LE(8);
  if(faceCount>capacity.faces||bytes.length!==12+rows*32+faceCount*24)throw Error('细分预览长度无效');
  let offset=12;
  const take=n=>{
    const start=offset;offset+=n*4;
    return binary?bytes.subarray(start,offset):bytes.toString('base64',start,offset);
  };
  const highlighted=Buffer.allocUnsafe(highlight?faceCount*8:0);
  for(let i=0;i<highlighted.length/4;i++)highlighted.writeUInt32LE(i,4*i);
  return {faceCount,packed:{encoding:binary?'binary32':'indexed32',positions:take(rows*3),normals:take(rows*3),
    uvs:take(rows*2),indices:take(faceCount*6),affected:binary?highlighted:highlighted.toString('base64')}};
}

function packedParts(bytes,counts,active,binary){
  let offset=4;
  const parts=counts.map((count,i)=>{
    if(offset+12>bytes.length||bytes.readUInt32LE(offset+4)!==count)throw Error('细分预览材质范围无效');
    const start=offset;
    offset+=12+bytes.readUInt32LE(start+8)*32+count*24;
    return packedSurface(bytes.subarray(start,offset),i===active,binary).packed;
  });
  if(offset!==bytes.length)throw Error('细分预览材质数据不完整');
  return parts;
}

export function surfaceGeometry(mesh,op,preview=false,partitions,binary=false){
  const voxel=op.type==='voxel',points=[],ids=new Map(),faces=[],crease=[];
  if(voxel&&!op.windingRepair&&boundary([...mesh.faces.values()]).length)throw Error('体素重构需要封闭网格');
  for(const face of mesh.faces.values()){
    const rows=face.map(c=>{
      if(!ids.has(c.id))ids.set(c.id,points.push(c.p.toArray())-1);
      return [ids.get(c.id),c.uv.toArray()];
    });
    if(voxel)for(const tri of triangles(face))faces.push(tri.map(i=>rows[i]));
    else faces.push(rows);
  }
  if(op.edge){
    if(!op.edge.length||op.edge.length%2||!Number.isFinite(op.factor)||op.factor<0||op.factor>1)
      throw Error('请选中有效折痕边，权重应为 0 到 1');
    for(let i=0;i<op.edge.length;i+=2)
      crease.push([ids.get(mesh.renderIds[op.edge[i]]),ids.get(mesh.renderIds[op.edge[i+1]]),op.factor]);
  }
  const marked=[];
  for(const [name,flag] of [['seams',1],['sharpEdges',2]])for(const [a,b] of mesh[name]??[]){
    if(ids.has(a)&&ids.has(b))marked.push([ids.get(a),ids.get(b),flag]);
  }
  const result=spawnSync(paintToolsExecutable(),['model-surface'],{
    input:JSON.stringify({points,faces,winding_repair:!!op.windingRepair,crease,marked,preview,preview_parts:partitions?.sizes,levels:voxel?0:op.count,resolution:voxel?op.count:0}),
    windowsHide:true,timeout:Math.max(45000,Math.ceil(capacity.faces/4)),maxBuffer:Math.max(1024**2,Math.min(480*1024*1024,capacity.faces*400))
  });
  if(result.error||result.status!==0)throw Error(result.stderr?.toString().trim().slice(-180)||'网格求值失败，请降低精度');
  if(preview&&result.stdout.toString('ascii',0,4)==='MSP1')return packedSurface(result.stdout,true,binary);
  // Older tools ignore preview_parts and return editable JSON, never a merged single-material preview.
  if(partitions&&result.stdout.toString('ascii',0,4)==='MSP2')return packedParts(result.stdout,partitions.counts,op.primitive,binary);
  const out=JSON.parse(result.stdout),positions=out.points.map(p=>new Vector3(...p));
  const channels=!voxel&&faces.length&&Array.from(mesh.faces.values()).some(f=>f[0].extra)&&
    refineCornerData(Array.from(mesh.faces.values(),f=>f.map(c=>c.extra)),op.count);
  mesh.faces=new Map(out.faces.map((row,i)=>[i,row.map(([id,uv],j)=>({id,extra:channels?.[i]?.[j],p:positions[id],uv:new Vector2(...uv)}))]));
  mesh.nextVertex=positions.length;mesh.nextFace=mesh.faces.size;
  mesh.sharpEdges=[];mesh.seams=[];
  for(const [a,b,flag] of out.marked){
    if(flag&1)mesh.seams.push([a,b]);
    if(flag&2)mesh.sharpEdges.push([a,b]);
  }
  if(!voxel)editNormals(mesh,{});
}

export function subdivideSlots(parts,op,preview=false,binary=false,inspect=false){
  if(!op.count&&!op.cageMoves&&!inspect)return;
  // Enumerate handles on exactly the welded input used by Catmull-Clark.
  const joined=parts.length===1?parts[0]:combinePrimitives(parts);
  if(inspect||op.cageMoves){
    const cage=subdivisionInput(joined,op,inspect);
    if(inspect)return {cage};
  }
  if(!op.count){
    // Level zero keeps each part's own IDs and split corner attributes.
    for(const [slot,{ids}] of (joined.bindings??[]).entries()){
      for(const [src,id] of ids){
        const face=parts[slot].faces.get(src),moved=joined.faces.get(id);
        face.forEach((c,j)=>{
          if(c.p!==moved[j].p||c.n!==moved[j].n)face[j]={...c,p:moved[j].p,n:moved[j].n};
        });
      }
    }
    return;
  }
  if(parts.length===1){
    const result=surfaceGeometry(parts[0],op,preview,undefined,binary);
    if(result)return {faceCount:result.faceCount,packed:[result.packed]};
    return;
  }
  for(const field of ['seams','sharpEdges'])joined[field]=parts.flatMap((part,i)=>
    (part[field]??[]).map(edge=>edge.map(id=>joined.bindings[i].local.get(id))));
  if(op.edge)joined.renderIds=parts[op.primitive].renderIds.map(id=>joined.bindings[op.primitive].local.get(id));
  const counts=parts.map(()=>0);
  for(const [id,f] of joined.faces)counts[joined.slots.get(id)]+=f.length*4**(op.count-1);
  const packed=surfaceGeometry(joined,op,false,preview?{sizes:parts.map(p=>p.faces.size),counts}:undefined,binary);
  if(packed)return {faceCount:counts.reduce((a,b)=>a+b,0),packed};
  for(const part of parts){
    part.faces=new Map();part.nextFace=joined.nextFace;part.nextVertex=joined.nextVertex;
    part.sharpEdges=joined.sharpEdges;part.seams=joined.seams;
  }
  // Catmull-Clark emits one child per input corner, then four per quad.
  let id=0;
  for(const [slot,count] of counts.entries())for(let i=0;i<count;i++){
    parts[slot].faces.set(id,joined.faces.get(id));id++;
  }
  if(id!==joined.faces.size)throw Error('细分后的材质映射无效');
}

export function editNormals(mesh,op){
  const selection=op.triangles&&new Set(op.triangles.map(i=>mesh.triFaces[i]));
  if(selection&&(!selection.size||selection.has(undefined)))throw Error('请选择有效面');
  const weighted=new Map(),axis=op.axis&&new Vector3(...op.axis).normalize();
  if(axis&&!axis.lengthSq())throw Error('法线方向不能为零');
  const normals=!axis&&weightedEditNormals(mesh);
  if(!axis&&!normals)for(const face of mesh.faces.values()){
    const n=new Vector3(),a=face[0].p;
    for(let i=1;i+1<face.length;i++)n.add(face[i].p.clone().sub(a).cross(face[i+1].p.clone().sub(a)));
    for(const {id} of face){
      if(!weighted.has(id))weighted.set(id,new Vector3());
      weighted.get(id).add(n);
    }
  }
  for(const [id,face] of mesh.faces){
    if(selection&&!selection.has(id))continue;
    const next=face.map(c=>{
      const n=normals?new Vector3().fromArray(normals,3*c.id):axis?.clone()??weighted.get(c.id).clone().normalize();
      return {...c,n:n.lengthSq()?n:polygonNormal(face)};
    });
    next.sourceTriangles=face.sourceTriangles;mesh.faces.set(id,next);
  }
}

// Only split long edges incident to moved vertices. Share midpoint IDs across
// all adjacent triangles, interpolating UVs independently on each chart.
export function refineStroke(mesh,op){
  if(!Number.isFinite(op.mm)||op.mm<=0||op.positions?.length!==op.vertices?.length*3||
    !op.positions.every(Number.isFinite))throw Error('动态拓扑笔触无效');
  const moves=new Map(),splits=new Map(),trianglesOut=[];
  op.vertices.forEach((row,i)=>{
    const id=mesh.renderIds[row];if(id==null)throw Error('笔触顶点已变化');
    moves.set(id,new Vector3().fromArray(op.positions,3*i));
  });
  const untouched=[];
  for(const face of mesh.faces.values()){
    if(!face.some(c=>moves.has(c.id))){untouched.push(face);continue;}
    for(const tri of triangles(face)){
      const corners=tri.map(i=>face[i]).map(c=>moves.has(c.id)?{...c,p:moves.get(c.id),n:null}:c);
      trianglesOut.push(corners);
      for(const [i,a] of corners.entries()){
        const b=corners[(i+1)%3],key=edgeKey(a.id,b.id);
        if((moves.has(a.id)||moves.has(b.id))&&!splits.has(key)&&a.p.distanceTo(b.p)>op.mm/1000)
          splits.set(key,mesh.nextVertex++);
      }
    }
  }
  if(untouched.length+trianglesOut.length+2*splits.size>capacity.faces)throw Error('局部细分超过面数限制，请调大笔刷');
  const out=new Map(),emit=(...face)=>out.set(out.size,face);
  for(const f of untouched)out.set(out.size,f);
  for(const tri of trianglesOut){
    let pieces=[tri];
    for(let i=0;i<3;i++){
      const a=tri[i],b=tri[(i+1)%3],id=splits.get(edgeKey(a.id,b.id));
      if(id==null)continue;
      const mid={id,p:a.p.clone().lerp(b.p,.5),uv:a.uv.clone().lerp(b.uv,.5),n:null};
      if(a.extra)mid.extra=blendData([a.extra,b.extra],[.5,.5]);
      pieces=pieces.flatMap(f=>{
        const j=f.indexOf(a);
        if(j<0||f[(j+1)%3]!==b)return [f];
        const c=f[(j+2)%3];return [[a,mid,c],[mid,b,c]];
      });
    }
    for(const f of pieces)emit(...f);
  }
  for(const name of ['seams','sharpEdges'])if(mesh[name])mesh[name]=mesh[name].flatMap(([a,b])=>{
    const mid=splits.get(edgeKey(a,b));
    return mid==null?[[a,b]]:[[a,mid],[mid,b]];
  });
  mesh.faces=out;mesh.nextFace=out.size;
}
