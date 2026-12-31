// AMP1: little-endian uint32 metadata length, UTF-8 JSON padded to 4 bytes,
// followed by tightly packed arrays. Each view shares the response buffer.
export const meshMime='application/x-arachne-mesh';
export const meshFields=['positions','normals','uvs','indices','affected'];
const mmdColumns=['positions','normals','uvs','indices','factors'];
const uvColumns=['uvs','corners','islands'];
const uvEditable=[...uvColumns,'indices','aliases'];
const isUV=encoding=>encoding==='uvGuide32'||encoding==='uvLayout32';
export function fieldsFor(part){
  if(part.encoding==='mmd32')return mmdColumns;
  if(isUV(part.encoding)){
    const fields=part.encoding==='uvGuide32'?uvColumns:uvEditable;
    return part.faces==null?fields:[...fields,'faces'];
  }
  return part.matrices==null?meshFields:[...meshFields,'matrices'];
}

function uvPart(part,bad){
  const {encoding,node,primitive,uvs,corners,islands,faces,indices,aliases}=part;
  if(uvs.length%2||corners.length!==3*islands.length||faces&&faces.length!==islands.length)bad();
  const vertices=new Array(uvs.length/2);
  for(let i=0;i<vertices.length;i++){
    const u=uvs[2*i],v=uvs[2*i+1];
    if(!Number.isFinite(u)||!Number.isFinite(v))bad();
    vertices[i]=[u,v];
  }
  for(const id of corners)if(id>=vertices.length)bad();
  if(encoding==='uvGuide32')return {node,primitive,vertices,corners,islands,faces};
  if(indices.length!==corners.length)bad();
  for(const id of indices)if(id>=aliases.length)bad();
  // Editable arrays also go through the existing JSON selection-link API.
  return {node,primitive,name:part.name,vertices,corners:Array.from(corners),islands:Array.from(islands),
    indices:Array.from(indices),aliases:Array.from(aliases),faces:faces&&Array.from(faces)};
}
export function decodeMesh(buffer){
  const bad=()=>{throw Error('网格预览数据不完整');};
  if(buffer.byteLength<8)bad();
  const view=new DataView(buffer),length=view.getUint32(4,true);
  if(view.getUint32(0,true)!==0x31504d41||length>buffer.byteLength-8)bad();
  const result=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,length)));
  if(!Array.isArray(result?.parts))bad();
  const encoding=result.parts[0]?.encoding;
  const uv=isUV(encoding),mmd=encoding==='mmd32';
  let offset=8+Math.ceil(length/4)*4;
  for(const part of result.parts){
    if(!part||(uv?part.encoding!==encoding:isUV(part.encoding)))bad();
    if((part.encoding==='mmd32')!==mmd)bad();
    for(const field of fieldsFor(part)){
      const count=part[field];
      if(!Number.isSafeInteger(count)||count<0||count>(buffer.byteLength-offset)/4)bad();
      const integer=uv?field!=='uvs':field==='indices'||field==='affected';
      const Type=integer?Uint32Array:Float32Array;
      part[field]=new Type(buffer,offset,count);
      offset+=count*4;
    }
    if(uv)continue;
    if(mmd){
      if(!part.indices.length||!part.positions.length||part.matrices!=null||part.factors.length!==part.uvs.length)bad();
      const vertices=part.positions.length/3;
      for(let i=0;i<part.indices.length;i++)if(part.indices[i]>=vertices)bad();
      for(const data of [part.positions,part.normals,part.uvs,part.factors])
        for(let i=0;i<data.length;i++)if(!Number.isFinite(data[i]))bad();
    }
    if(part.matrices&&(!part.matrices.length||part.matrices.length%16))bad();
    if(part.positions.length!==part.normals.length||part.positions.length*2!==part.uvs.length*3||part.indices.length%3)bad();
  }
  if(offset!==buffer.byteLength)bad();
  if(uv){
    const {parts,...metadata}=result;
    return {...metadata,layout:parts.map(p=>uvPart(p,bad))};
  }
  return result;
}
