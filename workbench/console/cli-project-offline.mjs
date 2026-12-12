// Called while the native CLI owns the same process lock as the workbench.
import fs from 'node:fs/promises';
import path from 'node:path';
import {DATA,read} from './store.mjs';
import {restorePaint,runPaintCommands,importPreparedPaint,savePaintText,textureSetDocument,livePaintInput} from './paint.mjs';
import {preparePaintGeometry} from './project-model.mjs';
import {livePaint,stopLivePaint} from './paint-live.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';

async function execute(){
  let text='';
  for await(const chunk of process.stdin.setEncoding('utf8'))text+=chunk;
  const request=JSON.parse(text);
  if(request.archive){
    const dir=await fs.mkdtemp(path.join(DATA,'.open-project-'));
    try{
      const {id,name,revision}=await restorePaint(request.archive,dir);
      console.log(JSON.stringify({id,name,revision}));
    }finally{await fs.rm(dir,{recursive:true,force:true})}
  }else if(request.preparedAsset){
    const {staging,asset,...options}=request.preparedAsset;
    const result=importPreparedPaint(read(request.id),options,staging,asset);
    console.log(JSON.stringify({revision:result.document.revision,asset:result.asset}));
  }else if(request.text){
    const {document,layerId}=await savePaintText(read(request.id),request.text);
    console.log(JSON.stringify({revision:document.revision,layerId}));
  }else if(request.meshEdit){
    const {editProjectMesh}=await import('./mesh-edit.mjs');
    console.log(JSON.stringify(await editProjectMesh(read(request.id),request.meshEdit)));
  }else if(request.commands){
    console.log(JSON.stringify(await runPaintCommands(read(request.id),request.commands,{receipt:true})));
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
}

try{
  await execute();
}catch(error){
  // Keep CLI diagnostics machine-readable even when a worker reports warnings.
  const message=error?.message||'无法执行工程操作';
  const currentRevision=error?.status===409?error.currentRevision:undefined;
  console.error(JSON.stringify({error:message,currentRevision}));
  process.exitCode=1;
}
