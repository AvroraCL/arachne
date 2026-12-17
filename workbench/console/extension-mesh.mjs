import fs from 'node:fs/promises';
import path from 'node:path';
import {scratchRoot} from './workbench-scratch.mjs';
import {writeModelGlb} from './paint.mjs';
import {getHeapStatistics} from 'node:v8';
import {capacity} from './public/uv-selection-geometry.mjs';
import {accessorRange,worldMatrix} from './mesh-glb.mjs';

// Leave room for JS arrays, the JSON response, and concurrent workbench
// operations. Apply the same Rust-derived machine limits as the mesh editor.
export function pageBudget(){
  const {heap_size_limit,used_heap_size}=getHeapStatistics();
  const available=Math.min(heap_size_limit-used_heap_size,process.availableMemory?.()||Infinity);
  const bytes=Math.min(available/8,capacity.memoryMiB*1024**2/64,128*1024**2);
  return Math.max(1,Math.min(capacity.triangles,Math.floor(bytes/1024)));
}

async function readAt(handle,offset,length,signal){
  const buffer=Buffer.allocUnsafe(length);
  for(let n=0;n<length;){
    signal.throwIfAborted();
    const {bytesRead}=await handle.read(buffer,n,length-n,offset+n);
    if(!bytesRead)throw Error('GLB 数据不完整');
    n+=bytesRead;
  }
  return buffer;
}

// Read only JSON metadata and the requested byte windows. Triangle indices
// and welded vertex group IDs stay global across pages.
export async function meshWindow(file,{node,primitive,offset=0,limit},signal){
  const handle=await fs.open(file,'r');
  try{
    const size=(await handle.stat()).size;
    const header=await readAt(handle,0,20,signal),n=header.readUInt32LE(12);
    if(header.readUInt32LE(0)!==0x46546c67||header.readUInt32LE(4)!==2||
        header.readUInt32LE(8)!==size||header.readUInt32LE(16)!==0x4e4f534a||
        n+28>size||n>capacity.modelBytes)throw Error('无效或过大的 GLB 元数据');
    const meta=await readAt(handle,20,n+8,signal),base=n+28;
    const g=JSON.parse(meta.toString('utf8',0,n)),bytes=g.buffers[0].byteLength;
    if(meta.readUInt32LE(n+4)!==0x004e4942||!Number.isSafeInteger(bytes)||bytes>meta.readUInt32LE(n)||bytes>size-base)
      throw Error('无效的 GLB 二进制块');
    const object=g.nodes[node],part=g.meshes[object?.mesh]?.primitives[primitive];
    if(!part||object.skin!=null||part.targets||part.extensions||(part.mode??4)!==4)
      throw Error('请选择静态三角网格');
    const a=part.attributes,position=g.accessors[a.POSITION];
    const vertexCount=position.count,triangleCount=(part.indices==null?vertexCount:g.accessors[part.indices].count)/3;
    if(!Number.isSafeInteger(triangleCount)||g.accessors[a.TEXCOORD_0]?.count!==vertexCount||
       a.NORMAL!=null&&g.accessors[a.NORMAL]?.count!==vertexCount)throw Error('三角面、UV 或法线数量无效');
    const total=Math.max(vertexCount,triangleCount),budget=pageBudget();
    const paged=limit!==undefined;
    if(!Number.isSafeInteger(offset)||offset<0||offset>=total||
       paged&&(!Number.isSafeInteger(limit)||limit<1)||!paged&&offset)throw Error('网格分页参数无效');
    if(!paged&&(vertexCount>budget||triangleCount>budget*2))
      throw Error('本机单次读取预算为 '+budget+' 个顶点，请使用 mesh.page 分块读取');
    const count=paged?Math.min(limit,budget):total;
    async function read(id,type,factor=1){
      const range=accessorRange(g,id,type,bytes,offset*factor,count*factor);
      if(range.length>budget*1024)throw Error('网格数据跨度过大，请减小分页行数');
      return range.decode(await readAt(handle,base+range.offset,range.length,signal),0,type==='SCALAR');
    }
    const positions=await read(a.POSITION,'VEC3'),uv=await read(a.TEXCOORD_0,'VEC2');
    const normals=a.NORMAL==null?null:await read(a.NORMAL,'VEC3');
    const indices=part.indices==null?null:await read(part.indices,'SCALAR',3);
    const triangles=[];
    for(let i=offset;i<Math.min(triangleCount,offset+count);i++){
      const k=(i-offset)*3;
      triangles.push(indices?indices.slice(k,k+3):[3*i,3*i+1,3*i+2]);
    }
    return {node,primitive,positions,uv,normals,triangles,world:worldMatrix(g,node).toArray(),
      groups:position.extras?.arachneVertexGroups?.slice(offset,offset+count)??null,
      ...(paged?{vertexCount,triangleCount,offset,budget,next:offset+count<total?offset+count:null}:{})};
  }finally{await handle.close();}
}

export async function readPluginMesh(doc,args,signal){
  const {node,primitive}=args;
  if(![node,primitive].every(n=>Number.isSafeInteger(n)&&n>=0)||doc.source.format!=='glb'||doc.source.preservedSurface)
    throw Error('请选择原生 GLB 物体和网格编号');
  const dir=await fs.mkdtemp(path.join(scratchRoot(),'arachne-mesh-'));
  try{
    const file=await writeModelGlb(doc,{revision:doc.revision},dir,signal);
    return await meshWindow(file,args,signal);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
