const decoder=new TextDecoder();

// Numeric rows follow the 16-byte INST0001 header. Copy each row before
// the bridge releases the underlying WASM allocation.
export function readGeometryInstances(bytes,columns){
  const invalid=()=>{throw Error('几何节点输出长度或格式无效');};
  if(bytes.length<16||decoder.decode(bytes.subarray(0,8))!=='INST0001')invalid();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const count=view.getUint32(8,true),width=view.getUint16(12,true),samples=view.getUint16(14,true);
  if(width!==columns||![5,6].includes(width)||samples>8||width===5&&samples||
    bytes.length!==16+(count*width+samples*10)*8)invalid();
  let offset=16;
  const read=()=>{
    const value=view.getFloat64(offset,true);offset+=8;
    return Number.isFinite(value)?value:null; // JSON renders non-finite samples as null.
  };
  const rows=new Array(count);
  if(width===5){
    for(let i=0;i<count;i++)rows[i]=[read(),read(),read(),read(),read()];
    return rows;
  }
  for(let i=0;i<count;i++)rows[i]=[read(),read(),read(),read(),read(),read()];
  return {rows,samples:Array.from({length:samples},()=>[Array.from({length:9},read),read()])};
}

export function geometrySurfaceBytes(triangles,columns){
  if(!Array.isArray(triangles)||!triangles.length)return;
  const width=columns===5?3:5;
  const payload=new Uint8Array(triangles.length*24*width),view=new DataView(payload.buffer);
  let offset=0;
  for(const triangle of triangles){
    if(!Array.isArray(triangle)||triangle.length!==3)throw Error('散布三角面长度无效');
    for(const point of triangle){
      if(!Array.isArray(point)||point.length!==width)throw Error('散布三角面长度无效');
      for(let i=0;i<width;i++){
        const value=point[i];
        if(!Number.isFinite(value))throw Error('散布三角面数据无效');
        view.setFloat64(offset,value===0?0:value,true);offset+=8;
      }
    }
  }
  return payload;
}
