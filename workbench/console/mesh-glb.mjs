import {readCornerData,writeCornerData} from './mesh-corner-data.mjs';
import {getHeapStatistics} from 'node:v8';
import {capacity,recommendedCapacity,visitMarkedEdges,editBoundary,editVertexIds,packEditTriangles,reserveEditUV} from './public/uv-selection-geometry.mjs';
import {Matrix4,Quaternion,ShapeUtils,Vector2,Vector3} from 'three';

export function unpack(bytes){
  if(bytes.length<28||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||
    bytes.readUInt32LE(8)!==bytes.length||bytes.readUInt32LE(16)!==0x4e4f534a)throw Error('需要二进制 glTF 2.0 文件');
  const offset=20+bytes.readUInt32LE(12);
  if(offset+8>bytes.length||bytes.readUInt32LE(offset+4)!==0x004e4942)throw Error('缺少 GLB 二进制块');
  const doc=JSON.parse(bytes.toString('utf8',20,offset));
  return {doc,bin:bytes.subarray(offset+8,offset+8+doc.buffers[0].byteLength)};
}

export function writer(doc,original){
  const parts=[original];
  let length=original.length;
  function append(data){
    const pad=(4-length%4)%4;
    parts.push(Buffer.alloc(pad),data);
    const byteOffset=length+pad;
    length=byteOffset+data.length;
    return doc.bufferViews.push({buffer:0,byteOffset,byteLength:data.length})-1;
  }
  function attribute(values,type,componentType,extras){
    const dims={VEC4:4,VEC3:3,VEC2:2,SCALAR:1}[type],count=values.length/dims;
    const Type=componentType===5126?Float32Array:componentType===5123?Uint16Array:Uint32Array;
    const bytes=values instanceof Type?values:new Type(values);
    const accessor={bufferView:append(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)),componentType,count,type,extras};
    if(type==='VEC3'){
      accessor.min=[Infinity,Infinity,Infinity];accessor.max=[-Infinity,-Infinity,-Infinity];
      for(let i=0;i<bytes.length;i++){
        const v=bytes[i];if(!Number.isFinite(v))throw Error('网格坐标无效');
        const k=i%3;accessor.min[k]=Math.min(accessor.min[k],v);accessor.max[k]=Math.max(accessor.max[k],v);
      }
    }
    return doc.accessors.push(accessor)-1;
  }
  return {append,attribute,binary(){doc.buffers[0].byteLength=length;return Buffer.concat(parts,length);},finish(seal){
    doc.buffers[0].byteLength=length;
    seal?.(doc,parts);
    const json=Buffer.from(JSON.stringify(doc)),n=(json.length+3)&~3,m=(length+3)&~3;
    const out=Buffer.alloc(28+n+m);
    [0x46546c67,2,out.length,n,0x4e4f534a].forEach((v,i)=>out.writeUInt32LE(v,i*4));
    out.fill(32,20,20+n);json.copy(out,20);out.writeUInt32LE(m,20+n);out.writeUInt32LE(0x004e4942,24+n);
    let at=28+n;for(const part of parts){part.copy(out,at);at+=part.length;}
    return out;
  }};
}

// Validate the whole accessor before reading any subrange. Both in-memory
// modeling and file-backed plugin pages share component and stride handling.
export function accessorRange(doc,id,type,byteLength,first=0,limit=Infinity){
  const a=doc.accessors[id],view=doc.bufferViews[a?.bufferView],dims={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[type];
  const format={5121:[1,'readUInt8'],5123:[2,'readUInt16LE'],5125:[4,'readUInt32LE'],5126:[4,'readFloatLE']}[a?.componentType];
  if(a?.type!==type||a.sparse||!view||view.buffer!==0||!format||!Number.isSafeInteger(a.count)||a.count<1)
    throw Error('此编辑工具需要普通三角网格、顶点和 UV 属性');
  if(a.count>capacity.triangles*3)throw Error('网格属性数量超出本机内存预算，请分段编辑');
  const [size,read]=format,start=(view.byteOffset??0)+(a.byteOffset??0),stride=view.byteStride??dims*size;
  if(![start,stride,first].every(Number.isSafeInteger)||first<0||start<0||stride<dims*size||
     start+(a.count-1)*stride+dims*size>byteLength)throw Error('网格缓冲区无效');
  const divisor=a.normalized?2**(8*size)-1:1;
  const count=Math.min(limit,Math.max(0,a.count-first));
  if(!Number.isSafeInteger(count)||count<0)throw Error('网格行数无效');
  // Flat views never escape loadPart. Interleaved or unaligned input is
  // unpacked once without constructing a temporary array for every vertex.
  const offset=start+first*stride;
  return {offset,length:count?(count-1)*stride+dims*size:0,
    flatValues(bin){
      if(a.componentType===5126&&divisor===1&&stride===dims*4&&(bin.byteOffset+offset)%4===0)
        return new Float32Array(bin.buffer,bin.byteOffset+offset,count*dims);
      const out=new Float64Array(count*dims);
      for(let i=0;i<count;i++)for(let k=0;k<dims;k++)out[i*dims+k]=bin[read](offset+i*stride+k*size)/divisor;
      return out;
    },
    decode(bin,base=0,flat=false){
      if(flat&&dims===1){
        const indices=new Array(count);
        for(let i=0;i<count;i++)indices[i]=bin[read](base+i*stride)/divisor;
        return indices;
      }
      return Array.from({length:count},(_,i)=>Array.from({length:dims},(_,k)=>bin[read](base+i*stride+k*size)/divisor));
    }};
}
export function rows({doc,bin},id,type,flat=false){
  const range=accessorRange(doc,id,type,bin.length);
  return range.decode(bin,range.offset,flat);
}

export function nodeParents(doc){
  const parents=new Map();
  doc.nodes.forEach((node,i)=>node.children?.forEach(c=>parents.set(c,i)));
  return parents;
}
export function worldMatrix(doc,id,parents=nodeParents(doc)){
  const result=new Matrix4(),seen=new Set();
  for(let i=id;i!=null;i=parents.get(i)){
    if(seen.has(i)||!doc.nodes[i])throw Error('物体层级无效');seen.add(i);
    const {matrix,translation,rotation,scale}=doc.nodes[i];
    const local=matrix?new Matrix4().fromArray(matrix):new Matrix4().compose(new Vector3(...translation??[0,0,0]),
      new Quaternion(...rotation??[0,0,0,1]),new Vector3(...scale??[1,1,1]));
    result.premultiply(local);
  }
  if(Math.abs(result.determinant())<1e-14)throw Error('物体缩放为零');
  return result;
}

export function polygonNormal(corners){
  const n=new Vector3(),p=corners[0].p;
  for(let i=1;i+1<corners.length;i++)n.add(new Vector3().crossVectors(corners[i].p.clone().sub(p),corners[i+1].p.clone().sub(p)));
  if(n.lengthSq()<1e-26)throw Error('选区包含退化面');
  return n.normalize();
}
export function triangles(face){
  if(face.sourceTriangles)return face.sourceTriangles.map(tri=>tri.slice());
  if(face.length===3)return [[0,1,2]];
  const n=polygonNormal(face),axes=['x','y','z'].sort((a,b)=>Math.abs(n[b])-Math.abs(n[a]));
  const tris=ShapeUtils.triangulateShape(face.map(({p})=>new Vector2(p[axes[1]],p[axes[2]])),[]);
  if(tris.length!==face.length-2)throw Error('面自交或过窄，无法生成三角面');
  for(const tri of tris)if(polygonNormal(tri.map(i=>face[i])).dot(n)<0)tri.reverse();
  return tris;
}
export const edgeKey=(a,b)=>a<b?a+','+b:b+','+a;
// Edits keep the last orientation of each surviving rail. GLB extras use
// the first orientation in render order, after resolving each material slot.
export function survivingMarks(mesh,origins,limit=Infinity){
  const seams=new Map(),sharp=new Map();
  function visit(a,b,mask){
    const key=edgeKey(a,b);
    if((mask&1)&&(origins||!seams.has(key)))seams.set(key,[a,b]);
    if((mask&2)&&(origins||!sharp.has(key)))sharp.set(key,[a,b]);
  }
  if(!visitMarkedEdges(mesh,origins,limit,visit)){
    seams.clear();sharp.clear();
    const source=new Map();
    for(const [field,flag] of [['seams',1],['sharpEdges',2]])for(const [a,b] of mesh[field]??[]){
      const key=edgeKey(a,b);
      source.set(key,(source.get(key)??0)|flag);
    }
    for(const [row,face] of mesh.faces)if(row<limit)for(let i=0;i<face.length;i++){
      const a=face[i].id,b=face[(i+1)%face.length].id;
      const mask=source.get(edgeKey(origins?.get(a)??a,origins?.get(b)??b));
      if(mask)visit(a,b,mask);
    }
  }
  return {seams:[...seams.values()],sharpEdges:[...sharp.values()]};
}

export function reserveOriginalUV(file,part,cells,key='TEXCOORD_0'){
  if(part.attributes[key]==null)return;
  const read=(id,type)=>accessorRange(file.doc,id,type,file.bin.length).flatValues(file.bin);
  reserveEditUV(cells,read(part.attributes[key],'VEC2'),part.indices==null?null:read(part.indices,'SCALAR'));
}
export function boundary(faces){
  const rim=editBoundary(faces);
  if(rim)return rim;
  const edges=new Map();
  for(const face of faces)face.forEach((a,i)=>{
    const b=face[(i+1)%face.length],key=edgeKey(a.id,b.id),previous=edges.get(key);
    if(previous===null||previous&&previous[0].id===a.id)throw Error('选区含非流形边或相反的面绕序');
    edges.set(key,previous?null:[a,b]);
  });
  return [...edges.values()].filter(Boolean);
}
function ordered(edges){
  const next=new Map(edges.map(edge=>[edge[0].id,edge])),result=[];
  if(!edges.length||next.size!==edges.length)throw Error('多边形边界不唯一');
  let vertex=edges[0][0].id;
  while(next.has(vertex)){const [a,b]=next.get(vertex);result.push(a);next.delete(vertex);vertex=b.id;}
  if(next.size||vertex!==result[0].id)throw Error('多边形具有多个边界环');
  return result;
}
// Two authored triangles usually form a quad. Match the first surviving
// boundary edge and take each corner from its outgoing triangle (split UVs).
function authoredQuad(a,b){
  for(let i=0;i<3;i++){
    const u=a[i].id,v=a[(i+1)%3].id;
    for(let j=0;j<3;j++){
      if(b[j].id!==v||b[(j+1)%3].id!==u)continue;
      const x=a[(i+2)%3].id,y=b[(j+2)%3].id;
      if(u===v||u===x||u===y||v===x||v===y||x===y)return;
      const start=b[(j+1)%3],tip=b[(j+2)%3];
      const face=i===1?[a[0],start,tip,a[2]]:[a[(i+1)%3],a[(i+2)%3],start,tip];
      const local=({id})=>id===face[0].id?0:id===face[1].id?1:id===face[2].id?2:3;
      face.sourceTriangles=[a.map(local),b.map(local)];
      return face;
    }
  }
}
// Collapse an interior fan only when retriangulating its rim preserves
// the surface and its interpolated channels (e.g. built-in cylinder caps).
function planarFan(face,tris,indices,part){
  if(tris.length!==face.length||part.extras.arachneSharpEdges?.length||part.extras.arachneSeams?.length)return false;
  const center=tris[0].find(c=>!indices.has(c.id));
  if(!center||!tris.every(t=>t.some(c=>c.id===center.id)))return false;
  const normal=polygonNormal(face),a=face[0],u=a.p.clone().sub(center.p),r=u.length();
  if(!r)return false;
  u.normalize();
  const v=normal.clone().cross(u);
  const y=c=>v.dot(c.p.clone().sub(center.p));
  const b=face.reduce((best,c)=>Math.abs(y(c))>Math.abs(y(best))?c:best);
  if(Math.abs(y(b))<r*1e-6)return false;
  const du=a.uv.clone().sub(center.uv).divideScalar(r);
  const dv=b.uv.clone().sub(center.uv).addScaledVector(du,-u.dot(b.p.clone().sub(center.p))).divideScalar(y(b));
  return tris.every(t=>polygonNormal(t).dot(normal)>.999999&&t.every(c=>{
    if(c.extra||c.n&&c.n.distanceToSquared(center.n)>1e-12)return false;
    const d=c.p.clone().sub(center.p);
    return Math.abs(normal.dot(d))<=r*1e-6&&center.uv.clone().addScaledVector(du,u.dot(d))
      .addScaledVector(dv,v.dot(d)).distanceToSquared(c.uv)<1e-12;
  }));
}
export function loadPart(file,node,primitive=0,useAccessorIds=false,planarTemplate=false){
  const {doc}=file,obj=doc.nodes[node],part=doc.meshes[obj?.mesh]?.primitives[primitive];
  if(!part)throw Error('请选择有效的网格图元');
  if(part.targets&&!part.targets.length||part.extensions)throw Error('形态键或扩展请先转换为可编辑副本');
  if(![undefined,4].includes(part.mode))throw Error('网格编辑需要普通三角网格');
  if(part.attributes?.TEXCOORD_0==null)throw Error('网格缺少 TEXCOORD_0（UV0），请先对副本展开 UV，再重新导入');
  const count=doc.accessors[part.indices??part.attributes.POSITION]?.count;
  if(count>capacity.faces*3&&!part.extras?.arachneFaceGroups)
    throw Error('此分段有 '+count/3+' 个三角面，超过本机编辑预算 '+capacity.faces+'。请在设置 → 系统与性能中调整，或拆分网格');
  // Bound temporary JS vectors/maps before expanding any accessor.
  const estimated=count*112+doc.accessors[part.attributes.POSITION]?.count*640;
  if(estimated>128*1024**2){
    const {heap_size_limit,used_heap_size}=getHeapStatistics();
    const free=heap_size_limit-used_heap_size;
    if(estimated>=free)throw Error('网格展开所需内存超过当前编辑进程的可用堆空间，请拆分模型');
    if(process.env.ARACHNE_RAISED_MESH!=='1'&&capacity.faces<=recommendedCapacity.faces&&estimated>Math.min(free,process.availableMemory?.()||Infinity)*.7)
      throw Error('网格展开预计超过可用内存的 70%，可在设置中提高单网格编辑面数或拆分模型');
  }
  const flat=(id,type)=>accessorRange(doc,id,type,file.bin.length).flatValues(file.bin);
  const a=part.attributes,pos=flat(a.POSITION,'VEC3'),uv=flat(a.TEXCOORD_0,'VEC2');
  const normals=a.NORMAL==null?null:flat(a.NORMAL,'VEC3'),vertices=pos.length/3;
  if(uv.length!==vertices*2||normals&&normals.length!==pos.length)throw Error('网格属性数量不匹配');
  const extra=readCornerData(doc,part,obj.skin,vertices,flat);
  const weld=doc.accessors[a.POSITION].extras?.arachneVertexGroups;
  const ids=weld||useAccessorIds?null:editVertexIds(pos),groupsById=new Map(),corners=new Array(vertices);
  for(let i=0;i<vertices;i++){
    let id=ids?ids[i]:i;
    if(weld){
      if(!groupsById.has(weld[i]))groupsById.set(weld[i],i);
      id=groupsById.get(weld[i]);
    }
    corners[i]={...extra&&{extra:extra(i)},p:new Vector3().fromArray(pos,3*i),id,uv:new Vector2().fromArray(uv,2*i),
      n:normals?new Vector3().fromArray(normals,3*i):null};
  }
  const indices=part.indices==null?corners.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
  const authored=part.extras?.arachneFaceGroups,groups=new Map(),triFaces=[];
  // Ordinary glTF has one face per triangle. Skip the intermediate grouping map.
  const direct=new Map();
  for(let i=0;i<indices.length;i+=3){
    if(!authored){
      const id=i/3;
      direct.set(id,[corners[indices[i]],corners[indices[i+1]],corners[indices[i+2]]]);
      triFaces.push(id);
      continue;
    }
    const id=authored?.[i/3]??i/3;
    if(!groups.has(id))groups.set(id,[]);
    const tri=indices.slice(i,i+3).map(j=>corners[j]);
    groups.get(id).push(tri);triFaces.push(id);
  }
  // Replace groups in place to keep peak memory proportional to the
  // current output and the remaining triangles.
  const faces=authored?groups:direct;
  for(const [id,tris] of groups){
    if(tris.length===1){faces.set(id,tris[0]);continue;}
    if(tris.length===2){
      const quad=authoredQuad(tris[0],tris[1]);
      if(quad){faces.set(id,quad);continue;}
    }
    const face=ordered(boundary(tris)),indices=new Map(face.map((c,i)=>[c.id,i]));
    const source=tris.map(tri=>tri.map(c=>indices.get(c.id)));
    if(source.some(tri=>tri.includes(undefined))){
      // The native cylinder caps have an interior fan vertex and planar UVs.
      if(!planarTemplate&&!planarFan(face,tris,indices,part))throw Error('多边形有内部顶点，当前工具无法无损重建');
    }else face.sourceTriangles=source;
    faces.set(id,face);
  }
  const markedEdges=edges=>edges?.map(pair=>{
    if(!Array.isArray(pair)||pair.length!==2||pair.some(i=>!Number.isSafeInteger(i)||!corners[i]))throw Error('网格标记边索引无效');
    return pair.map(i=>corners[i].id).sort((a,b)=>a-b);
  });
  const sharpEdges=markedEdges(part.extras?.arachneSharpEdges),seams=markedEdges(part.extras?.arachneSeams);
  return {faces,triFaces,sharpEdges,seams,channelNames:extra?Object.keys(corners[0].extra):undefined,renderIds:corners.map(c=>c.id),nextVertex:corners.length,nextFace:indices.length,material:part.material};
}
export function encodeMesh(mesh,out){
  let p,n,uv,indices;
  const ids=[],groups=[],first=new Map();
  const fast=mesh.faces.size>0&&mesh.faces.size*3<=capacity.faces*4&&
    mesh.faces.values().every(face=>face.length===3&&!face.sourceTriangles);
  if(fast){
    [p,n,uv]=packEditTriangles(mesh.faces);
    indices=new Uint32Array(mesh.faces.size*3);
    for(const face of mesh.faces.values()){
      groups.push(groups.length);
      for(const c of face){
        if(!first.has(c.id))first.set(c.id,ids.length);
        indices[ids.length]=ids.length;
        ids.push(first.get(c.id));
      }
    }
  }else{
    // Write the final accessor arrays directly. A quad keeps four corner
    // rows even when its source triangles refer to those rows repeatedly.
    let count=0,triCount=0;
    for(const face of mesh.faces.values()){
      count+=face.length;
      triCount+=face.sourceTriangles?.length??Math.max(0,face.length-2);
    }
    if(!count||count>capacity.faces*4)throw Error('几何结果为空或超出本机渲染顶点预算');
    indices=new Uint32Array(3*triCount);
    let k=0;
    p=new Float32Array(count*3);n=new Float32Array(count*3);uv=new Float32Array(count*2);
    for(const face of mesh.faces.values()){
      const normal=polygonNormal(face),base=ids.length;
      for(const c of face){
        const i=ids.length;
        if(!first.has(c.id))first.set(c.id,i);
        ids.push(first.get(c.id));
        c.p.toArray(p,3*i);(c.n??normal).toArray(n,3*i);c.uv.toArray(uv,2*i);
      }
      const group=groups.length;
      for(const [a,b,c] of face.sourceTriangles??triangles(face)){
        indices[k++]=base+a;indices[k++]=base+b;indices[k++]=base+c;groups.push(group);
      }
    }
  }
  const extras={arachneFaceGroups:groups};
  if(mesh.sharpEdges||mesh.seams){
    const marks=mesh.sharpEdges?.length||mesh.seams?.length?survivingMarks(mesh):mesh;
    const rows=edges=>edges.map(([a,b])=>[first.get(a),first.get(b)]);
    if(mesh.sharpEdges)extras.arachneSharpEdges=rows(marks.sharpEdges);
    if(mesh.seams)extras.arachneSeams=rows(marks.seams);
  }
  const extra=writeCornerData(mesh,out),targets=[];
  for(const [name,id] of Object.entries(extra)){
    if(!name.startsWith('$morph_'))continue;
    const [,index,key]=name.split('_');
    (targets[index]??={})[key]=id;
    delete extra[name];
  }
  return {...targets.length&&{targets},attributes:{POSITION:out.attribute(p,'VEC3',5126,{arachneVertexGroups:ids}),NORMAL:out.attribute(n,'VEC3',5126),
    TEXCOORD_0:out.attribute(uv,'VEC2',5126),...extra},indices:out.attribute(indices,'SCALAR',5125),material:mesh.material,extras};
}
