import {hasMaterialMask} from './public/paint-layer-tree.mjs';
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

export async function textureSetInventory(doc){
  const scene=await renderSceneObjects(doc),primary=doc.source.material;
  const names=new Set([primary,...scene.objectSlots.flatMap(object=>object.slots)]);
  const sets=Array.from(names,name=>{
    const stack=name===primary?doc.paint:doc.paint.textureSets?.[name];
    const slot=scene.textureSlots[name];
    return {name,primary:name===primary,paintable:name===primary||Boolean(slot),
      layers:(stack?.layers??[]).map(layer=>{
        const {id,name,kind,parentId,locked,visible,channels,values,maps,documentMaps}=layer;
        return {id,name,kind,parentId,locked,visible,channels,values,maps,documentMaps,
          mask:hasMaterialMask(layer)?{enabled:layer.maskEnabled!==false,base:layer.maskBase,image:layer.mask,
            effects:layer.maskEffects?.length??0,strokeRecords:layer.maskStrokes?.length??0}:null};
      })};
  });
  return {projectId:doc.id,revision:doc.revision,objects:scene.objectSlots,textureSets:sets};
}
