// AMP1: little-endian uint32 metadata length, UTF-8 JSON padded to 4 bytes,
// followed by tightly packed arrays. Each view shares the response buffer.
export const meshMime='application/x-arachne-mesh';
export const meshFields=['positions','normals','uvs','indices','affected'];
export const fieldsFor=part=>part.matrices==null?meshFields:[...meshFields,'matrices'];
export function decodeMesh(buffer){
  const bad=()=>{throw Error('网格预览数据不完整');};
  if(buffer.byteLength<8)bad();
  const view=new DataView(buffer),length=view.getUint32(4,true);
  if(view.getUint32(0,true)!==0x31504d41||length>buffer.byteLength-8)bad();
  const result=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,length)));
  let offset=8+Math.ceil(length/4)*4;
  for(const part of result.parts){
    for(const field of fieldsFor(part)){
      const count=part[field];
      if(!Number.isSafeInteger(count)||count<0||count>(buffer.byteLength-offset)/4)bad();
      const Type=field==='indices'||field==='affected'?Uint32Array:Float32Array;
      part[field]=new Type(buffer,offset,count);
      offset+=count*4;
    }
    if(part.matrices&&(!part.matrices.length||part.matrices.length%16))bad();
    if(part.positions.length!==part.normals.length||part.positions.length*2!==part.uvs.length*3||part.indices.length%3)bad();
  }
  if(offset!==buffer.byteLength)bad();
  return result;
}
