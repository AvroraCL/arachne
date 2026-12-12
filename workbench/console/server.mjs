import {editRegisteredParts} from './cli-part-edit.mjs';
import {installedProfileCatalog} from './installed-color-profiles.mjs';
import {createGeometryQueue} from './geometry-queue.mjs';
import {importModelProject,updateProjectGlb} from './model-registration.mjs';
import {editProjectMesh,stopMeshWorker} from './mesh-edit.mjs';
import {createPersonalLibrary} from './personal-library-store.mjs';
import {APP_VERSION,PACKAGE_VERSION} from './public/app-version.mjs';
import {modelUploadLimit,planFileUpload} from './public/uv-selection-geometry.mjs';
import {stageMultipartUpload,stageRawUpload} from './file-upload.mjs';
import {saveProjectModel,preparePaintGeometry,prepareModelGeometry,modelGeometryStatus,modelGeometryLog,stopModelGeometry} from './project-model.mjs';
import {runPaintCommands,textureSetDocument,placeSourceMark,PAINT,createPaint,savePaintCopy,importPaint,importBinaryPaint,openDocumentPhoto,importDocumentPhoto,importPaintMaps,meshMapOperation,livePaintInput,savePaintText,previewImageText,importPaintFont,paintFontFile,restorePaint,imageDocumentInput,imageMoveTilesInput,imageEdgeViewInput,imageClipboardInput,imageExportInput,imageLayoutProbeInput,bakeImageLayers,captureImageCloneSource,sampleImageSelection,checkPaintPreview,validateProjectPaint,writeModelGlb} from './paint.mjs';
import {livePaint,liveUvGuide,stopLivePaint,tryCoveragePreview} from './paint-live.mjs';
import {assetPreview} from './asset-preview.mjs';
import {resolvePaintRenderSettings} from './render-options.mjs';
import {renderSceneObjects,textureSetInventory} from './render-scene-objects.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pipeline} from 'node:stream/promises';
import crypto from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
const deferredPaintReplies=new Set(['image-export','image-clipboard']);
import {ROOT,DATA,list,read,readPreviewProject,readProjectBytes,readProjectSnapshot,currentProjectHead,currentProjectRevision,commit,travel,upgradeProjectImageColors,readProjectCheckpoint,saveProjectCheckpoint,projectHistory,projectDir,projectFileVersion,flushProject,flushAllProjects} from './store.mjs';
import {setBaseUrl,getJob,listJobs,snapshotWithJobs,hasPendingJobs,submit,submitRenderBatch,retryJob,cancel,jobDir,mime,recover,stop,paintExportTypes,readJobLog} from './jobs.mjs';
import {spawn as spawnMaterialCommand} from 'node:child_process';
import {paintToolsExecutable as materialTool,checkWorkbenchRuntime} from './paint-tools.mjs';
import {workspaceRoot} from './workspace-paths.mjs';
import {nativeDemoProjectId} from './demo-source.mjs';
import {viewportManifest,startViewport,viewportFile,viewportTopology,viewportTopologyFile,stopViewport} from './viewport.mjs';
import {callProjectStorage,projectSnapshot,stopProjectStorage} from "./project-transaction.mjs";
import {acquireServiceProfile} from './service-owner.mjs';
import {historySnapshotUsage} from './store.mjs';

const meshMapQueue=createGeometryQueue(),meshMapShutdown=new AbortController();
let cliMaterialQueue=Promise.resolve();
function runMaterialCommandAsync(args,input){
  const task=cliMaterialQueue.then(()=>{
    flushAllProjects();
    return new Promise((resolve,reject)=>{
    const child=spawnMaterialCommand(materialTool(),args,{stdio:['pipe','pipe','pipe'],windowsHide:true});
    const chunks=[],errChunks=[];
    let bytes=0;
    child.stdout.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>64*1024*1024){child.kill();reject(Error('材质命令回执超出大小限制'));return;}
      chunks.push(chunk);
    });
    child.stderr.on('data',chunk=>errChunks.push(chunk));
    child.on('error',reject);
    child.on('close',code=>{
      if(code!==0)reject(Error(Buffer.concat(errChunks).toString('utf8').trim()||`材质命令退出异常 (${code})`));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(input);
  });
  });
  cliMaterialQueue=task.catch(()=>{});
  return task;
}

const nativeRuntime=checkWorkbenchRuntime();
const colorProfiles=installedProfileCatalog();
const personalLibrary=createPersonalLibrary({root:path.join(DATA,'personal-library'),readProject:read,projectFolder:projectDir,commitProject:commit,validatePaint:validateProjectPaint});
const portArg=process.argv.indexOf('--port');const PORT=portArg<0?8766:Number(process.argv[portArg+1]);
if(!Number.isInteger(PORT)||PORT<1024||PORT>65535)throw Error('端口无效');
const local=`http://127.0.0.1:${PORT}`;setBaseUrl(local);
const releaseProfile=await acquireServiceProfile(DATA,local,()=>{
  console.error('数据目录锁意外退出，停止工作台');
  void shutdown(1);
});
process.once('exit',releaseProfile);
const send=(res,status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));};
function paintRevisionMatches({id,revision},version){
  // A file replacement can preserve the authored revision (for example a save).
  return (version!==null&&projectFileVersion(id)===version)||currentProjectRevision(id)===revision;
}
function sendDesktopProfile(res,action,input){
  const {status=200,...profile}=callProjectStorage(DATA,action,input);
  send(res,profile.error&&status===200?400:status,profile);
}
// Only the latest verified edit is needed to catch a workbench reconnecting mid-command.
const materialListeners=new Set(),lastMaterialEdit=new Map();
function announceMaterialEdit(receipt){
  const {project,revision,slot,layerId,layer,changes,verification}=receipt;
  const event='id: '+revision+'\ndata: '+JSON.stringify({project,revision,slot,layerId,layer,
    changes:changes.map(({field,before,after})=>({field,before,after})),
    maskUnchanged:verification.maskUnchanged,otherSlotsUnchanged:verification.otherSlotsUnchanged})+'\n\n';
  lastMaterialEdit.set(project,{revision,event});
  for(const listener of materialListeners)if(listener.project===project)listener.res.write(event);
}
function sendPaintSnapshot(req,res,id,url){
  const known=url.searchParams.get("knownRevision");
  const request={id,known,version:known===null?null:projectFileVersion(id),
    clientTag:req.headers["if-none-match"],progressDelta:url.searchParams.get("jobProgress")==="1"};
  let response=projectSnapshot(request);
  if(response.readDocument!==undefined){
    response=snapshotWithJobs(request,response.readDocument?readProjectSnapshot(id):undefined);
  }
  const headers={"Cache-Control":"no-store"};
  if(response.etag)headers.ETag=response.etag;
  const {body}=response;
  if(body)headers["Content-Type"]="application/json; charset=utf-8";
  if(Array.isArray(body))headers["Content-Length"]=body.reduce((total,part)=>total+part.length,0);
  res.writeHead(response.status,headers);
  if(Array.isArray(body)){
    for(const part of body)res.write(part);
    res.end();
  }else res.end(body);
}
async function body(req,limit=50*1024*1024){
  const decoder=new StringDecoder('utf8');
  let text='',bytes=0;
  for await(const part of req){
    bytes+=part.length;
    if(bytes>limit)throw Object.assign(Error('请求过大'),{status:413});
    text+=decoder.write(part);
  }
  text+=decoder.end();
  return text?JSON.parse(text):{};
}
const maxPaintArchive=1024*1024*1024;
const paintArchiveSizeError='涂装交付包不能超过 1 GiB';
let importingPaintArchive=false;
async function receivePaintArchive(req){
  if(Number(req.headers['content-length'])>maxPaintArchive)
    throw Object.assign(Error(paintArchiveSizeError),{status:413});
  if(importingPaintArchive)throw Object.assign(Error('已有涂装交付包正在导入'),{status:429});
  importingPaintArchive=true;
  let scratch;
  try{
    scratch=await fs.promises.mkdtemp(path.join(DATA,'.paint-import-'));
    const archive=path.join(scratch,'delivery.zip');
    await stageRawUpload(req.iterator({destroyOnReturn:false}),archive,maxPaintArchive,paintArchiveSizeError);
    return await restorePaint(archive,scratch);
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingPaintArchive=false;}
  }
}
let importingFiles=false;
const maxModel=modelUploadLimit();
const modelImportRoutes={'/api/projects/model-import':'glb','/api/projects/gltf-import':'gltf','/api/projects/obj-import':'obj'};
async function withFileImport(req,limit,message,receive,parent=DATA){
  if(Number(req.headers['content-length'])>limit)throw Object.assign(Error(message),{status:413});
  if(importingFiles)throw Object.assign(Error('已有模型或贴图正在导入'),{status:429});
  importingFiles=true;
  let scratch;
  try{
    scratch=await fs.promises.mkdtemp(path.join(parent,'.file-import-'));
    return await receive(scratch,req.iterator({destroyOnReturn:false}));
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingFiles=false;}
  }
}
function receiveGlb(req,register,{maxBytes=maxModel,sizeError='GLB 不能超过 128 MiB'}={}){
  return withFileImport(req,maxBytes,sizeError,async(scratch,parts)=>{
    const input=path.join(scratch,'incoming.glb');
    await stageRawUpload(parts,input,maxBytes,sizeError);
    return register(input,scratch);
  });
}
function receiveModelFiles(req,format,options){
  const {maxBytes,sizeError,formatError,attachmentLimit,...settings}=options;
  return withFileImport(req,maxBytes,sizeError,async(scratch,parts)=>{
    const {model:models,attachment:files}=await stageMultipartUpload(parts,scratch,
      req.headers['content-type'],format,attachmentLimit,formatError,maxBytes,sizeError);
    const plan=planFileUpload({operation:'files',format,models,attachments:files});
    const input=path.join(scratch,plan.input),attachments=plan.attachments.map(({name,file})=>({name,path:path.join(scratch,file)}));
    return importModelProject(input,scratch,format,{...settings,attachments});
  });
}
function receiveMaterialFiles(req,id,{revision,maxBytes,sizeError,formatError,fileLimit}){
  return withFileImport(req,maxBytes,sizeError,async(scratch,parts)=>{
    const doc=read(id);
    if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
    if(doc.revision!==revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
    const {image:images}=await stageMultipartUpload(parts,scratch,
      req.headers['content-type'],'material',fileLimit,formatError,maxBytes,sizeError);
    const files=planFileUpload({operation:'materialFiles',images});
    return importPaintMaps(id,revision,files,scratch);
  },projectDir(id));
}
function file(res,p){if(!fs.existsSync(p)||!fs.statSync(p).isFile()){send(res,404,{error:'文件不存在'});return;}res.writeHead(200,{'Content-Type':mime(p),'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});fs.createReadStream(p).pipe(res);}
async function verifyExportPreview(res,doc,previewId){
  if(!previewId)throw Error('缺少已确认的 4K 预览');
  if(res.destroyed)return false;
  const controller=new AbortController(),disconnect=()=>controller.abort();
  res.once('close',disconnect);
  try{
    await checkPaintPreview(doc,getJob(doc.id,previewId),{signal:controller.signal});
    return !res.destroyed;
  }finally{res.off('close',disconnect);}
}
const server=http.createServer(async(req,res)=>{
  try{
    if(![`127.0.0.1:${PORT}`,`localhost:${PORT}`].includes(req.headers.host)){send(res,403,{error:'仅限本地访问'});return;}
    if(req.headers.origin&&![local,`http://localhost:${PORT}`].includes(req.headers.origin)){send(res,403,{error:'拒绝跨来源访问'});return;}
    const url=new URL(req.url,local);
    const normalBake=url.pathname.match(/^\/api\/projects\/([\w-]{1,100})\/paint\/mesh-normal$/);
    if(req.method==='POST'&&normalBake){
      if(req.headers['content-type']!=='model/gltf-binary'){send(res,415,{error:'请选择 GLB 高模'});return;}
      const params=url.searchParams,doc=read(normalBake[1]);
      if(params.get('revision')!==String(doc.revision)){send(res,409,{error:'工程修订已变化',currentRevision:doc.revision});return;}
      const request={revision:doc.revision,createLayer:params.get('createLayer')==='true'};
      for(const key of ['resolution','front','rear'])request[key]=params.get(key)?.trim()?Number(params.get(key)):NaN;
      const client=new AbortController(),disconnect=()=>client.abort();
      res.once('close',disconnect);
      const signal=AbortSignal.any([client.signal,meshMapShutdown.signal]);
      try{
        const result=await receiveGlb(req,input=>meshMapQueue.submit(()=>meshMapOperation(read(doc.id),request,'mesh-normal',signal,input),signal));
        if(!res.destroyed)send(res,200,result);
      }finally{res.off('close',disconnect);}
      return;
    }
    const modelUpdate=url.pathname.match(/^\/api\/projects\/([\w-]{1,100})\/paint\/update-glb$/);
    if(req.method==='POST'&&modelUpdate){
      if(req.headers['content-type']!=='model/gltf-binary'){send(res,415,{error:'请选择 GLB 模型'});return;}
      const revision=url.searchParams.get('revision');
      if(!/^(0|[1-9]\d*)$/.test(revision)||!Number.isSafeInteger(Number(revision)))throw Error('工程修订无效');
      flushProject(modelUpdate[1]);
      const doc=read(modelUpdate[1]);
      send(res,200,await receiveGlb(req,(input,scratch)=>updateProjectGlb(doc,Number(revision),input,scratch)));return;
    }
    const modelFormat=modelImportRoutes[url.pathname];
    if(req.method==='POST'&&modelFormat){
      const params=url.searchParams;
      const options=planFileUpload({operation:'options',format:modelFormat,contentType:req.headers['content-type'],
        name:params.get('name'),material:params.get('material'),textures:params.get('textures'),upAxis:params.get('up')});
      const workingColorSpace=params.get('workingColorSpace')??undefined;
      const project=modelFormat==='glb'
        ?await receiveGlb(req,(input,scratch)=>{
          const {name,material,preserveTextures}=options;
          return importModelProject(input,scratch,modelFormat,{name,material,preserveTextures,workingColorSpace});
        },options)
        :await receiveModelFiles(req,modelFormat,{...options,workingColorSpace});
      send(res,201,project);return;
    }
    if(req.method==='POST'&&url.pathname==='/api/projects/paint-import'){
      if(req.headers['content-type']!=='application/zip'){send(res,415,{error:'请选择涂装交付 ZIP'});return;}
      send(res,201,await receivePaintArchive(req));return;
    }
    const pngUpload=req.method==='POST'&&req.headers['content-type']==='image/png'&&
      /^\/api\/projects\/([\w-]{1,100})\/paint\/assets$/.exec(url.pathname);
    if(pngUpload){
      const id=pngUpload[1],options=JSON.parse(url.searchParams.get('options')??'{}');
      if(!Number.isSafeInteger(options?.revision))throw Error('请提供工程修订号');
      if(!currentProjectHead(id).paint)throw Error('请选择涂装工程');
      const result=await withFileImport(req,24*1024*1024,'PNG 文件不能超过 24 MiB',
        (stage,chunks)=>importBinaryPaint(id,options,stage,chunks),projectDir(id));
      send(res,201,url.searchParams.get('receipt')==='1'
        ?{revision:result.document.revision,asset:result.asset}:result);
      return;
    }
    const materialUpload=req.method==='POST'&&/^\/api\/projects\/([\w-]{1,100})\/paint\/material-maps$/.exec(url.pathname);
    if(materialUpload){
      const options=planFileUpload({operation:'materialOptions',contentType:req.headers['content-type'],
        revision:url.searchParams.get('revision')});
      flushProject(materialUpload[1]);
      send(res,201,await receiveMaterialFiles(req,materialUpload[1],options));return;
    }
    if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!String(req.headers['content-type']).startsWith('application/json')){send(res,415,{error:'写操作需要JSON'});return;}
    const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if(parts.some(p=>p==='..'||p==='.'||p.includes('/')||p.includes('\\')||p.includes('\0')))throw Error('路径无效');
    if(parts[0]!=='api'){
      if(url.pathname==='/license'&&req.method==='GET'){
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff'});
        res.end(fs.readFileSync(path.join(workspaceRoot,'LICENSE')));return;
      }
      if(['GET','HEAD'].includes(req.method)&&parts[0]==='color-profiles'&&parts.length===2&&/^[\w-]+\.icc$/.test(parts[1])){
        file(res,path.join(ROOT,'public',...parts));return;
      }
      if(['GET','HEAD'].includes(req.method)&&parts[0]==='fonts'&&parts.length===3&&
         parts.slice(1).every(p=>/^[\w.-]+$/.test(p))&&/\.(woff2?|txt|json)$/.test(parts[2])){
        file(res,path.join(ROOT,'public',...parts));return;
      }
      if(url.pathname==='/vendor/oidn-webgpu/dist/oidn.js'){
        file(res,path.join(ROOT,'node_modules','oidn-webgpu','dist','oidn.js'));return;
      }
      if(parts[0]==='vendor'&&parts[1]==='three'){
        const relative=parts.slice(2).join('/');
        if(!/^(build|examples\/jsm)\/[\w./-]+\.js$/.test(relative)){send(res,404,{error:'模块不存在'});return;}
        file(res,path.join(ROOT,'node_modules','three',relative));return;
      }
      if(parts[0]==='vendor'&&['three-gpu-pathtracer','three-mesh-bvh'].includes(parts[1])&&
         parts.slice(2).join('/')==='build/index.module.js'){
        file(res,path.join(ROOT,'node_modules',parts[1],'build','index.module.js'));return;
      }
      if(url.pathname==='/'){
        const page='/paint.html';
        if(!url.searchParams.has('project')){
          const seed=fs.existsSync(path.join(projectDir(nativeDemoProjectId),'project.json'))?nativeDemoProjectId:null;
          if(seed)url.searchParams.set('project',seed);
        }
        res.writeHead(302,{Location:page+url.search});res.end();return;
      }
      const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
      if(!/^[\w.-]+$/.test(name)){send(res,404,{error:'页面不存在'});return;}
      file(res,path.join(ROOT,'public',name));return;
    }
    if(parts[1]==='color-profiles'&&req.method==='GET'){
      if(parts.length===2){send(res,200,await colorProfiles.list());return;}
      if(parts.length===3){
        const bytes=await colorProfiles.read(parts[2]);
        res.writeHead(200,{'Content-Type':'application/vnd.iccprofile','Cache-Control':'no-store'});
        res.end(bytes);return;
      }
    }
    if(parts[1]==='desktop-activity'&&parts.length===2&&req.method==='GET'){
      const state=importingFiles||importingPaintArchive?'saving':hasPendingJobs()?'jobs':'ready';
      send(res,200,{state});return;
    }
    if(parts[1]==='desktop-settings'&&parts.length===2){
      if(req.method==='GET'){sendDesktopProfile(res,'load-settings',null);return;}
      if(req.method==='POST'){
        if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)){
          send(res,403,{error:'请在本机工作台保存设置'});return;
        }
        sendDesktopProfile(res,'save-settings',await body(req,32768));return;
      }
      send(res,405,{error:'方法不支持'});return;
    }
    if(parts[1]==='desktop-layout'&&parts.length===2){
      if(req.method==='GET'){sendDesktopProfile(res,'load-layout',null);return;}
      if(req.method==='POST'){sendDesktopProfile(res,'save-layout',await body(req,12*1024*1024));return;}
      send(res,405,{error:'方法不支持'});return;
    }
    if(parts[1]==='personal-library'){
      if(req.method==='GET'&&parts.length===2){send(res,200,personalLibrary.read());return;}
      if(req.method==='GET'&&parts.length===5&&parts[3]==='assets'){file(res,personalLibrary.assetFile(parts[2],parts[4]));return;}
      if(req.method==='POST'&&parts.length===3&&['save','rename','update','remove'].includes(parts[2])){send(res,200,personalLibrary[parts[2]](await body(req)));return;}
      send(res,404,{error:'个人库操作不存在'});return;
    }
    if(parts[1]==='health'){send(res,200,{ok:true,version:APP_VERSION,packageVersion:PACKAGE_VERSION,nativeRuntime,product:'Arachne',localOnly:true,...(process.env.ARACHNE_BUILD_ID?{buildId:process.env.ARACHNE_BUILD_ID}:{})});return;}
    if(url.pathname==='/api/cli/material'&&req.method==='POST'){
      const input=await body(req,16384);
      if(typeof input?.data!=='string'||path.toNamespacedPath(input.data)!==path.toNamespacedPath(fs.realpathSync(DATA))||input.version!==APP_VERSION||
          (input.buildId??null)!==(process.env.ARACHNE_BUILD_ID??null)){
        send(res,409,{code:'conflict',message:'工程目录或工作台构建不匹配'});return;
      }
      const catalogQuery=input.request?.action==='projects'||(['inspect','set'].includes(input.request?.action)&&typeof input.request.name==='string'&&input.project==='');
      if(typeof input.project!=='string'||(!catalogQuery&&!/^[\w-]{1,100}$/.test(input.project))){
        send(res,400,{code:'usage',message:'工程 ID 无效'});return;
      }
      // Serialized async execution preserves ordering without stalling the HTTP event loop.
      const result=JSON.parse(await runMaterialCommandAsync(['material-command',DATA,workspaceRoot,input.project],
        JSON.stringify([input.request,new Date().toISOString()])));
      if(result.Err){const e=result.Err;send(res,e.code==='not_found'?404:['conflict','unsaved_draft'].includes(e.code)?409:422,e);}
      else{
        if(result.Ok.changed)announceMaterialEdit(result.Ok);
        send(res,200,result.Ok);
      }
      return;
    }
    if(parts[1]!=='projects'){send(res,404,{error:'接口不存在'});return;}
    if(parts.length===2){
      if(req.method==='GET')send(res,200,list());
      else if(req.method==='POST'){const b=await body(req);if(b.workflowType!==PAINT)throw Error('请选择涂装工程');const doc=await createPaint(b);send(res,201,doc);}
      else send(res,405,{error:'方法不支持'});return;
    }
    const id=parts[2],action=parts[3],operation=parts[4];
    if(req.method==='POST'&&action==='part-edit'&&parts.length===4){
      const request=await body(req);
      send(res,200,await editRegisteredParts(read(id),request));return;
    }
    if(req.method==='GET'&&parts.length===3){
      if(url.searchParams.get('fields')==='revision'){
        send(res,200,{revision:currentProjectRevision(id)});return;
      }
      if(url.searchParams.get('fields')==='previewSlots'){
        const {document:doc}=readPreviewProject(id);
        send(res,200,{revision:doc.revision,material:doc.source?.material,
          textureSets:Object.keys(doc.paint?.textureSets??{})});return;
      }
      const document=readProjectBytes(id);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(document);return;
    }
    if(req.method==='GET'&&action==='paint'&&parts.length===5&&parts[4]==='material-events'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      res.write(': connected\n\n');
      const listener={project:id,res};materialListeners.add(listener);
      res.on('close',()=>materialListeners.delete(listener));
      const last=lastMaterialEdit.get(id),seen=Number(req.headers['last-event-id']??url.searchParams.get('since'));
      if(last&&last.revision>seen)res.write(last.event);
      return;
    }
    if(req.method==='GET'&&action==='paint'&&parts.length===4){sendPaintSnapshot(req,res,id,url);return;}
    // A POST may wait for its body while another request edits this project.
    // Read the revision once the body is available.
    const paintWrite=action==='paint'&&req.method==='POST';
    const paintInput=paintWrite?await body(req,operation==='assets'?64*1024*1024+65536:undefined):undefined;
    if(action==='paint'&&operation==='save-checkpoint'&&parts.length===5){
      if(req.method==='GET')send(res,200,readProjectCheckpoint(id));
      else if(paintWrite)send(res,200,saveProjectCheckpoint(id,paintInput?.revision));
      else send(res,405,{error:'方法不支持'});
      return;
    }
    // Indexed history and CLI receipts never need to clone the working document.
    if(action==='paint'&&parts.length===5&&(
        req.method==='GET'&&operation==='history'||
        paintWrite&&(operation==='undo'||operation==='redo'))){
      const head=currentProjectHead(id);
      if(!head.paint){send(res,404,{error:'接口不存在'});return;}
      if(operation==='history'){send(res,200,projectHistory(id,head.value));return;}
      if(!Number.isSafeInteger(paintInput?.revision)||paintInput.revision!==head.value){
        send(res,409,{error:'工程修订已变化',currentRevision:head.value});return;
      }
      send(res,200,travel(id,head.value,operation,paintInput.steps,url.searchParams.get('receipt')==='1'));return;
    }
    const livePreview=paintWrite&&(operation==='image-live'||operation==='live');
    const passiveView=req.method==='GET'&&(action==='viewport'||action==='jobs');
    const view=livePreview||passiveView?readPreviewProject(id):null;
    const version=livePreview?view.version:paintWrite&&deferredPaintReplies.has(operation)?projectFileVersion(id):null;
    const doc=view?.document??read(id);
    if(action==='paint'&&doc.workflowType===PAINT){
      if(req.method==='GET'&&operation==='guide'&&parts.length===6&&['silhouette','receiver','protected'].includes(parts[5])){
        const source=doc.source.format==='glb'?(await prepareModelGeometry({...doc,modeling:undefined},{frozen:true})).source:doc.source;
        file(res,path.join(source.bundle,'top',parts[5]+'.png'));return;
      }
      if(req.method==='GET'&&operation==='fonts'&&parts.length===6){
        file(res,await paintFontFile(doc,parts[5]));return;
      }
      if(req.method==='GET'&&operation==='assets'&&parts.length===6){
        const a=doc.paint.assets[parts[5]];if(!a)throw Error('涂装素材不存在');
        file(res,path.join(projectDir(id),'assets',a.file));return;
      }
      if(req.method==='GET'&&operation==='assets'&&parts.length===7&&parts[6]==='preview'){
        const assetId=parts[5],a=Object.hasOwn(doc.paint.assets,assetId)?doc.paint.assets[assetId]:null;
        if(!/^[a-f0-9]{64}$/.test(assetId)||a?.file!=='paint-'+assetId+'.png'){
          send(res,404,{error:'涂装素材不存在'});return;
        }
        const preview=await assetPreview(assetId,path.join(projectDir(id),'assets',a.file));
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':preview.length,'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'});
        res.end(preview);return;
      }
      if(req.method==='GET'&&operation==='history-usage'){send(res,200,await historySnapshotUsage(id));return;}
      if(req.method==='GET'&&operation==='texture-sets'&&parts.length===5){send(res,200,await textureSetInventory(doc));return;}
      if(req.method==='GET'&&operation==='render-objects'){send(res,200,await renderSceneObjects(doc));return;}
      if(req.method==='GET'&&operation==='model-state'){send(res,200,await modelGeometryStatus(doc));return;}
      if(req.method==='GET'&&operation==='model-log'){file(res,modelGeometryLog(doc,url.searchParams.get('binding')));return;}
      if(req.method==='GET'&&operation==='uv-layout'){
        const controller=new AbortController();
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        try{
          const geometry=await prepareModelGeometry(doc,{signal:controller.signal});
          if(res.destroyed||controller.signal.aborted)return;
          const png=await liveUvGuide(geometry.source,{signal:controller.signal});
          if(res.destroyed||controller.signal.aborted)return;
          res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','X-UV-Sha256':doc.source.uvSha256||''});
          res.end(png);return;
        }finally{res.off('close',disconnect);}
      }
      if(req.method!=='POST'){send(res,405,{error:'方法不支持'});return;}
      const b=paintInput;
      if(operation==='working-color-space'&&parts.length===5){
        send(res,200,upgradeProjectImageColors(id));return;
      }
      if(operation==='source-mark'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const result=await placeSourceMark(doc,b,{signal:controller.signal});
        if(!res.destroyed)send(res,200,result);return;
      }
      if(operation==='commands'){
        send(res,200,await runPaintCommands(doc,b,{deferred:true,receipt:url.searchParams.get('receipt')==='1'}));
        return;
      }
      if(operation==='image-layer-bake'||operation==='image-clone-source'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const action=operation==='image-layer-bake'?bakeImageLayers:captureImageCloneSource;
        const result=await action(doc,b,{signal:controller.signal});
        if(!res.destroyed)send(res,200,result);
        return;
      }
      if(operation==='image-layout-probe'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const probe=await livePaint(imageLayoutProbeInput(doc,b),{signal:controller.signal});
        if(!res.destroyed)send(res,200,JSON.parse(probe.toString('utf8')));
        return;
      }
      if(operation==='image-edge-view'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const pixels=await livePaint(imageEdgeViewInput(doc,b),{signal:controller.signal});
        if(!res.destroyed){
          res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'});res.end(pixels);
        }
        return;
      }
      if(operation==='image-select'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const selection=await sampleImageSelection(doc,b,{signal:controller.signal});
        if(!res.destroyed)send(res,200,{selection});
        return;
      }
      if(operation==='image-export'||operation==='image-clipboard'){
        if(b.revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const controller=new AbortController(),signal=controller.signal;
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        const scratch=await fs.promises.mkdtemp(path.join(os.tmpdir(),'arachne-image-output-'));
        try{
          const input=operation==='image-export'?await imageExportInput(doc,b,{scratch,signal}):imageClipboardInput(doc,b);
          const target=path.join(scratch,'output');
          let size;
          if(input.exportExr){
            await livePaint({...input,exportExrFile:target},{signal});
            size=(await fs.promises.stat(target)).size;
          }else size=await livePaint(input,{signal,outputFile:target});
          if(res.destroyed)return;
          if(!paintRevisionMatches(doc,version)){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          const type=input.exportExr?'image/x-exr':input.imageProof?.point?'application/octet-stream':
            input.imageTiff?'image/tiff':'image/png';
          res.writeHead(200,{'Content-Type':type,'Content-Length':size,'Cache-Control':'no-store',
            'X-Paint-Resolution':String(input.liveResolution),'X-Paint-Revision':String(b.revision)});
          await pipeline(fs.createReadStream(target),res,{signal});
        }finally{
          res.off('close',disconnect);
          await fs.promises.rm(scratch,{recursive:true,force:true});
        }
        return;
      }
      if(operation==='image-live'){
        const inputFor=b.moveTiles===undefined?imageDocumentInput:imageMoveTilesInput;
        if(b.revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const textDraft=b.textDraft!==undefined;
        const input=textDraft?null:inputFor(doc,b);
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const signal=controller.signal;
        const pixels=textDraft?await previewImageText(doc,b,{signal}):
          await livePaint(input,{signal,outputChunks:input.liveResolution===4096&&!input.imageWindow});
        if(res.destroyed)return;
        if(!paintRevisionMatches(doc,version)){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const extent=input?.imageWindow;
        const window=extent&&pixels.length===extent[2]*(extent[3]??extent[2])*4+1&&pixels[0]===87?extent:null;
        const {chunks}=pixels;
        res.writeHead(200,{'Content-Type':input?.imageHueSample?'application/json':'application/octet-stream','Cache-Control':'no-store',
          'X-Paint-Resolution':String(input?.liveResolution??b.resolution),'X-Paint-Revision':String(b.revision),
          ...(input?.imageBrushTile?{'X-Paint-Brush-Tile':'1'}:{}),
          ...((input?.imageBrushTile||input?.imageMoveTiles)&&pixels.length?{'Content-Encoding':'gzip'}:{}),
          ...(window?{'X-Paint-Window':window.join(',')}:{}),...(chunks?{'Content-Length':pixels.length}:{})});
        if(chunks){
          // Rust already produced the frame. Validate its length and revision
          // before sending the pipe buffers as a single HTTP response.
          res.cork();
          for(const chunk of chunks)res.write(chunk);
          res.end();
        }else res.end(window?pixels.subarray(1):pixels);
        return;
      }
      if(operation==='live'){
        if(b.revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const scoped=textureSetDocument(doc,b.textureSet);
        const textDraft=b.textDraft!==undefined;
        if(textDraft&&(b.operation||b.operations||b.pickUv||b.rawLayer||![256,512].includes(b.resolution)))throw Error('文字材质草稿参数无效');
        const input=textDraft?null:livePaintInput(scoped,b);
        const controller=new AbortController();
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        try{
          if(res.destroyed)return;
          const resolution=textDraft?b.resolution:input.liveResolution;
          const gzip=resolution===4096&&/\bgzip\b/.test(req.headers['accept-encoding']||'');
          let cache;
          const options={signal:controller.signal,gzip,onCache:value=>{cache=value;}};
          let pixels=await tryCoveragePreview(scoped,input,options);
          if(pixels===null){
            if(res.destroyed||controller.signal.aborted)return;
            const prepare=input?.pickUv?prepareModelGeometry:preparePaintGeometry;
            const geometry=await prepare(scoped,{signal:controller.signal});
            if(res.destroyed||controller.signal.aborted)return;
            if(!paintRevisionMatches(doc,version)){res.writeHead(204);res.end();return;}
            const geometryInput={source:geometry.source,surfaceSources:geometry.surfaceSources};
            pixels=textDraft?await previewImageText(scoped,{revision:b.revision,documentId:b.documentId,resolution,textDraft:b.textDraft},{
              signal:controller.signal,materialInput:next=>({...livePaintInput(next,b),...geometryInput})
            }):await livePaint({...input,...geometryInput},options);
          }
          if(res.destroyed)return;
          if(!paintRevisionMatches(doc,version)){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          const headers={'Content-Type':'application/octet-stream','Cache-Control':'no-store',
            'X-Paint-Resolution':String(resolution),'X-Paint-Revision':String(b.revision)};
          if(resolution===4096)headers.Vary='Accept-Encoding';
          if(cache){
            headers['X-Paint-Cache']=cache;
            headers['X-Paint-Frame-Bytes']=String(pixels.readUInt32LE(pixels.length-4));
          }
          if(gzip)headers['Content-Encoding']='gzip';
          res.writeHead(200,headers);res.end(pixels);return;
        }finally{res.off('close',disconnect);}
      }
      if(b.revision!==doc.revision){send(res,409,{error:'工程修订已变化',currentRevision:doc.revision});return;}
      flushProject(id);
      if(operation==='library-import'){send(res,200,personalLibrary.importResource({projectId:id,projectRevision:b.revision,revision:b.libraryRevision,id:b.id,placement:b.placement}));return;}
      if(operation==='mesh-bake'||operation==='mesh-mask'){
        const client=new AbortController();
        res.once('close',()=>{if(!res.writableEnded)client.abort();});
        const signal=AbortSignal.any([client.signal,meshMapShutdown.signal]);
        const result=await meshMapQueue.submit(()=>meshMapOperation(doc,b,operation,signal),signal);
        if(!res.destroyed)send(res,200,result);
        return;
      }
      if(operation==='model-glb'&&parts.length===5){
        const client=new AbortController(),disconnect=()=>{if(!res.writableEnded)client.abort();};
        res.once('close',disconnect);
        const signal=AbortSignal.any([client.signal,meshMapShutdown.signal]);
        const folder=await fs.promises.mkdtemp(path.join(os.tmpdir(),'arachne-model-glb-'));
        try{
          const target=await meshMapQueue.submit(()=>writeModelGlb(doc,b,folder,signal),signal);
          if(res.destroyed)return;
          const {size}=await fs.promises.stat(target);
          signal.throwIfAborted();
          res.writeHead(200,{'Content-Type':'model/gltf-binary','Content-Length':size,'Cache-Control':'no-store','X-Paint-Revision':String(doc.revision)});
          await pipeline(fs.createReadStream(target),res,{signal});
        }finally{
          res.off('close',disconnect);
          await fs.promises.rm(folder,{recursive:true,force:true});
        }
        return;
      }
      if(operation==='model-prepare'){void preparePaintGeometry(doc).catch(()=>{});send(res,202,await modelGeometryStatus(doc));return;}
      if(operation==='model'){send(res,200,await saveProjectModel(doc,b));return;}
      if(operation==='mesh-edit'&&parts.length===5){send(res,200,await editProjectMesh(doc,b));return;}
      if(operation==='assets')send(res,201,b.openWorkingSpace!==undefined?await openDocumentPhoto(doc,b):b.inputFormat?await importDocumentPhoto(doc,b):await importPaint(doc,b));
      else if(operation==='fonts'&&parts.length===5)send(res,201,await importPaintFont(doc,b));
      else if(operation==='text'){
        const result=await savePaintText(doc,b);
        send(res,201,url.searchParams.get('receipt')==='1'
          ?{revision:result.document.revision,layerId:result.layerId}:result);
      }
      else if(operation==='preview'||operation==='draft')send(res,202,submit(id,operation==='draft'?'paint-draft':'paint-preview',b.revision,b.requestId));
      else if(operation==='save-copy')send(res,201,await savePaintCopy(doc,b));
      else if(operation==='backup')send(res,202,submit(id,'paint-backup',b.revision,b.requestId));
      else if(operation==='render'){
        const settings=resolvePaintRenderSettings(doc.paint,b);
        send(res,202,submit(id,'paint-render',b.revision,b.requestId,null,null,{settings}));
      }
      else if(operation==='render-batch')send(res,202,{jobs:submitRenderBatch(doc,b)});
      else if(operation==='render-cancel'){
        if(getJob(id,b.jobId).type!=='paint-render')throw Error('只能取消出图任务');
        send(res,200,await cancel(id,b.jobId));
      }
      else if(operation==='render-retry')send(res,202,retryJob(id,b.jobId,b.requestId,null,'paint-render'));
      else if(operation==='cancel')send(res,200,await cancel(id,b.jobId));
      else if(operation==='export-retry'){
        if(req.headers.origin!==local&&req.headers.origin!==`http://localhost:${PORT}`)throw Error('请在工作台重试交付');
        const previous=getJob(id,b.jobId);
        if(!paintExportTypes.includes(previous.type))throw Error('只能重试涂装导出任务');
        if(previous.revision!==doc.revision)throw Object.assign(Error('工程修订已变化，请重新确认当前预览'),{status:409,currentRevision:doc.revision});
        if(await verifyExportPreview(res,doc,previous.paintPreviewId))send(res,202,retryJob(id,previous.id,b.requestId));
      }
      else if(['export','export-textures','export-glb'].includes(operation)){
        if(req.headers.origin!==local&&req.headers.origin!==`http://localhost:${PORT}`)throw Error('请在工作台确认交付');
        if(b.confirmed!==true)throw Error('请确认当前修订');
        if(await verifyExportPreview(res,doc,b.previewId)){
          const type={'export':'paint-export','export-textures':'paint-texture-export','export-glb':'paint-glb-export'}[operation];
          send(res,202,submit(id,type,b.revision,b.requestId,null,null,b));
        }
      }else send(res,404,{error:'制作操作不存在'});
      return;
    }
    if(action==='viewport'){
      if(parts.length===4&&req.method==='GET'){send(res,200,await viewportManifest(doc));return;}
      if(parts.length===4&&req.method==='POST'){await body(req);send(res,202,await startViewport(doc));return;}
      if(parts[4]==='topology'&&doc.workflowType===PAINT){
        if(parts.length===5&&req.method==='GET'){send(res,200,await viewportTopology(doc));return;}
        if(parts.length===5&&req.method==='POST'){await body(req);send(res,202,await viewportTopology(doc,true));return;}
        if(parts.length===6&&parts[5]==='file'&&req.method==='GET'){file(res,await viewportTopologyFile(doc));return;}
      }
      if(parts.length===5&&parts[4]==='base'&&req.method==='GET'){file(res,doc.source.baseImage);return;}
      if(parts.length===6&&parts[4]==='files'&&req.method==='GET'){file(res,await viewportFile(doc,parts[5],url.searchParams.get('key')));return;}
      send(res,404,{error:'三维接口不存在'});return;
    }
    if(action==='jobs'){
      if(parts.length===4&&req.method==='GET'){send(res,200,listJobs(id));return;}
      const jid=parts[4];const j=getJob(id,jid);
      if(parts.length===5&&req.method==='GET'){send(res,200,j);return;}
      if(parts.length===6&&parts[5]==='log'&&req.method==='GET'){send(res,200,readJobLog(id,jid));return;}
      if(j.status==='corrupt'){send(res,422,{error:j.error});return;}
      if(parts[5]==='cancel'&&req.method==='POST'){await body(req);send(res,200,await cancel(id,jid));return;}
      if(parts[5]==='snapshot'&&req.method==='GET'){file(res,path.join(jobDir(id,jid),'snapshot.json'));return;}
      if(parts[5]==='files'&&req.method==='GET'){
        const rest=parts.slice(6);if(!rest.length||rest.some(s=>!/^[-\w.]+$/.test(s)))throw Error('产物路径无效');
        file(res,path.join(jobDir(id,jid),...rest));return;
      }
    }
    send(res,404,{error:'接口不存在'});
  }catch(e){
    if(res.destroyed||res.writableEnded)return;
    const detail=e.status===409&&Number.isInteger(e.currentRevision)?{currentRevision:e.currentRevision}:{};
    send(res,e.status||((e.code==='ENOENT')?404:400),{error:e.message,...detail});
  }
});

recover();
server.on('error',e=>{
  console.error(e.code==='EADDRINUSE'?'端口被占用，请使用 --port 更换；未终止其他服务':e);
  void shutdown(1);
});
server.listen(PORT,'127.0.0.1',()=>console.log(`阿拉克涅 Web 控制台 ${local}\n仅本机 · 数据保存在 ${DATA}`));
let stopping=false;
async function shutdown(code=0){
  if(stopping)return;
  stopping=true;
  server.close();meshMapQueue.close();meshMapShutdown.abort();
  stopLivePaint();stopViewport();stopModelGeometry();stopMeshWorker();
  try{flushAllProjects();}
  catch(error){console.error('退出前写入工程恢复草稿失败',error);code=1;}
  try{await stop();}
  catch(error){console.error('无法清理工作台后台任务',error);code=1;}
  finally{stopProjectStorage();await releaseProfile();process.exit(code);}
}
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>void shutdown());
if(process.send){
  process.once('disconnect',()=>void shutdown());
  if(!process.connected)void shutdown();
}
if(process.env.ARACHNE_SERVICE_STDIN==='1'){
  process.stdin.once('end',()=>void shutdown());
  process.stdin.resume();
}
