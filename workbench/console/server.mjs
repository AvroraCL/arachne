import {enableRenderReuse,stopRenderReuse} from './render-browser.mjs';
import {textFonts} from './public/image-text-style.mjs';
import {drawingUsage} from './public/drawing-links.mjs';
import {sendWorkerBVH} from './vendor-bvh.mjs';
import {isDeepStrictEqual} from 'node:util';
import {trackReceipt} from './public/animation-receipt.mjs';
import {blockDigest} from './drawing-block-digest.mjs';
import {drawingReceipt} from './public/drawing-receipt.mjs';
import {lightingFields} from './public/lighting-state.mjs';
import {sceneSummary,sceneState} from './scene-summary.mjs';
import {syncCapacity,atomic} from './store.mjs';
import {heapMiB} from './public/uv-selection-geometry.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';
import {createPluginHost} from './plugins/host.mjs';
import {activatePackagedProfile} from './plugins/bundled.mjs';
import {installedProfileCatalog} from './installed-color-profiles.mjs';
import {createGeometryQueue} from './geometry-queue.mjs';
import {importModelProject,registerMeshEdit,updateProjectGlb} from './model-registration.mjs';
import {cliActivity} from './cli-activity.mjs';
import {sendMeshPreview} from './mesh-wire.mjs';
import {editProjectMesh,stopMeshWorker} from './mesh-edit.mjs';
import {serveRenderPreview} from './render-preview.mjs';
import {createPersonalLibrary} from './personal-library-store.mjs';
import {APP_VERSION,PACKAGE_VERSION} from './public/app-version.mjs';
import {capacity,modelUploadLimit,planFileUpload} from './public/uv-selection-geometry.mjs';
import {pngFileLimit,pngFileError,pngProfileLimit} from './public/drawing-png.mjs';
import {stageMultipartUpload,stageRawUpload} from './file-upload.mjs';
import {exportLayeredImage,importLayeredImage} from './paint.mjs';
import {saveProjectModel,preparePaintGeometry,prepareModelGeometry,modelGeometryStatus,modelGeometryLog,stopModelGeometry} from './project-model.mjs';
import {installedUpdates} from './update-center.mjs';
import {savePosterDocument,inspectPaint,runPaintCommands,previewDrawing,withSlotAssets,textureSetDocument,tileBasePreview,placeSourceMark,PAINT,createPaint,initializeTemplate,savePaintCopy,importPaint,importBinaryPaint,openRenderedFrame,openDocumentPhoto,importDocumentPhoto,importPaintMaps,meshMapOperation,glassIndexPixels,livePaintInput,savePaintText,previewImageText,importPaintFont,paintFontFile,restorePaint,imageDocumentInput,imageNativeRegionInput,imageMoveTilesInput,imageEdgeViewInput,imageClipboardInput,imageExportInput,imageLayoutProbeInput,bakeImageLayers,captureImageCloneSource,imageSnapshotPath,sampleImageSelection,checkPaintPreview,validateProjectPaint,writeModelGlb,measurePanels} from './paint.mjs';
import {resourceDevice} from './resource-device.mjs';
import {livePaint,liveUvGuide,stopLivePaint,tryCoveragePreview,textureCacheStats,applyPreviewBudget} from './paint-live.mjs';
import {startMaintenance} from './storage-maintenance.mjs';
import {assetPreview} from './asset-preview.mjs';
import {studioInfo,studioPlan} from './studio-plan.mjs';
import {resolvePaintRenderSettings} from './render-options.mjs';
import {renderSceneObjects,textureSetInventory} from './render-scene-objects.mjs';
import http from 'node:http';
import fs from 'node:fs';
import {gzip as compress} from 'node:zlib';
import {promisify} from 'node:util';
const compressThumbnail=promisify(compress);
import path from 'node:path';
import {openScratch,scratchRoot} from './workbench-scratch.mjs';
import {pipeline} from 'node:stream/promises';
import crypto from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
const deferredPaintReplies=new Set(['image-export','image-clipboard','image-layered-export','board-archive']);
import {ROOT,DATA,manageProject,list,read,readPreviewProject,readProjectBytes,readProjectSnapshot,currentProjectHead,currentProjectRevision,commit,travel,upgradeProjectImageColors,readProjectCheckpoint,saveProjectCheckpoint,projectHistory,projectDir,projectFileVersion,flushProject,flushAllProjects} from './store.mjs';
import {draftStatus,prepareMaterialProject,editVersions,recoverEditVersion} from './store.mjs';
import {setBaseUrl,getJob,waitForJob,listJobs,snapshotWithJobs,hasPendingJobs,submit,submitViewLayers,submitRenderBatch,retryJob,cancel,cancelWaiting,jobDir,jobUsage,mime,recover,stop,paintExportTypes,readJobLog} from './jobs.mjs';
import {metalStream} from './metalfx-stream.mjs';
import {spawn as spawnMaterialCommand} from 'node:child_process';
import {paintToolsExecutable as materialTool,checkWorkbenchRuntime} from './paint-tools.mjs';
import {workspaceRoot} from './workspace-paths.mjs';
import {nativeDemoProjectId} from './demo-source.mjs';
import {viewportManifest,startViewport,viewportFile,viewportTopology,viewportTopologyFile,stopViewport} from './viewport.mjs';
import {callProjectStorage,projectSnapshot,stopProjectStorage} from "./project-transaction.mjs";
import {acquireServiceProfile} from './service-owner.mjs';
import {exportChannel} from './texture-export.mjs';
import {historySnapshotUsage} from './store.mjs';
import {recoverProjectCopy} from './project-model-recovery.mjs';
import {readMachinePolicy,managedDirectory,copies,recoverySnapshot} from './studio-storage.mjs';

const meshMapQueue=createGeometryQueue(),meshMapShutdown=new AbortController();
let cliMaterialQueue=Promise.resolve();
function runMaterialCommandAsync(args,request){
  const task=cliMaterialQueue.then(()=>{
    prepareMaterialProject(args[3],request);
    const input=JSON.stringify([request,new Date().toISOString()]);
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
let agentService;
const agent={
  status(id){return {running:!!agentService,task:agentService?.tasks(id).at(-1)?.status??null};},
  stop(){agentService?.shutdown();agentService=null;},
  async handle(req,res,url,id,sub){
    if(extensions.enabled('agent')){
      const {createAgentService}=await import('./agent-service.mjs');
      if(extensions.enabled('agent')){
        agentService??=createAgentService({dataDir:DATA,baseUrl:local,buildId:process.env.ARACHNE_BUILD_ID??null,
          pluginTools:plugins.editorTools()});
        if(id)return agentService.handleProject(req,res,id,sub,url,body,send);
        return agentService.handleGlobal(req,res,url,body,send);
      }
    }
    send(res,403,{error:'请在设置的插件与工具中启用智能体'});
  }
};
// Optional local startup document. Hold only the explicitly selected file
// open, and never accept a filesystem path from the web client.
const compositionArg=process.argv.indexOf('--composition');
let startupComposition;
if(compositionArg!==-1){
  const source=process.argv[compositionArg+1];
  if(!source||path.extname(source).toLowerCase()!=='.arcd')throw Error('请选择 .arcd 动画合成文件');
  const input=await fs.promises.open(source,'r');
  const stat=await input.stat();
  if(!stat.isFile()||stat.size>512*1024*1024)throw Error('请使用不超过 512 MiB 的合成文件');
  const {isComposition}=await import('./public/composition-project.mjs');
  const header=Buffer.alloc(64);
  await input.read(header,0,header.length,0);
  if(!await isComposition(new Blob([header])))throw Error('需要动画合成工程');
  startupComposition={input,size:stat.size};
  console.log('打开动画合成 '+local+'/paint.html?composition=startup');
}
const releaseProfile=await acquireServiceProfile(DATA,local,()=>{
  console.error('数据目录锁意外退出，停止工作台');
  void shutdown(1);
});
process.once('exit',releaseProfile);
const closeScratch=await openScratch(DATA,managedDirectory(DATA,readMachinePolicy(DATA).temp,'scratch'));
const maintenance=await startMaintenance(DATA);
const send=(res,status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));};
function paintRevisionMatches({id,revision},version){
  // A file replacement can preserve the authored revision (for example a save).
  return (version!==null&&projectFileVersion(id)===version)||currentProjectRevision(id)===revision;
}
function sendDesktopProfile(res,action,input){
  const {status=200,...profile}=callProjectStorage(DATA,action,input);
  if(action==='save-settings'&&!profile.error){syncCapacity();void applyPreviewBudget();}
  if(action.endsWith('-settings'))profile.heapMiB=heapMiB;
  send(res,profile.error&&status===200?400:status,profile);
}
// Share the material event stream. Reconnects only need the newest target.
const cliListeners=new Set(),lastCliEdit=new Map();
function revealProjectDirectory(folder){
  const program=process.platform==='darwin'?'/usr/bin/open':process.platform==='win32'?'explorer.exe':'xdg-open';
  return new Promise((resolve,reject)=>{
    const child=spawnMaterialCommand(program,[path.resolve(folder)],{stdio:'ignore',windowsHide:true});
    child.once('error',()=>reject(Error('无法启动系统文件管理器')));
    if(process.platform==='win32'){
      child.once('spawn',()=>{child.unref();resolve();});
    }else child.once('exit',code=>code===0?resolve():reject(Error('无法打开工程目录')));
  });
}
// A subscription is not proof that a window has applied a revision or moved its camera.
function followStatus(project){
  let subscribers=0;
  for(const listener of cliListeners)if(listener.project===project&&!listener.res.destroyed)subscribers++;
  return {mode:'online',service:local,serviceVersion:APP_VERSION,packageVersion:PACKAGE_VERSION,project,subscribers};
}
function publishCli(data,type=''){
  const {project,revision}=data;
  if(lastCliEdit.get(project)?.revision>=revision)return false;
  const event=(type?'event: '+type+'\n':'')+'id: '+revision+'\ndata: '+JSON.stringify({...data,committedAt:Date.now()})+'\n\n';
  lastCliEdit.delete(project);
  lastCliEdit.set(project,{revision,event});
  if(lastCliEdit.size>128)lastCliEdit.delete(lastCliEdit.keys().next().value);
  for(const {project:id,res} of cliListeners)if(id===project&&!res.destroyed)res.write(event);
  return true;
}
function notifyCli(req,project,kind,input,result,primary){
  if(req.headers['x-arachne-client']!=='arachne-cli')return;
  const target=cliActivity(kind,input,result,primary);
  if(target)return {...followStatus(project),published:publishCli({project,...target},'activity')};
}
function announceMaterialEdit(receipt){
  const {project,revision,slot,layerId,layer,changes,verification}=receipt;
  const published=publishCli({project,revision,slot,layerId,layer,changes:changes.map(({field,before,after})=>({field,before,after})),
    maskUnchanged:verification.maskUnchanged,otherSlotsUnchanged:verification.otherSlotsUnchanged});
  return {...followStatus(project),published};
}
function sendPaintSnapshot(req,res,id,url){
  const known=url.searchParams.get("knownRevision");
  const request={id,known,version:known===null?null:projectFileVersion(id),
    clientTag:req.headers["if-none-match"],progressDelta:url.searchParams.get("jobProgress")==="1",
    taskDeltas:url.searchParams.get("jobProgress")==="2"};
  let response=projectSnapshot(request);
  if(response.readDocument!==undefined){
    try{response=snapshotWithJobs(request,response.readDocument?readProjectSnapshot(id,known):undefined);}
    catch(error){res.setHeader('X-Arachne-Draft',draftStatus(id));throw error;}
  }
  const headers={"Cache-Control":"no-store"};
  res.setHeader('X-Arachne-Draft',draftStatus(id));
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
// A staged archive and the extracted working copy may live on different volumes.
function diskAllowance(dir,copies){
  const {bavail,bsize}=fs.statfsSync(dir);
  return Math.max(0,Math.floor((bavail*bsize-256*1024**2)/copies));
}
const maxPaintArchive=capacity.archiveMiB*1024**2;
const paintArchiveSizeError='工程文件不能超过 '+capacity.archiveMiB+' MiB';
let importingPaintArchive=false;
async function receivePaintArchive(req,{inspect,receiptOnly}){
  if(Number(req.headers['content-length'])>maxPaintArchive)
    throw Object.assign(Error(paintArchiveSizeError),{status:413});
  if(importingPaintArchive)throw Object.assign(Error('已有涂装交付包正在导入'),{status:429});
  importingPaintArchive=true;
  let scratch;
  try{
    scratch=await fs.promises.mkdtemp(path.join(scratchRoot(),'.paint-import-'));
    const archive=path.join(scratch,'delivery.zip');
    const limit=Math.min(maxPaintArchive,diskAllowance(scratch,inspect?1:3),diskAllowance(DATA,inspect?1:3));
    const error=limit<maxPaintArchive?'工程导入磁盘空间不足，请清理临时目录或工程磁盘':paintArchiveSizeError;
    if(Number(req.headers['content-length'])>limit)throw Object.assign(Error(error),{status:413});
    await stageRawUpload(req.iterator({destroyOnReturn:false}),archive,limit,error);
    return inspect?await inspectPaint(archive):await restorePaint(archive,scratch,{receiptOnly});
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingPaintArchive=false;}
  }
}
let importingFiles=false;
const modelImportRoutes={'/api/projects/model-import':'glb','/api/projects/gltf-import':'gltf','/api/projects/obj-import':'obj'};
async function withFileImport(req,limit,message,receive,parent=scratchRoot()){
  if(Number(req.headers['content-length'])>limit)throw Object.assign(Error(message),{status:413});
  if(importingFiles)throw Object.assign(Error('已有模型或贴图正在导入'),{status:429});
  importingFiles=true;
  let scratch;
  try{
    scratch=await fs.promises.mkdtemp(path.join(parent,'.file-import-'));
    if(Number(req.headers['content-length'])>diskAllowance(scratch,3))
      throw Object.assign(Error('导入磁盘空间不足'),{status:413});
    return await receive(scratch,req.iterator({destroyOnReturn:false}));
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingFiles=false;}
  }
}
function receiveGlb(req,register,{maxBytes=modelUploadLimit(),sizeError='GLB 超出本机导入预算 '+(maxBytes>>20)+' MiB'}={}){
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
function receiveMaterialFiles(req,id,{revision,maxBytes,sizeError,formatError,fileLimit},stroke){
  return withFileImport(req,maxBytes,sizeError,async(scratch,parts)=>{
    const doc=read(id);
    if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
    if(doc.revision!==revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
    // A registered UDIM sequence uses the multi-page intake budget. Keep
    // the smaller file count for ordinary uploads and material relinking.
    const tiled=stroke?.tiles!=null;
    const limit=stroke?.edits?384:tiled?100:fileLimit;
    const {image:images}=await stageMultipartUpload(parts,scratch,
      req.headers['content-type'],'material',limit,formatError,maxBytes,sizeError);
    if(tiled&&images.length>limit)throw Error('最多 100 个瓦片');
    const files=planFileUpload({operation:'materialFiles',images,layered:tiled||!!stroke?.edits});
    return importPaintMaps(id,revision,files,scratch,stroke);
  },projectDir(id));
}
function file(res,p){if(p.endsWith('uv-selection-kernel.wasm')){
  res.setHeader('X-Arachne-Memory-MiB',capacity.memoryMiB);
  res.setHeader('X-Arachne-Heap-MiB',heapMiB);
  res.setHeader('X-Arachne-Capacity',process.env.ARACHNE_CAPACITY);
}
  const stat=fs.statSync(p,{throwIfNoEntry:false});
  if(!stat?.isFile()){send(res,404,{error:'文件不存在'});return;}
  // Keep asset revalidation cheap without caching projects or plugin responses.
  if(p.startsWith(path.join(ROOT,'public')+path.sep)&&/\.(woff2?|ttf|mjs|css)$/.test(p)){
    const tag='W/"'+stat.size+'-'+stat.mtimeMs+'-'+stat.ctimeMs+'"';
    res.setHeader('ETag',tag);
    if(res.req.headers['if-none-match']===tag){
      res.writeHead(304,{'Cache-Control':'no-cache'});res.end();return;
    }
  }
  res.writeHead(200,{'Content-Type':mime(p),'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
  fs.createReadStream(p).pipe(res);
}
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
const updates=await installedUpdates(DATA);
const {extensionService}=await import('./extension-service.mjs');
const extensions=await extensionService({agent,root:ROOT,data:DATA,origin:local,read,body,send,
  trusted:id=>plugins.trusted(id),onChange:(action,id)=>plugins.refresh(action,id),
  onExecution:(result,plugin,name)=>publishPluginEvent('plugin',{project:result.project,revision:result.revision,
    plugin,name,job_id:result.execution,command:result.command,status:'succeeded'},result.project),
  notify:(req,id,input,result,primary,kind='commands')=>notifyCli(req,id,kind,input,result,primary)});
// A read-only export may emit several events at the same revision. Neither
// advance the document's Last-Event-ID nor displace the last committed edit.
function publishPluginEvent(type,payload,project){
  const event='event: '+type+'\ndata: '+JSON.stringify(payload)+'\n\n';
  for(const listener of cliListeners){
    if((!project||listener.project===project)&&!listener.res.destroyed)listener.res.write(event);
  }
}
await activatePackagedProfile({data:DATA,port:PORT});
const plugins=createPluginHost({data:DATA,body,send,revision:currentProjectRevision,
  origin:local,read,projects:list,extensions,
  async applyModel({project,revision,bytes,guard}){
    const scratch=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-plugin-model-'));
    try{
      const input=path.join(scratch,'result.glb');
      await fs.promises.writeFile(input,bytes,{flag:'wx'});
      flushProject(project);
      guard();
      // The exported snapshot already includes the authored modeling steps.
      // Record one mesh edit, so steps are pinned once instead of replayed.
      const result=await registerMeshEdit(read(project),revision,input,scratch,undefined,undefined,[],[],guard);
      publishCli({project,revision:result.revision,area:'modeling',nodes:[],label:'应用插件模型'},'activity');
      return {revision:result.revision};
    }finally{
      await fs.promises.rm(scratch,{recursive:true,force:true,maxRetries:5}).catch(e=>console.error(e.message));
    }
  },
  notify:event=>{if(event.project)publishPluginEvent('plugin',event,event.project);},
  onCatalog:(action,p)=>publishPluginEvent('plugin-catalog',{action,id:p.id})
});
await plugins.ready;
const server=http.createServer(async(req,res)=>{
  try{
    if(![`127.0.0.1:${PORT}`,`localhost:${PORT}`].includes(req.headers.host)){send(res,403,{error:'仅限本地访问'});return;}
    if(req.headers.origin&&![local,`http://localhost:${PORT}`].includes(req.headers.origin)){send(res,403,{error:'拒绝跨来源访问'});return;}
    const url=new URL(req.url,local);
    if(url.pathname==='/api/animation/metalfx'){await metalStream(req,res);return;}
    if(url.pathname.startsWith('/api/agent/')){await agent.handle(req,res,url);return;}
    if(req.method==='GET'&&url.pathname.startsWith('/api/extension-output/')){
      const {takeOutput}=await import('./extension-output.mjs');
      await takeOutput(url.pathname.slice('/api/extension-output/'.length),res);return;
    }
    if(url.pathname==='/api/extensions'){await extensions.handle(req,res);return;}
    if(req.method==='POST'&&url.pathname==='/api/projects/mmd'){
      const enabled=()=>extensions.enabled('mmd');
      if(!enabled()||req.headers['x-arachne-mmd']!=='1'){
        send(res,403,{error:'请先在插件中心启用 MMD'});return;
      }
      const {receiveMmd}=await import('./mmd-import.mjs');
      const limit=modelUploadLimit();
      const result=await withFileImport(req,limit,'MMD 素材超出导入预算',(scratch,parts)=>
        receiveMmd({scratch,parts,limit,url,contentType:req.headers['content-type'],
          current:()=>enabled()&&!res.destroyed}));
      send(res,201,result);return;
    }
    if(plugins.matches(url))return await plugins.route(req,res,url);
    if(req.method==='GET'&&url.pathname==='/api/startup-composition'){
      if(!startupComposition||req.headers['x-arachne-composition']!=='1'){
        send(res,404,{error:'本次启动未指定动画合成'});return;
      }
      const {input,size}=startupComposition;
      res.writeHead(200,{'Content-Type':'application/zip','Content-Length':size,'Cache-Control':'no-store'});
      await pipeline(input.createReadStream({start:0,end:size-1,autoClose:false}),res);
      return;
    }
    if(url.pathname==='/api/updates'){
      if(req.method==='POST'){
        if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)){send(res,403,{error:'请在本机工作台管理更新'});return;}
        if(req.headers['content-type']==='application/octet-stream')
          await updates.action({action:'offline'},(file,limit)=>stageRawUpload(req.iterator({destroyOnReturn:false}),file,limit,'更新包过大'));
        else if(req.headers['content-type']==='application/json')await updates.action(await body(req,16384));
        else {send(res,415,{error:'不支持的更新请求'});return;}
      }else if(req.method!=='GET'){send(res,405,{error:'方法不支持'});return;}
      send(res,200,await updates.status());return;
    }
    const normalBake=url.pathname.match(/^\/api\/projects\/([\w-]{1,100})\/paint\/mesh-normal$/);
    if(req.method==='POST'&&normalBake){
      const multipart=req.headers['content-type']?.startsWith('multipart/form-data;');
      if(!multipart&&req.headers['content-type']!=='model/gltf-binary'){send(res,415,{error:'请选择 GLB 高模'});return;}
      const params=url.searchParams,doc=read(normalBake[1]);
      if(params.get('revision')!==String(doc.revision)){send(res,409,{error:'工程修订已变化',currentRevision:doc.revision});return;}
      const request={revision:doc.revision,createLayer:params.get('createLayer')==='true',textureSet:params.get('textureSet')??undefined};
      for(const key of ['resolution','front','rear'])request[key]=params.get(key)?.trim()?Number(params.get(key)):NaN;
      const client=new AbortController(),disconnect=()=>client.abort();
      res.once('close',disconnect);
      const signal=AbortSignal.any([client.signal,meshMapShutdown.signal]);
      try{
        const bake=(input,cage)=>meshMapQueue.submit(()=>meshMapOperation(read(doc.id),request,'mesh-normal',signal,input,
          {pairNames:params.get('pairNames')==='true',cage,
            corrections:JSON.parse(req.headers['x-projection-corrections']||'[]')}),signal);
        const limit=modelUploadLimit(),sizeError='高模与外壳超出本机导入预算';
        const result=multipart?await withFileImport(req,limit,sizeError,async(scratch,parts)=>{
          const files=await stageMultipartUpload(parts,scratch,req.headers['content-type'],'projection',1,'请选择有效的 GLB 高模和外壳',limit,sizeError);
          if(!files.model?.[0]||!files.cage?.[0])throw Error('高模或投射外壳缺失');
          return bake(path.join(scratch,'detail.glb'),path.join(scratch,'cage-0'));
        }):await receiveGlb(req,input=>bake(input));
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
      send(res,200,await receiveGlb(req,(input,scratch)=>updateProjectGlb(doc,Number(revision),input,scratch,undefined,undefined,url.searchParams.get('migration'))));return;
    }
    const modelFormat=modelImportRoutes[url.pathname];
    if(req.method==='POST'&&modelFormat){
      const params=url.searchParams;
      const options=planFileUpload({operation:'options',format:modelFormat,contentType:req.headers['content-type'],
        name:params.get('name'),material:params.get('material'),textures:params.get('textures'),upAxis:params.get('up')});
      const workingColorSpace=params.get('workingColorSpace')??undefined;
      options.repeatUv=params.get('repeatUV')==='1';
      options.receipt=params.get('receipt')==='1';
      const template=params.get('projectTemplate');
      if(template!==null&&!['texture','product'].includes(template))throw Error('请选择纹理绘制或产品渲染');
      const initialize=template?doc=>initializeTemplate(doc,template):undefined;
      const project=modelFormat==='glb'
        ?await receiveGlb(req,(input,scratch)=>{
          const {name,material,preserveTextures}=options;
          return importModelProject(input,scratch,modelFormat,{name,material,preserveTextures,repeatUv:options.repeatUv,receipt:options.receipt,workingColorSpace,initialize});
        },options)
        :await receiveModelFiles(req,modelFormat,{...options,workingColorSpace,initialize});
      send(res,201,project);return;
    }
    if(req.method==='POST'&&['/api/projects/paint-import','/api/archive-inspect'].includes(url.pathname)){
      if(req.headers['content-type']!=='application/zip'){send(res,415,{error:'请选择涂装交付 ZIP'});return;}
      const inspect=url.pathname==='/api/archive-inspect';
      const receiptOnly=url.searchParams.get('receipt')==='1';
      send(res,inspect?200:201,await receivePaintArchive(req,{inspect,receiptOnly}));return;
    }
    const layered=req.method==='POST'&&/^\/api\/projects\/([\w-]{1,100})\/paint\/image-layered$/.exec(url.pathname);
    if(layered){
      if(req.headers['content-type']!=='application/octet-stream'){send(res,415,{error:'请选择分层图像文件'});return;}
      const id=layered[1],options=JSON.parse(url.searchParams.get('options')??'{}'),head=currentProjectHead(id);
      if(!head.paint)throw Error('请选择涂装工程');
      if(!Number.isSafeInteger(options?.revision))throw Error('请提供工程修订号');
      if(options.revision!==head.value){send(res,409,{error:'工程修订已变化',currentRevision:head.value});return;}
      const limit=512*1024*1024,message='分层图像不能超过 512 MiB';
      const controller=new AbortController(),disconnect=()=>{if(!res.writableEnded)controller.abort();};
      res.on('close',disconnect);
      try{
        const result=await withFileImport(req,limit,message,async(stage,chunks)=>{
          await stageRawUpload(chunks,path.join(stage,'incoming'),limit,message);
          return importLayeredImage(id,options,stage,{signal:controller.signal});
        },projectDir(id));
        if(result.compositeOption){
          send(res,422,{error:result.compositeOption,code:'unsupported_layers',hint:'image import-layered --composite',...result});
          return;
        }
        const {document,...receipt}=result;
        notifyCli(req,id,'asset',{revision:options.revision,documentId:result.documentId},result,document.source.material);
        send(res,201,url.searchParams.get('receipt')==='1'?{revision:document.revision,...receipt}:result);
      }finally{res.off('close',disconnect);}
      return;
    }
    const pngUpload=req.method==='POST'&&['image/png','application/octet-stream'].includes(req.headers['content-type'])&&
      /^\/api\/projects\/([\w-]{1,100})\/paint\/assets$/.exec(url.pathname);
    if(pngUpload){
      const id=pngUpload[1],options=JSON.parse(url.searchParams.get('options')??'{}');
      if(!Number.isSafeInteger(options?.revision))throw Error('请提供工程修订号');
      const head=currentProjectHead(id);
      if(!head.paint)throw Error('请选择涂装工程');
      if(options.revision!==head.value){send(res,409,{error:'工程修订已变化',currentRevision:head.value});return;}
      const length=Number(req.headers['content-length']),profile=options.profileBytes??0;
      const opening=options.openWorkingSpace!==undefined;
      if(!Number.isSafeInteger(profile)||profile<0||profile>pngProfileLimit||
        (profile>0)!==(req.headers['content-type']==='application/octet-stream')||
        (opening?(!Number.isSafeInteger(options.imageBytes)||options.imageBytes<=0||options.imageBytes>pngFileLimit||
          length!==options.imageBytes+profile):profile>0))throw Error('PNG 文件或源配置长度无效');
      const controller=new AbortController(),disconnect=()=>{if(!res.writableEnded)controller.abort();};
      res.on('close',disconnect);
      try{
        const result=await withFileImport(req,pngFileLimit+profile,pngFileError,(stage,chunks)=>{
          if(!Number.isFinite(length)&&diskAllowance(stage,3)<pngFileLimit)throw Error('导入磁盘空间不足');
          return importBinaryPaint(id,options,stage,chunks,{signal:controller.signal});
        },projectDir(id));
        const documentId=result.documentId??options.imageLayer?.documentId;
        notifyCli(req,id,'asset',{...options,documentId},result,result.document.source.material);
        send(res,201,url.searchParams.get('receipt')==='1'
          ?{revision:result.document.revision,asset:result.asset,documentId,layerId:result.layerId??options.imageLayer?.layerId,
            baseLayerId:result.baseLayerId,colorSpace:result.colorSpace}:result);
      }finally{res.off('close',disconnect);}
      return;
    }
    const materialUpload=req.method==='POST'&&/^\/api\/projects\/([\w-]{1,100})\/paint\/material-maps$/.exec(url.pathname);
    if(materialUpload){
      const options=planFileUpload({operation:'materialOptions',contentType:req.headers['content-type'],
        revision:url.searchParams.get('revision')});
      flushProject(materialUpload[1]);
      const params=url.searchParams;
      const relinks=req.headers['x-material-relinks'];
      if(params.has('udimTiles')&&(!params.has('udimSlot')||!params.has('udimChannel')||req.headers['x-udim-edits']!==undefined))
        throw Error('瓦片导入目标无效');
      if(relinks!==undefined&&(params.has('udimSlot')||params.has('udimChannel')||req.headers['x-udim-edits']))
        throw Error('贴图替换与瓦片编辑不能同时提交');
      const stroke=relinks!==undefined?{relinks:JSON.parse(relinks)}:params.has('udimSlot')||params.has('udimChannel')?
        {slot:params.get('udimSlot'),channel:params.get('udimChannel'),tiles:params.get('udimTiles'),
          edits:JSON.parse(req.headers['x-udim-edits']||'null')}:null;
      if(relinks!==undefined&&!Array.isArray(stroke.relinks))throw Error('贴图替换列表无效');
      send(res,201,await receiveMaterialFiles(req,materialUpload[1],options,stroke));return;
    }
    const fleetUpload=req.method==='POST'&&req.headers['content-type']==='application/zip'&&
      /^\/api\/projects\/[\w-]{1,100}\/delivery\/fleet$/.test(url.pathname);
    const ddsUpload=req.method==='POST'&&req.headers['content-type']==='application/octet-stream'&&
      /^\/api\/projects\/[\w-]{1,100}\/delivery\/dds$/.test(url.pathname);
    const compositionUpload=req.method==='POST'&&req.headers['content-type']==='application/zip'&&
      /^\/api\/projects\/[\w-]{1,100}\/composition$/.test(url.pathname);
    const trackUpload=req.method==='POST'&&req.headers['content-type']==='application/octet-stream'&&
      /^\/api\/projects\/[\w-]{1,100}\/soundtrack\/[0-9a-f]{64}$/.test(url.pathname);
    if(!ddsUpload&&!compositionUpload&&!fleetUpload&&!trackUpload&&['POST','PUT','PATCH','DELETE'].includes(req.method)&&!String(req.headers['content-type']).startsWith('application/json')){send(res,415,{error:'写操作需要JSON'});return;}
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
         parts.slice(1).every(p=>/^[\w.-]+$/.test(p))&&
         (/\.(woff2?|txt|json)$/.test(parts[2])||Object.values(textFonts).some(font=>font.paths.includes(parts.join('/'))))){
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
        const entry=path.join(ROOT,'node_modules',parts[1],'build','index.module.js');
        if(parts[1]==='three-mesh-bvh'&&url.searchParams.has('worker'))sendWorkerBVH(res,entry);
        else file(res,entry);
        return;
      }
      if(url.pathname==='/'){
        const page='/paint.html';
        if(!url.searchParams.has('project')){
          const seed=fs.existsSync(path.join(projectDir(nativeDemoProjectId),'project.json'))?nativeDemoProjectId:null;
          if(seed)url.searchParams.set('starter',seed);
        }
        res.writeHead(302,{Location:page+url.search});res.end();return;
      }
      const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
      if(!/^[\w.-]+$/.test(name)){send(res,404,{error:'页面不存在'});return;}
      const pluginAsset=await extensions.moduleFile(name);
      if(pluginAsset){
        res.writeHead(200,{'Content-Type':mime(name),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        res.end(pluginAsset);return;
      }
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
    if(parts[1]==='storage'&&parts.length===2&&['GET','POST'].includes(req.method)){
      if(req.method==='POST'){
        if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)||
           req.headers['x-arachne-panel']!=='storage'){
          send(res,403,{error:'请从工作台的存储管理安排清理'});return;
        }
        if((await body(req,128))?.action!=='schedule'){send(res,400,{error:'无效的清理请求'});return;}
        send(res,200,await maintenance.schedule());return;
      }
      send(res,200,await maintenance.report());return;
    }
    if(parts[1]==='texture-cache'&&parts.length===2&&['GET','POST'].includes(req.method)){
      if(req.method==='POST'&&![local,`http://localhost:${PORT}`].includes(req.headers.origin)){
        send(res,403,{error:'请从当前工作台清理缓存'});return;
      }
      if(req.method==='POST')req.resume();
      send(res,200,await textureCacheStats(req.method==='POST'));return;
    }
    if(parts[1]==='desktop-activity'&&parts.length===2&&req.method==='GET'){
      const state=importingFiles||importingPaintArchive?'saving':hasPendingJobs()?'jobs':'ready';
      send(res,200,{state});return;
    }
    if(parts[1]==='welcome-cover'&&parts.length===2){
      // The cover belongs to the local profile, never a project or portable settings.
      const target=path.join(DATA,'welcome-cover.json');
      const valid=value=>value==='default'||value==='m01'||(typeof value==='string'&&
        value.length<=1024*1024&&/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(value));
      if(req.method==='GET'){
        let cover='default';
        try{
          const value=JSON.parse(await fs.promises.readFile(target,'utf8'));
          if(valid(value))cover=value;
        }catch(e){if(e.code!=='ENOENT')console.warn('无法读取启动图，使用默认海报');}
        send(res,200,{cover});return;
      }
      if(req.method==='POST'&&[local,`http://localhost:${PORT}`].includes(req.headers.origin)){
        const {cover}=await body(req,1024*1024+128);
        if(!valid(cover)){send(res,400,{error:'启动图格式无效'});return;}
        atomic(target,cover);
        send(res,200,{saved:true});return;
      }
      send(res,403,{error:'请在本机工作台设置启动图'});return;
    }
    if(parts[1]==='resource-device'&&parts.length===2&&req.method==='GET'){
      send(res,200,await resourceDevice());return;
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
      const result=JSON.parse(await runMaterialCommandAsync(['material-command',DATA,workspaceRoot,input.project],input.request));
      if(result.Err){const e=result.Err;send(res,e.code==='not_found'?404:['conflict','unsaved_draft'].includes(e.code)?409:422,e);}
      else{
        if(input.request.action==='projects'){
          result.Ok.workbench={service:local,serviceVersion:APP_VERSION,packageVersion:PACKAGE_VERSION};
          for(const row of result.Ok.projects)row.subscribers=followStatus(row.id).subscribers;
        }
        if(result.Ok.changed)result.Ok.follow=announceMaterialEdit(result.Ok);
        send(res,200,result.Ok);
      }
      return;
    }
    if(parts[1]!=='projects'){send(res,404,{error:'接口不存在'});return;}
    if(parts.length===2){
      if(req.method==='GET'){
        const manage=url.searchParams.get('manage')==='1';
        const records=list({withSizes:manage});
        if(manage)for(const row of records)row.open=followStatus(row.id).subscribers>0;
        send(res,200,records);
      }
      else if(req.method==='POST'){const b=await body(req);if(b.workflowType!==PAINT)throw Error('请选择涂装工程');const doc=await createPaint(b);send(res,201,doc);}
      else send(res,405,{error:'方法不支持'});return;
    }
    const id=parts[2],action=parts[3],operation=parts[4];
    if(req.method==='GET'&&action==='paint'&&operation==='board-archive'&&parts.length===6){
      const {takeOutput}=await import('./extension-output.mjs');
      await takeOutput(parts[5],res,id);return;
    }
    if(action==='manage'&&parts.length===4&&req.method==='POST'){
      if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)||req.headers['content-type']!=='application/json'){
        send(res,403,{error:'请通过本机工作台或 CLI 管理工程'});return;
      }
      const input=await body(req,4096);
      if(!['rename','recycle','reveal'].includes(input?.action)||!/^[\w-]{1,100}$/.test(id))throw Error('无效的工程操作');
      if(input.action==='reveal'){
        manageProject(id,{action:'inspect'});
        await revealProjectDirectory(projectDir(id));
        send(res,200,{id});return;
      }
      // Recheck live owners after reading the request. No await between this check and publication.
      if(followStatus(id).subscribers||hasPendingJobs()&&listJobs(id).some(job=>['queued','running'].includes(job.status))){
        send(res,409,{error:'工程正在使用，请先关闭对应窗口或等待任务完成'});return;
      }
      const result=manageProject(id,input);
      lastCliEdit.delete(id);
      send(res,200,result);return;
    }
    if(action==='agent'){await agent.handle(req,res,url,id,parts.slice(4));return;}
    if(action==='delivery'&&(parts.length===4||ddsUpload||fleetUpload||(parts.length===5&&operation==='plan'))&&req.method==='POST'){
      if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)||req.headers['x-arachne-panel']!=='wt-skin'){
        send(res,403,{error:'请在本机战雷涂装面板交付'});return;
      }
      if(!extensions.enabled('wt-skin'))throw Error('请先启用战雷涂装导出插件');
      if(operation==='plan'){
        const {revision,skin}=await body(req,1024*1024);
        const doc=read(id);
        if(doc.revision!==revision)throw Error('工程修订已变化');
        const {planSkin}=await import('./delivery-service.mjs');
        const plan=await planSkin(doc,skin,extensions.enabled('wt-protect'),await textureSetInventory(doc));
        if(currentProjectRevision(id)!==revision)throw Error('工程修订已变化');
        send(res,200,plan);return;
      }
      if(fleetUpload){
        const revision=currentProjectRevision(id);
        if(String(revision)!==url.searchParams.get('revision'))throw Error('工程已变化，请重新打开');
        const {deliverFromPanel}=await import('./delivery-service.mjs');
        await deliverFromPanel({id,data:DATA,revision,upload:req,res});return;
      }
      if(ddsUpload){
        const doc=read(id);
        if(String(doc.revision)!==url.searchParams.get('revision'))throw Error('工程已变化，请重新导出');
        const {inspectDDS}=await import('./delivery-service.mjs');
        const result=await inspectDDS(req,url.searchParams,doc);
        if(currentProjectRevision(id)!==doc.revision)throw Error('工程已变化，请重新导出');
        send(res,200,result);return;
      }
      const {revision,preset,scan}=await body(req,1024*1024);
      if(currentProjectRevision(id)!==revision){send(res,409,{error:'工程修订已变化'});return;}
      const {deliverFromPanel}=await import('./delivery-service.mjs');
      await deliverFromPanel({id,data:DATA,revision,preset,scan:scan===true,res});return;
    }
    if(action==='soundtrack'&&parts.length===5){
      const {storeTrack,trackFile}=await import('./animation-audio-storage.mjs');
      if(req.method==='GET'){
        file(res,trackFile(id,operation));return;
      }
      if(!trackUpload||![local,`http://localhost:${PORT}`].includes(req.headers.origin)){
        send(res,403,{error:'请在本机动画工作区添加音频'});return;
      }
      send(res,201,await storeTrack(req,id,operation,url.searchParams.get('revision')));return;
    }
    if(action==='composition'){
      if(req.method!=='GET'&&!extensions.enabled('video'))throw Error('请先启用视频剪辑插件，原有合成仍会保留');
      const {compositionFile,saveComposition}=await import('./composition-storage.mjs');
      if(req.method==='GET'&&parts.length===5){
        file(res,compositionFile(id,operation));return;
      }
      const mode=parts.length===5&&req.headers['content-type']?.startsWith('application/json')&&(operation==='shots'||operation==='patch')?operation:null;
      if(req.method==='POST'&&(parts.length===4||mode)&&/^\d+$/.test(url.searchParams.get('revision'))){
        const revision=Number(url.searchParams.get('revision'));
        const result=await saveComposition(req,id,revision,body,mode??'full');
        notifyCli(req,id,'composition',{revision},result);
        send(res,200,result);return;
      }
      send(res,400,{error:'动画合成请求无效'});return;
    }
    if(action==='ui'&&parts.length===5){
      const {uiChannel}=await import('./ui-channel.mjs');
      await uiChannel({req,res,id,operation,body,send});return;
    }
    if(req.method==='POST'&&action==='part-edit'&&parts.length===4){
      const request=await body(req);
      const doc=read(id);
      if(request.ifRevision!==undefined&&request.ifRevision!==doc.revision){
        send(res,409,{error:'工程修订已变化'});return;
      }
      delete request.ifRevision;
      let follow;
      const edited=await editRegisteredParts(doc,request,result=>{
        follow=notifyCli(req,id,'part',{...request,revision:doc.revision},result);
      });
      if(follow)edited.follow=follow;
      send(res,200,edited);return;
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
      const listener={project:id,res};cliListeners.add(listener);
      res.on('close',()=>cliListeners.delete(listener));
      const last=lastCliEdit.get(id),seen=Number(req.headers['last-event-id']??url.searchParams.get('since'));
      if(last&&last.revision>seen)res.write(last.event);
      return;
    }
    if(req.method==='GET'&&action==='paint'&&parts.length===4){sendPaintSnapshot(req,res,id,url);return;}
    if(req.method==='GET'&&action==='jobs'&&parts.length===5&&url.searchParams.has('waitMs')){
      currentProjectRevision(id);
      const job=await waitForJob(id,parts[4],url.searchParams.get('waitMs'),res);
      if(!res.destroyed)send(res,200,job);
      return;
    }
    if(req.method==='GET'&&action==='jobs'&&parts.length===6&&parts[5]==='preview'){
      serveRenderPreview(req,res,id,parts[4]);return;
    }
    if(req.method==='GET'&&action==='jobs'&&parts.length===6&&parts[5]==='usage'){
      res.setHeader('Cache-Control','no-store');
      send(res,200,jobUsage(id,parts[4]));return;
    }
    // A POST may wait for its body while another request edits this project.
    // Read the revision once the body is available.
    const paintWrite=action==='paint'&&req.method==='POST';
    const paintInput=paintWrite?await body(req,operation==='assets'||operation==='photo-poster'?64*1024*1024+65536:undefined):undefined;
    // Cancelling an owned job must not depend on reading or flushing a draft.
    if(paintWrite&&parts.length===5){
      if(operation==='render-compose'){
        await (await import('./render-compositor.mjs')).compose(id,paintInput,res);
        return;
      }
      if(operation==='cancel'||operation==='render-cancel'){
        if(operation==='render-cancel'&&getJob(id,paintInput.jobId).type!=='paint-render')throw Error('只能取消出图任务');
        send(res,200,await cancel(id,paintInput.jobId));return;
      }
      if(operation==='cancel-waiting'){
        send(res,200,cancelWaiting(id,paintInput.jobIds));return;
      }
      if(operation==='task-retry'){
        const previous=getJob(id,paintInput.jobId);
        if(!['paint-preview','paint-draft','paint-backup'].includes(previous.type))throw Error('仅支持重试预览或工程副本');
        if(previous.revision!==currentProjectRevision(id))throw Object.assign(Error('工程已修改，请重新生成'),{status:409});
        send(res,202,retryJob(id,previous.id,paintInput.requestId,null,previous.type));return;
      }
    }
    if(action==='paint'&&operation==='recovery'&&parts.length===5){
      const dir=projectDir(id);
      if(req.method==='GET'){
        const draft=fs.statSync(path.join(dir,'project-draft.json'),{throwIfNoEntry:false});
        let edits=[];
        try{edits=editVersions(id);}
        catch{/* The regular draft and formal copies can still be recovered. */}
        send(res,200,{draft:draft?.mtimeMs??null,versions:copies(dir),edits});return;
      }
      if(!paintWrite||![local,`http://localhost:${PORT}`].includes(req.headers.origin)){
        send(res,403,{error:'请在本机工作台恢复工程'});return;
      }
      const version=paintInput?.version;
      if(version==='draft'&&!fs.lstatSync(path.join(dir,'project-draft.json'),{throwIfNoEntry:false})?.isFile())
        throw Error('恢复草稿已不存在');
      const snapshot=version==='draft'||version==='current'?read(id):
        typeof version==='string'&&/\.(pending|saved)$/.test(version)?recoverEditVersion(id,version):recoverySnapshot(dir,id,version);
      const restored=await recoverProjectCopy(id,snapshot,paintInput);
      send(res,paintInput.checkModel===true?200:201,restored);return;
    }
    if(paintWrite&&operation==='flush-draft'&&parts.length===5){
      flushProject(id);
      send(res,200,{revision:currentProjectRevision(id)});return;
    }
    if(action==='paint'&&operation==='save-checkpoint'&&parts.length===5){
      if(req.method==='GET'){
        const checkpoint=readProjectCheckpoint(id);
        if(url.searchParams.has('opening')){
          try{checkpoint.interrupted=editVersions(id).find(key=>key.endsWith('.pending'));}
          catch{/* A damaged backup directory must not prevent opening the project. */}
        }
        send(res,200,checkpoint);
      }
      else if(paintWrite)send(res,200,saveProjectCheckpoint(id,paintInput?.revision,paintInput?.name));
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
      const mode=url.searchParams.get('receipt');
      const before=mode==='drawing'?readPreviewProject(id,{cachedOnly:true})?.document:null;
      const result=travel(id,head.value,operation,paintInput.steps,mode==='1');
      notifyCli(req,id,operation,paintInput,result);
      send(res,200,before&&drawingReceipt(before,result,blockDigest)||result);return;
    }
    const livePreview=paintWrite&&(operation==='scene-state'||operation==='texture-export'||operation==='image-live'||operation==='live'||operation==='draw-preview'||operation==='uv-panels');
    const passiveView=req.method==='GET'&&(action==='viewport'||action==='jobs'||(action==='paint'&&operation==='scene-summary'));
    // Scene patches replace a whole field in a new snapshot. Both the input
    // and the response are borrowed read-only until serialized below.
    const scenePatch=paintWrite&&operation==='commands'&&parts.length===5&&
      Array.isArray(paintInput?.operations)&&paintInput.operations.length===1&&
      ['animationPatch','environmentPatch'].includes(paintInput.operations[0]?.op);
    const view=livePreview||passiveView||scenePatch?readPreviewProject(id):null;
    const version=livePreview?view.version:paintWrite&&deferredPaintReplies.has(operation)?projectFileVersion(id):null;
    const doc=view?.document??read(id);
    if(action==='paint'&&doc.workflowType===PAINT){
      if(paintWrite&&operation==='scene-state'&&parts.length===5){
        send(res,200,sceneState(doc,paintInput));return;
      }
      if(req.method==='GET'&&operation==='scene-summary'&&parts.length===5){
        send(res,200,sceneSummary(doc,url.searchParams));return;
      }
      if(req.method==='GET'&&operation==='guide'&&parts.length===6&&['silhouette','receiver','protected'].includes(parts[5])){
        const source=doc.source.format==='glb'?(await prepareModelGeometry({...doc,modeling:undefined},{frozen:true})).source:doc.source;
        file(res,path.join(source.bundle,'top',parts[5]+'.png'));return;
      }
      if(req.method==='GET'&&operation==='fonts'&&parts.length===6){
        file(res,await paintFontFile(doc,parts[5]));return;
      }
      if(req.method==='GET'&&operation==='clone-preview'&&parts.length===6){
        // A captured source is registered in the manifest only on the first stroke.
        file(res,imageSnapshotPath(doc,parts[5],'仿制源'));return;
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
        const preview=await assetPreview(assetId,path.join(projectDir(id),'assets',a.file),
          url.searchParams.get('channels'),Number(url.searchParams.get('edge')));
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':preview.length,'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'});
        res.end(preview);return;
      }
      if(req.method==='GET'&&operation==='history-usage'){send(res,200,await historySnapshotUsage(id));return;}
      if(req.method==='GET'&&operation==='texture-sets'&&parts.length===5){send(res,200,await textureSetInventory(doc));return;}
      if(req.method==='GET'&&operation==='studio'){
        const result=await studioInfo(doc);
        result.follow=followStatus(id);
        send(res,200,result);return;
      }
      if(req.method==='GET'&&operation==='render-objects'){send(res,200,await renderSceneObjects(doc));return;}
      if(req.method==='GET'&&operation==='model-state'){send(res,200,await modelGeometryStatus(doc));return;}
      if(req.method==='GET'&&operation==='model-log'){file(res,modelGeometryLog(doc,url.searchParams.get('binding')));return;}
      if(req.method==='GET'&&operation==='uv-layout'){
        const controller=new AbortController();
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        try{
          const material=url.searchParams.get('textureSet')??undefined;
          // UV editing also lists original GLB slots before their first painted layer.
          const unpainted=material&&material!==doc.source.material&&doc.source.format==='glb'&&
            !Object.hasOwn(doc.paint.textureSets??{},material)&&Object.hasOwn((await renderSceneObjects(doc)).textureSlots,material);
          const scoped=unpainted?{...doc,textureSetName:material,source:{...doc.source,material}}:textureSetDocument(doc,material);
          const geometry=await prepareModelGeometry(scoped,{signal:controller.signal});
          if(res.destroyed||controller.signal.aborted)return;
          const png=await liveUvGuide(geometry.source,{signal:controller.signal});
          if(res.destroyed||controller.signal.aborted)return;
          res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','X-UV-Sha256':doc.source.uvSha256||''});
          res.end(png);return;
        }finally{res.off('close',disconnect);}
      }
      if(req.method!=='POST'){send(res,405,{error:'方法不支持'});return;}
      const b=paintInput;
      if(operation==='photo-poster'&&parts.length===5){
        const check=()=>{
          if(res.destroyed||!extensions.enabled('photo-studio'))throw Error('摄影棚已关闭');
        };
        check();
        send(res,201,await savePosterDocument(doc,b,check));return;
      }
      if(operation==='texture-export'&&parts.length===5){
        await exportChannel(doc,b,res,()=>paintRevisionMatches(doc,version));return;
      }
      if(operation==='working-color-space'&&parts.length===5){
        send(res,200,upgradeProjectImageColors(id));return;
      }
      if(operation==='source-mark'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const result=await placeSourceMark(doc,b,{signal:controller.signal});
        if(!res.destroyed)send(res,200,result);return;
      }
      if(operation==='uv-panels'&&parts.length===5){
        const result=await measurePanels(doc,b);
        if(res.destroyed)return;
        if(!paintRevisionMatches(doc,version)){send(res,409,{error:'测量期间工程修订已变化'});return;}
        send(res,200,result);return;
      }
      if(operation==='draw-preview'){
        const pixels=await previewDrawing(doc,b);
        if(res.destroyed)return;
        if(!paintRevisionMatches(doc,version)){send(res,409,{error:'试绘期间工程修订已变化'});return;}
        res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});
        res.end(pixels);return;
      }
      if(operation==='studio'){
        const result=await studioPlan(doc,b);
        if(result.committed)result.follow=notifyCli(req,id,'commands',b,result,doc.source.material);
        send(res,200,result);return;
      }
      if(operation==='commands'){
        const result=await runPaintCommands(doc,b,{deferred:true,receipt:url.searchParams.get('receipt')==='1',readOnlyScene:scenePatch});
        res.setHeader('X-Arachne-Draft',draftStatus(id));
        notifyCli(req,id,'commands',b,result,doc.source.material);
        if(url.searchParams.get('receipt')==='drawing'&&b.revision===doc.revision&&
            b.operations?.length&&b.operations.every(op=>op.op==='image')){
          const receipt=drawingReceipt(doc,result,blockDigest);
          if(receipt){send(res,200,receipt);return;}
        }
        if(scenePatch&&b.operations[0].op==='animationPatch'&&b.strokeRequestId===undefined&&
            url.searchParams.get('receipt')==='animation'){
          const receipt=trackReceipt(doc,result,b.operations[0].patch,isDeepStrictEqual);
          if(receipt){send(res,200,receipt);return;}
        }
        if(scenePatch&&b.operations[0].op==='environmentPatch'&&b.strokeRequestId===undefined&&
            url.searchParams.get('receipt')==='environment'&&result.revision===doc.revision+1&&
            typeof doc.paint.renderLighting?.world?.hdr==='string'&&
            result.paint.renderLighting?.world?.hdr===doc.paint.renderLighting.world.hdr){
          send(res,200,{id,revision:result.revision,updated:result.updated,
            retainedPanorama:true,lighting:lightingFields(result.paint.renderLighting,true)});
          return;
        }
        send(res,200,result);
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
      if(operation==='render-to-image'&&parts.length===5){
        const controller=new AbortController();
        res.once('close',()=>{if(!res.writableEnded)controller.abort();});
        const result=await openRenderedFrame(doc,b,getJob(id,b.jobId),jobDir(id,b.jobId),controller.signal);
        if(res.destroyed)return;
        const {document,documentId,layerId,baseLayerId,asset}=result;
        send(res,201,url.searchParams.get('receipt')==='1'?
          {project:id,revision:document.revision,document:documentId,layer:baseLayerId??layerId,asset:asset.id,passes:result.passes}:result);
        return;
      }
      if(operation==='image-index'&&parts.length===5){
        const {drawingIndex}=await import('./drawing-commands.mjs');
        send(res,200,drawingIndex(doc,b));
        return;
      }
      if(operation==='image-vector'&&parts.length===5){
        const {drawingPlan}=await import('./drawing-commands.mjs');
        const controller=new AbortController();
        res.once('close',()=>{if(!res.writableEnded)controller.abort();});
        const {operations,...output}=await drawingPlan(doc,b,local,controller.signal);
        controller.signal.throwIfAborted();
        let revision=doc.revision;
        if(operations){
          const input={revision,operations};
          const saved=await runPaintCommands(doc,input,{deferred:true,receipt:true});
          notifyCli(req,id,'commands',input,saved,doc.source.material);
          revision=saved.revision;
        }
        send(res,200,{project:id,revision,...output});
        return;
      }
      if(operation==='image-users'&&parts.length===5){
        send(res,200,drawingUsage(doc,b.documentId));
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
      if(operation==='board-archive'){
        const {exportBoardArchive}=await import('./drawing-board-archive.mjs');
        await exportBoardArchive(doc,b,res,()=>paintRevisionMatches(doc,version));return;
      }
      if(deferredPaintReplies.has(operation)){
        if(b.revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const controller=new AbortController(),signal=controller.signal;
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        const scratch=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-image-output-'));
        try{
          const input=operation==='image-layered-export'?await exportLayeredImage(doc,b,{scratch,signal}):
            operation==='image-export'?await imageExportInput(doc,b,{scratch,signal}):imageClipboardInput(doc,b);
          const target=path.join(scratch,'output');
          let size;
          if(operation==='image-layered-export'){
            size=(await fs.promises.stat(target)).size;
          }else if(input.exportExr){
            await livePaint({...input,exportExrFile:target},{signal});
            size=(await fs.promises.stat(target)).size;
          }else size=await livePaint(input,{signal,outputFile:target});
          if(res.destroyed)return;
          if(!paintRevisionMatches(doc,version)){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          const type=operation==='image-layered-export'?input.type:input.exportExr?'image/x-exr':input.imageProof?.point?'application/octet-stream':
            input.imageTiff?'image/tiff':'image/png';
          res.writeHead(200,{'Content-Type':type,'Content-Length':size,'Cache-Control':'no-store',
            ...(input.layeredSpace&&{'X-Paint-Color-Space':input.layeredSpace}),
            ...(input.keptPlaced&&{'X-Paint-Kept-Placed':String(input.keptPlaced)}),
            'X-Paint-Resolution':String(input.liveResolution),'X-Paint-Revision':String(b.revision)});
          await pipeline(fs.createReadStream(target),res,{signal});
        }finally{
          res.off('close',disconnect);
          await fs.promises.rm(scratch,{recursive:true,force:true});
        }
        return;
      }
      if(operation==='image-live'){
        const inputFor=b.nativeRegion!==undefined?imageNativeRegionInput:b.moveTiles===undefined?imageDocumentInput:imageMoveTilesInput;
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
        if(input?.imageNativeRegion){
          const [,,width,height]=input.imageNativeRegion;
          if(pixels[0]!==78||pixels.length!==1+width*height*4){
            res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;
          }
          res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store',
            'X-Paint-Revision':String(b.revision),'X-Paint-Native-Region':input.imageNativeRegion.join(',')});
          res.end(pixels.subarray(1));return;
        }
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
        // The first projected decal needs a UV hit test before the first
        // layer exists. A hit test never needs the material maps or a commit.
        let scoped;
        if(b.pickUv&&typeof b.textureSet==='string'&&doc.source.format==='glb'&&b.textureSet!==doc.source.material&&
           !Object.hasOwn(doc.paint.textureSets??{},b.textureSet)&&Object.hasOwn((await renderSceneObjects(doc)).textureSlots,b.textureSet)){
          scoped={...doc,source:{...doc.source,material:b.textureSet}};
        }
        await using base=b.tileBase===true&&!b.pickUv?await tileBasePreview(doc,b):null;
        scoped??=base?.view??textureSetDocument(doc,b.textureSet);
        const textDraft=b.textDraft!==undefined;
        if(textDraft&&(b.operation||b.operations||b.pickUv||b.rawLayer||![256,512].includes(b.resolution)))throw Error('文字材质草稿参数无效');
        const input=textDraft?null:livePaintInput(scoped,b);
        if(base&&input)Object.assign(input.assets,base.assets);
        const controller=new AbortController();
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        try{
          if(res.destroyed)return;
          const resolution=textDraft?b.resolution:input.liveResolution;
          const acceptsGzip=/(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding']||'');
          const gzip=resolution===4096&&acceptsGzip;
          const thumbnail=resolution===256&&(b.rawLayer||b.inspectMask)&&!b.pickUv;
          let cache,detail;
          const options={signal:controller.signal,gzip,tileBase:b.tileBase===true,onCache:value=>{cache=value;}};
          if(gzip&&b.materialDelta===true){
            options.detailBase=b.detailBase;
            options.sparseMaterial=b.sparseMaterial===true;
            options.xorMaterial=b.xorMaterial===true;
            options.retainedDetail=b.retainedDetail;
            options.onDetail=value=>{detail=value;};
          }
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
          if(input?.materialPlan?.glassIndexPass)pixels=glassIndexPixels(pixels,resolution);
          if(thumbnail&&acceptsGzip){
            pixels=await compressThumbnail(pixels,{level:1});
            if(res.destroyed)return;
            if(!paintRevisionMatches(doc,version)){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          }
          const headers={'Content-Type':'application/octet-stream','Cache-Control':'no-store',
            'X-Paint-Resolution':String(resolution),'X-Paint-Revision':String(b.revision)};
          if(resolution===4096||thumbnail)headers.Vary='Accept-Encoding';
          if(detail?.token)headers['X-Paint-Detail-Key']=detail.token;
          if(detail?.reuse){
            headers['X-Paint-Material-Window']='reuse';
            headers['X-Paint-Cache']='hit';
            res.writeHead(200,headers);res.end();return;
          }
          if(detail?.patch)headers['X-Paint-Material-Window']=detail.patch.xor?'AX01':detail.patch.window?.join(',')??'AP01';
          if(cache){
            headers['X-Paint-Cache']=cache;
            headers['X-Paint-Frame-Bytes']=String(pixels.readUInt32LE(pixels.length-4));
          }
          if(gzip||thumbnail&&acceptsGzip)headers['Content-Encoding']='gzip';
          res.writeHead(200,headers);res.end(pixels);return;
        }finally{res.off('close',disconnect);}
      }
      if(b.revision!==doc.revision){send(res,409,{error:'工程修订已变化',currentRevision:doc.revision});return;}
      flushProject(id);
      if(operation==='library-import'){
        const result=await withSlotAssets(doc,b,(_,write)=>personalLibrary.importResource({
          projectId:id,projectRevision:b.revision,revision:b.libraryRevision,id:b.id,placement:b.placement,maskTarget:b.maskTarget,write
        }));
        send(res,200,result);return;
      }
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
        const folder=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-model-glb-'));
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
      if(operation==='mesh-edit'&&parts.length===5){
        const result=await editProjectMesh(doc,b);
        if(b.preview&&b.previewEncoding==='binary32'&&Array.isArray(result.parts))return sendMeshPreview(res,result);
        const follow=notifyCli(req,id,'mesh',b,result);
        if(follow)result.follow=follow;
        send(res,200,result);return;
      }
      if(operation==='assets')send(res,201,b.openWorkingSpace!==undefined?await openDocumentPhoto(doc,b):b.inputFormat?await importDocumentPhoto(doc,b):await importPaint(doc,b));
      else if(operation==='fonts'&&parts.length===5)send(res,201,await importPaintFont(doc,b));
      else if(operation==='text'){
        const result=await savePaintText(doc,b);
        notifyCli(req,id,'text',b,result,doc.source.material);
        send(res,201,url.searchParams.get('receipt')==='1'
          ?{revision:result.document.revision,layerId:result.layerId}:result);
      }
      else if(operation==='preview'||operation==='draft')send(res,202,submit(id,operation==='draft'?'paint-draft':'paint-preview',b.revision,b.requestId));
      else if(operation==='project-links')send(res,200,await (await import('./project-links.mjs')).projectLinks(doc,b));
      else if(operation==='save-copy')send(res,201,await savePaintCopy(doc,b));
      else if(operation==='backup')send(res,202,submit(id,'paint-backup',b.revision,b.requestId));
      else if(operation==='render'){
        const settings=resolvePaintRenderSettings(doc.paint,b);
        send(res,202,submit(id,'paint-render',b.revision,b.requestId,null,null,{settings,nativeTrace:b.nativeTrace===true}));
      }
      else if(operation==='render-layers')send(res,202,{jobs:submitViewLayers(doc,b)});
      else if(operation==='render-batch')send(res,202,{jobs:submitRenderBatch(doc,b)});
      else if(operation==='render-retry')send(res,202,retryJob(id,b.jobId,b.requestId,null,'paint-render'));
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
const updateTimer=updates.auto?setInterval(()=>updates.auto().catch(e=>console.error(e.message)),3600000).unref():null;
if(updateTimer)setTimeout(()=>updates.auto().catch(e=>console.error(e.message)),12000).unref();
let stopping=false;
enableRenderReuse();
async function shutdown(code=0){
  if(stopping)return;
  stopping=true;clearInterval(updateTimer);updates.stop?.();
  extensions.stop();
  await plugins.stop().catch(error=>console.error('插件任务关闭失败',error.message));
  await startupComposition?.input.close().catch(()=>{});
  agent.stop();
  server.close();meshMapQueue.close();meshMapShutdown.abort();
  stopLivePaint();stopViewport();stopModelGeometry();stopMeshWorker();
  try{flushAllProjects();}
  catch(error){console.error('退出前写入工程恢复草稿失败',error);code=1;}
  await stopRenderReuse();
  try{await stop();}
  catch(error){console.error('无法清理工作台后台任务',error);code=1;}
  finally{
    await maintenance.stop();
    await closeScratch().catch(e=>console.warn('临时文件将在下次启动时重试清理',e.code));
    stopProjectStorage();await releaseProfile();process.exit(code);
  }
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
