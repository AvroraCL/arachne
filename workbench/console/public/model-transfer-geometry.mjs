// Inspect the uploaded GLB, never the current viewport. The report's face
// indices refer to the new primitive; the original can have different edges.
import {Box3,BufferAttribute,BufferGeometry,Sphere,Vector3} from 'three';

const types=new Map([[5120,Int8Array],[5121,Uint8Array],[5122,Int16Array],[5123,Uint16Array],[5125,Uint32Array],[5126,Float32Array]]);
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function check(ok){
  if(!ok)throw Error('无法读取新模型的图元，请检查 GLB 文件');
}

export async function transferSource(file){
  // The native matcher has already checked the file. Validate slice ranges
  // independently, and never resolve URIs, textures or scripts from the file.
  check(file.size>=28);
  const header=new DataView(await file.slice(0,20).arrayBuffer()),end=20+header.getUint32(12,true),start=end+8;
  check(header.getUint32(0,true)===0x46546c67&&header.getUint32(4,true)===2&&header.getUint32(8,true)===file.size&&
    header.getUint32(16,true)===0x4e4f534a&&end%4===0&&start<=file.size);
  if(end>64*1024*1024)throw Error('模型描述过大，仅显示检查记录');
  const bin=new DataView(await file.slice(end,start).arrayBuffer());
  check(bin.getUint32(4,true)===0x004e4942&&bin.getUint32(0,true)+start===file.size);
  const doc=JSON.parse(await file.slice(20,end).text());
  check(doc.buffers?.length===1&&doc.buffers[0].uri==null);
  function layout(id,dim){
    const a=doc.accessors?.[id],v=doc.bufferViews?.[a?.bufferView],Type=types.get(a?.componentType);
    check(valid(id)&&v?.buffer===0&&Type&&!a.sparse&&a.type===(dim===3?'VEC3':'SCALAR'));
    if(dim===1)check(!a.normalized&&[5121,5123,5125].includes(a.componentType));
    const size=Type.BYTES_PER_ELEMENT,offset=v.byteOffset??0,inner=a.byteOffset??0;
    const stride=v.byteStride??dim*size,length=(a.count-1)*stride+dim*size;
    check([offset,inner,stride,length,v.byteLength,a.count].every(valid)&&a.count>0&&stride>=dim*size&&stride%size===0&&
      length+inner<=v.byteLength&&start+offset+v.byteLength<=file.size);
    return {Type,dim,offset:start+offset+inner,length,step:stride/size,count:a.count,normalized:!!a.normalized};
  }
  async function load({Type,dim,offset,length,step,count,normalized},signal){
    signal?.throwIfAborted();
    const values=new Type(await file.slice(offset,offset+length).arrayBuffer());
    signal?.throwIfAborted();
    if(step===dim)return new BufferAttribute(values,dim,normalized);
    const packed=new Type(count*dim);
    for(let i=0;i<count;i++)for(let j=0;j<dim;j++)packed[i*dim+j]=values[i*step+j];
    return new BufferAttribute(packed,dim,normalized);
  }
  return async(node,primitive,signal)=>{
    const p=doc.meshes?.[doc.nodes?.[node]?.mesh]?.primitives?.[primitive];
    check(valid(node)&&valid(primitive)&&p&&(p.mode??4)===4);
    const pos=layout(p.attributes?.POSITION,3),idx=p.indices==null?null:layout(p.indices,1);
    const count=(idx??pos).count;
    check(count%3===0);
    // Bound only the optional inspection view. Huge parts can still be
    // transferred by the native matcher and have a textual diagnosis.
    if(pos.length+(idx?.length??0)>128*1024*1024)throw Error('图元过大，仅显示检查记录');
    const position=await load(pos,signal),index=idx?await load(idx,signal):null;
    check(position.array.every(Number.isFinite));
    const geometry=new BufferGeometry().setAttribute('position',position).setIndex(index);
    if(index){
      // glTF can share one position accessor across material slots.
      // Fit only the referenced vertices without expanding triangle soup.
      const bounds=new Box3(),point=new Vector3();
      for(const i of index.array){
        check(i<position.count);
        bounds.expandByPoint(point.fromBufferAttribute(position,i));
      }
      geometry.boundingSphere=bounds.getBoundingSphere(new Sphere());
    }else geometry.computeBoundingSphere();
    check(geometry.boundingSphere.radius>0&&Number.isFinite(geometry.boundingSphere.radius));
    return geometry;
  };
}
