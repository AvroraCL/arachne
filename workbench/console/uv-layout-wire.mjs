import {fieldsFor} from './public/mesh-wire.mjs';

// The editor needs 3D links and original names. A drawing guide only needs
// the UV faces, source owner and the common topology fingerprint for recall.
// Never quantize an imported UV or silently wrap a user-defined group ID.
function column(values){
  const result=new Uint32Array(values.length);
  for(let i=0;i<values.length;i++){
    result[i]=values[i];
    if(result[i]!==values[i])return;
  }
  return result;
}

export function packedUVLayout(result,encoding){
  const guide=encoding==='uvGuide32';
  if(!guide&&encoding!=='uvLayout32')return result;
  const {layout,...metadata}=result,parts=[];
  for(const part of layout){
    const {node,primitive,vertices}=part;
    const uvs=new Float32Array(vertices.length*2);
    for(let i=0;i<vertices.length;i++){
      const [u,v]=vertices[i];
      uvs[2*i]=u;uvs[2*i+1]=v;
      if(!Number.isFinite(u)||!Number.isFinite(v)||uvs[2*i]!==u||uvs[2*i+1]!==v)return result;
    }
    const entry={encoding,node,primitive,uvs};
    if(!guide)entry.name=part.name;
    if(part.faces!==undefined&&part.faces?.length!==part.islands.length)return result;
    for(const field of fieldsFor({encoding,faces:part.faces})){
      if(field==='uvs')continue;
      if(!Array.isArray(part[field]))return result;
      const data=column(part[field]);
      if(!data)return result;
      entry[field]=data;
    }
    parts.push(entry);
  }
  return {...metadata,parts};
}
