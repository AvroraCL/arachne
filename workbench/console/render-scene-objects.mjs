import {stat} from 'node:fs/promises';
import path from 'node:path';
import {inspectRenderSceneFile} from './model-binding.mjs';
import {viewportBindingSource} from './viewport.mjs';

const cache=new Map();

export async function renderSceneObjects(doc){
  const {file,sourceSha256}=await viewportBindingSource(doc);
  const files=[file,path.join(path.dirname(file),'metadata.json')];
  let versions;
  try{versions=await Promise.all(files.map(name=>stat(name,{bigint:true})));}
  catch(error){
    if(error.code==='ENOENT')throw Error('请先打开三维视口，准备登记模型');
    throw error;
  }
  const key=JSON.stringify([file,sourceSha256,...versions.map(({ino,size,mtimeNs,ctimeNs})=>
    [ino,size,mtimeNs,ctimeNs].join(':'))]);
  if(cache.has(key))return cache.get(key);
  const pending=inspectRenderSceneFile(file,sourceSha256).then(result=>{
    Object.setPrototypeOf(result.textureSlots,null);
    return result;
  }).catch(error=>{
    if(cache.get(key)===pending)cache.delete(key);
    throw error;
  });
  cache.set(key,pending);
  if(cache.size>8)cache.delete(cache.keys().next().value);
  return pending;
}
