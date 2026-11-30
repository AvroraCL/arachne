import fs from 'node:fs';
import {registeredViewportModel} from './viewport.mjs';
import {inspectRenderScene,registeredGlbJsonSize} from './public/uv-selection-geometry.mjs';

const cache=new Map();

export function renderSceneObjects(doc){
  const {file,sha256,metadata}=registeredViewportModel(doc);
  const key=metadata.source_sha256+':'+sha256;
  if(cache.has(key))return cache.get(key);

  // Read only the GLB header and JSON chunk. Mesh buffers and images stay on disk.
  const fd=fs.openSync(file,'r');
  let info;
  try{
    const header=Buffer.alloc(20);
    if(fs.readSync(fd,header)!==header.length)throw Error('登记模型的 GLB 格式无效');
    const length=registeredGlbJsonSize(header);
    if(length>fs.fstatSync(fd).size-header.length)throw Error('登记模型的 GLB 数据不完整');
    const json=Buffer.alloc(length);
    if(fs.readSync(fd,json)!==length)throw Error('登记模型的 GLB 数据不完整');
    info=inspectRenderScene(json,metadata.render_visibility);
  }finally{fs.closeSync(fd);}
  const {materials,transmissionMaterials,visibility}=info;
  const textureSlots=Object.setPrototypeOf(info.textureSlots,null);
  const result={textureSlots,sourceSha256:metadata.source_sha256,visibility,materials,transmissionMaterials};
  cache.set(key,result);
  while(cache.size>8)cache.delete(cache.keys().next().value);
  return result;
}
