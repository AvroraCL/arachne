// Called while the native CLI owns the same process lock as the workbench.
import fs from 'node:fs/promises';
import path from 'node:path';
import {DATA,read,saveProjectCheckpoint,projectHistory,travel} from './store.mjs';
import {restorePaint,editPaint,importPaint,savePaintText,prepareTextureSetMaps,textureSetDocument,livePaintInput} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {preparePaintGeometry} from './project-model.mjs';
import {livePaint,stopLivePaint} from './paint-live.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';
let text='';
for await(const chunk of process.stdin)text+=chunk;
const request=JSON.parse(text);
if(request.archive){
  const dir=await fs.mkdtemp(path.join(DATA,'.open-project-'));
  try{
    const {id,name,revision}=await restorePaint(request.archive,dir);
    console.log(JSON.stringify({id,name,revision}));
  }finally{await fs.rm(dir,{recursive:true,force:true})}
}else if(request.checkpoint!==undefined){
  console.log(JSON.stringify(saveProjectCheckpoint(request.id,request.checkpoint)));
}else if(request.history){
  console.log(JSON.stringify(projectHistory(request.id)));
}else if(request.travel){
  const {direction,revision,steps}=request.travel;
  console.log(JSON.stringify(travel(request.id,revision,direction,steps)));
}else if(request.importAsset){
  console.log(JSON.stringify(await importPaint(read(request.id),request.importAsset)));
}else if(request.saveText){
  console.log(JSON.stringify(await savePaintText(read(request.id),request.saveText)));
}else if(request.meshEdit){
  const {editProjectMesh}=await import('./mesh-edit.mjs');
  console.log(JSON.stringify(await editProjectMesh(read(request.id),request.meshEdit)));
}else if(request.commands){
  const doc=read(request.id),body=request.commands;
  const scene=await renderSceneObjects(doc);
  const seeds=await prepareTextureSetMaps(doc,body,scene);
  try{console.log(JSON.stringify(editPaint(doc,body,scene,seeds)));}
  finally{if(seeds)await fs.rm(seeds.folder,{recursive:true,force:true});}
}else if(request.preview){
  const body=request.preview;
  const doc=textureSetDocument(read(request.id),body.textureSet);
  const input=livePaintInput(doc,body);
  try{
    const {source,surfaceSources}=await preparePaintGeometry(doc);
    process.stdout.write(await livePaint({...input,source,surfaceSources}));
  }finally{stopLivePaint();}
}else{
  console.log(JSON.stringify(await editRegisteredParts(read(request.id),request.edit)));
}
