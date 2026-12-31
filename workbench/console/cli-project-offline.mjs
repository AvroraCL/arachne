// Called while the native CLI owns the same process lock as the workbench.
import fs from 'node:fs/promises';
import path from 'node:path';
import {DATA,read} from './store.mjs';
import {restorePaint,runPaintCommands,previewDrawing,importPreparedPaint,savePaintText,textureSetDocument,tileBasePreview,livePaintInput} from './paint.mjs';
import {importModelProject} from './model-registration.mjs';
import {planFileUpload} from './public/uv-selection-geometry.mjs';
import {preparePaintGeometry} from './project-model.mjs';
import {livePaint,stopLivePaint,tryCoveragePreview} from './paint-live.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';

async function openModel({format,params,paths,names=[]}){
  const contentType=format==='glb'?'model/gltf-binary':'multipart/form-data; boundary=offline';
  const {name,material,upAxis,preserveTextures,maxBytes,sizeError}=planFileUpload({
    operation:'options',format,contentType,name:params.name,material:params.material,
    textures:params.textures,upAxis:params.up
  });
  const [model,...files]=await Promise.all(paths.map(async (file,i)=>({
    name:names[i-1]??path.basename(file),bytes:(await fs.stat(file)).size
  })));
  if(format==='glb'){
    if(model.bytes>maxBytes)throw Error(sizeError);
  }else planFileUpload({operation:'files',format,models:[model],attachments:files});
  const scratch=await fs.mkdtemp(path.join(DATA,'.open-model-'));
  try{
    const attachments=files.map(({name},i)=>({name,path:paths[i+1]}));
    return await importModelProject(paths[0],scratch,format,{
      name,material,upAxis,preserveTextures,attachments,receipt:true,repeatUv:params.repeatUV==='1'
    });
  }finally{await fs.rm(scratch,{recursive:true,force:true});}
}

async function execute(){
  let text='';
  for await(const chunk of process.stdin.setEncoding('utf8'))text+=chunk;
  const request=JSON.parse(text);
  if(request.modelImport){
    console.log(JSON.stringify(await openModel(request.modelImport)));
  }else if(request.archive){
    const dir=await fs.mkdtemp(path.join(DATA,'.open-project-'));
    try{
      const {id,name,revision}=await restorePaint(request.archive,dir,{receiptOnly:true});
      console.log(JSON.stringify({id,name,revision}));
    }finally{await fs.rm(dir,{recursive:true,force:true})}
  }else if(request.preparedAsset){
    const {staging,asset,...options}=request.preparedAsset;
    const result=await importPreparedPaint(read(request.id),options,staging,asset);
    console.log(JSON.stringify({revision:result.document.revision,asset:result.asset}));
  }else if(request.text){
    const {document,layerId}=await savePaintText(read(request.id),request.text);
    console.log(JSON.stringify({revision:document.revision,layerId}));
  }else if(request.meshEdit){
    const {editProjectMesh}=await import('./mesh-edit.mjs');
    console.log(JSON.stringify(await editProjectMesh(read(request.id),request.meshEdit)));
  }else if(request.drawPreview){
    try{process.stdout.write(await previewDrawing(read(request.id),request.drawPreview));}
    finally{stopLivePaint();}
  }else if(request.commands){
    console.log(JSON.stringify(await runPaintCommands(read(request.id),request.commands,{receipt:true})));
  }else if(request.preview){
    const body=request.preview;
    const sourceDoc=read(request.id);
    await using base=body.tileBase===true?await tileBasePreview(sourceDoc,body):null;
    const doc=base?.view??textureSetDocument(sourceDoc,body.textureSet);
    const input=livePaintInput(doc,body);
    if(base)Object.assign(input.assets,base.assets);
    try{
      if(base){
        // A fresh GLB source stack normally needs only a coverage atlas.
        const direct=await tryCoveragePreview(doc,input);
        if(direct!==null)return void process.stdout.write(direct);
      }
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
