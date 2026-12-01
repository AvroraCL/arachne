import {installedProfileCatalog} from './installed-color-profiles.mjs';
import {createGeometryQueue} from './geometry-queue.mjs';
import {readDesktopWorkspace,writeDesktopWorkspace} from './desktop-workspaces.mjs';
import {readDesktopSettings,writeDesktopSettings} from './desktop-settings.mjs';
import {importGlbProject,importGltfProject,importObjProject,updateProjectGlb} from './model-registration.mjs';
import {createPersonalLibrary} from './personal-library-store.mjs';
import {APP_VERSION,PACKAGE_VERSION} from './public/app-version.mjs';
import {saveProjectModel,preparePaintGeometry,prepareModelGeometry,modelGeometryStatus,modelGeometryLog,stopModelGeometry} from './project-model.mjs';
import {prepareTextureSetMaps,textureSetDocument,placeSourceMark,PAINT,createPaint,savePaintCopy,editPaint,importPaint,openDocumentPhoto,importDocumentPhoto,importPaintMaps,meshMapOperation,livePaintInput,savePaintText,previewImageText,importPaintFont,paintFontFile,restorePaint,imageDocumentInput,imageMoveTilesInput,imageEdgeViewInput,imageClipboardInput,imageExportInput,imageLayoutProbeInput,bakeImageLayers,captureImageCloneSource,sampleImageSelection,checkPaintPreview,validateProjectPaint,writeModelGlb} from './paint.mjs';
import {livePaint,liveUvGuide,stopLivePaint} from './paint-live.mjs';
import {assetPreview} from './asset-preview.mjs';
import {cyclesDevices,stopCyclesDeviceProbe} from './blender-runtime.mjs';
import {resolvePaintRenderSettings} from './cycles-options.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {cyclesViewRequest,renderCyclesView,stopPaintCyclesView} from './paint-cycles-view.mjs';
import {cyclesSessionFrame,interactiveCyclesAvailable,stopCyclesSessions,updateCyclesSession} from './paint-cycles-session.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pipeline} from 'node:stream/promises';
import crypto from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {gzip} from 'node:zlib';
import {Readable} from 'node:stream';
import {promisify} from 'node:util';
const compressLive=promisify(gzip);
import {ROOT,DATA,list,read,commit,travel,projectHistory,projectDir,projectFileVersion} from './store.mjs';
import {setBaseUrl,getJob,listJobs,jobUpdates,hasPendingJobs,submit,submitRenderBatch,retryJob,cancel,jobDir,mime,recover,stop,paintExportTypes,readJobLog} from './jobs.mjs';
import {workspaceRoot} from './workspace-paths.mjs';
import {demoProjectId,nativeDemoProjectId} from './demo-source.mjs';
import {migrateBlendProject,hasBlendMigrations,stopBlendMigrations} from './blend-migration.mjs';
import {viewportManifest,startViewport,viewportFile,viewportTopology,viewportTopologyFile,stopViewport} from './viewport.mjs';
import {acquireServiceProfile} from './service-owner.mjs';

const meshMapQueue=createGeometryQueue(),meshMapShutdown=new AbortController();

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
// Cache response metadata only. Active jobs and atomic project writes invalidate it.
const paintSnapshots=new Map();
function sendPaintSnapshot(req,res,id,url){
  const known=url.searchParams.get('knownRevision');
  const version=known===null?null:projectFileVersion(id);
  const cached=version?paintSnapshots.get(id):null;
  const sameDocument=!!cached&&cached.version===version&&cached.revision===known;
  const jobsVersion=jobUpdates(),clientTag=req.headers['if-none-match'];
  if(sameDocument&&cached.jobsVersion===jobsVersion&&clientTag===cached.tag){
    res.writeHead(304,{'ETag':cached.tag,'Cache-Control':'no-store'});res.end();return;
  }
  const doc=sameDocument?null:read(id);
  if(doc&&doc.workflowType!==PAINT){send(res,404,{error:'接口不存在'});return;}
  const jobs=listJobs(id);
  if(known===null){send(res,200,{document:doc,jobs});return;}
  const revision=doc?String(doc.revision):cached.revision;
  const tag='"'+crypto.createHash('sha256').update(JSON.stringify([id,revision,jobs])).digest('hex')+'"';
  if(version){
    paintSnapshots.delete(id);
    paintSnapshots.set(id,{version,revision,tag,jobsVersion});
    if(paintSnapshots.size>32)paintSnapshots.delete(paintSnapshots.keys().next().value);
  }
  const headers={'ETag':tag,'Cache-Control':'no-store'};
  if(known===revision&&clientTag===tag){res.writeHead(304,headers);res.end();return;}
  send(res,200,{document:known===revision?null:doc,jobs},headers);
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
let importingPaintArchive=false;
async function receivePaintArchive(req){
  if(Number(req.headers['content-length'])>maxPaintArchive)
    throw Object.assign(Error('涂装交付包不能超过 1 GiB'),{status:413});
  if(importingPaintArchive)throw Object.assign(Error('已有涂装交付包正在导入'),{status:429});
  importingPaintArchive=true;
  let scratch;
  try{
    scratch=await fs.promises.mkdtemp(path.join(DATA,'.paint-import-'));
    const archive=path.join(scratch,'delivery.zip'),upload=await fs.promises.open(archive,'wx');
    try{
      let size=0;
      for await(const part of req.iterator({destroyOnReturn:false})){
        size+=part.length;
        if(size>maxPaintArchive)throw Object.assign(Error('涂装交付包不能超过 1 GiB'),{status:413});
        await upload.writeFile(part);
      }
    }finally{await upload.close();}
    return await restorePaint(archive,scratch);
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingPaintArchive=false;}
  }
}
let importingFiles=false;
const maxModel=128*1024*1024;
async function withFileImport(req,limit,message,receive){
  if(Number(req.headers['content-length'])>limit)throw Object.assign(Error(message),{status:413});
  if(importingFiles)throw Object.assign(Error('已有模型或贴图正在导入'),{status:429});
  importingFiles=true;
  let scratch;
  async function* parts(){
    let size=0;
    for await(const part of req.iterator({destroyOnReturn:false})){
      size+=part.length;
      if(size>limit)throw Object.assign(Error(message),{status:413});
      yield part;
    }
  }
  try{
    scratch=await fs.promises.mkdtemp(path.join(DATA,'.file-import-'));
    return await receive(scratch,parts());
  }finally{
    try{if(scratch)await fs.promises.rm(scratch,{recursive:true,force:true});}
    finally{importingFiles=false;}
  }
}
async function readMultipart(req,parts,sizeError,formatError){
  const response=new Response(Readable.toWeb(Readable.from(parts)),{headers:{'Content-Type':req.headers['content-type']}});
  try{return await response.formData();}
  catch(error){
    if(error.status===413||error.cause?.status===413)throw Object.assign(Error(sizeError),{status:413});
    throw Error(formatError);
  }
}
function receiveGlb(req,register){
  return withFileImport(req,maxModel,'GLB 不能超过 128 MiB',async(scratch,parts)=>{
    const input=path.join(scratch,'incoming.glb'),upload=await fs.promises.open(input,'wx');
    try{
      for await(const part of parts)await upload.writeFile(part);
    }finally{await upload.close();}
    return register(input,scratch);
  });
}
function receiveModelFiles(req,format,name,material,upAxis,preserveTextures){
  const label=format==='obj'?'OBJ':'glTF';
  const message=label+' 和配套文件合计不能超过 128 MiB';
  return withFileImport(req,maxModel+64*1024,message,async(scratch,parts)=>{
    const form=await readMultipart(req,parts,message,label+' 上传数据不完整，请重新选择文件');
    const models=form.getAll('model'),model=models[0],files=form.getAll('attachment');
    const sidecars=format==='obj'?/\.(?:mtl|png|jpe?g|webp)$/i:/\.(?:bin|png|jpe?g|webp)$/i;
    if(models.length!==1||!(model instanceof File)||!model.name.toLowerCase().endsWith('.'+format))throw Error('请选择一个 '+label+' 模型');
    if(files.length>24||files.some(file=>!(file instanceof File)||!sidecars.test(file.name)||file.name.length>250))
      throw Error('最多选择 24 个 '+(format==='obj'?'MTL':'BIN')+'、PNG、JPEG 或 WebP 配套文件');
    if(files.reduce((size,file)=>size+file.size,model.size)>maxModel)
      throw Object.assign(Error(message),{status:413});
    if(format==='obj'){
      const seen=new Set();
      for(const {name} of files){
        const key=name.normalize('NFC').toLowerCase();
        if(seen.has(key))throw Error('配套文件中有重名项：'+name);
        seen.add(key);
      }
    }
    const attachments=files.map((file,index)=>({name:file.name,path:path.join(scratch,'attachment-'+index)}));
    const input=path.join(scratch,'incoming.'+format);
    await fs.promises.writeFile(input,model.stream(),{flag:'wx'});
    for(const [index,file] of files.entries())await fs.promises.writeFile(attachments[index].path,file.stream(),{flag:'wx'});
    return format==='gltf'?importGltfProject(input,scratch,name,{material,attachments,preserveTextures})
      :importObjProject(input,scratch,name,{material,attachments,upAxis,preserveTextures});
  });
}
function receiveMaterialFiles(req,id,revision){
  const sizeError='整批材质贴图不能超过 128 MiB';
  return withFileImport(req,maxModel+64*1024,sizeError,async(scratch,parts)=>{
    const doc=read(id);
    if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
    if(doc.revision!==revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
    const form=await readMultipart(req,parts,sizeError,'贴图上传数据不完整，请重新选择文件');
    const images=form.getAll('image');
    if(!images.length||images.length>16||images.some(file=>!(file instanceof File)||!file.size||
      file.name.length>250||!/\.(png|jpe?g|webp|tga)$/i.test(file.name)))
      throw Error('请选择 1–16 张 PNG、JPEG、WebP 或 TGA 贴图');
    if(images.reduce((bytes,file)=>bytes+file.size,0)>maxModel||images.some(file=>file.size>96*1024*1024))
      throw Object.assign(Error('单张源贴图不能超过 96 MiB，'+sizeError),{status:413});
    const files=[];
    for(const [index,file] of images.entries()){
      const source=path.join(scratch,'source-'+index),destination=path.join(scratch,'map-'+index+'.png');
      await fs.promises.writeFile(source,file.stream(),{flag:'wx'});
      files.push({name:file.name,source,destination});
    }
    return importPaintMaps(doc,revision,files,scratch);
  });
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
      const doc=read(modelUpdate[1]);
      send(res,200,await receiveGlb(req,(input,scratch)=>updateProjectGlb(doc,Number(revision),input,scratch)));return;
    }
    if(req.method==='POST'&&['/api/projects/model-import','/api/projects/gltf-import'].includes(url.pathname)){
      const binary=url.pathname==='/api/projects/model-import';
      if(binary?req.headers['content-type']!=='model/gltf-binary':!String(req.headers['content-type']).startsWith('multipart/form-data;')){
        send(res,415,{error:binary?'请选择 GLB 模型':'请选择 glTF 及配套文件'});return;
      }
      const name=url.searchParams.get('name')?.trim()||'导入模型 · PBR 涂装';
      if(name.length>100)throw Error('工程名称不能超过 100 字');
      const chosen=url.searchParams.get('material');
      const material=chosen===null?undefined:chosen==='default'?'default':Number(chosen);
      if(chosen!==null&&material!=='default'&&(!/^(0|[1-9]\d*)$/.test(chosen)||!Number.isSafeInteger(material)))
        throw Error('glTF 材质编号无效');
      const textures=url.searchParams.get('textures')??'preserve';
      if(!['preserve','blank'].includes(textures))throw Error('请选择有效的源贴图导入方式');
      const preserve=textures==='preserve';
      const project=binary
        ?await receiveGlb(req,(input,scratch)=>importGlbProject(input,scratch,name,material,{preserveTextures:preserve}))
        :await receiveModelFiles(req,'gltf',name,material,undefined,preserve);
      send(res,201,project);return;
    }
    if(req.method==='POST'&&url.pathname==='/api/projects/obj-import'){
      if(!String(req.headers['content-type']).startsWith('multipart/form-data;')){
        send(res,415,{error:'请选择 OBJ 及配套文件'});return;
      }
      const name=url.searchParams.get('name')?.trim()||'导入模型 · PBR 涂装';
      if(name.length>100)throw Error('工程名称不能超过 100 字');
      const material=url.searchParams.get('material')??undefined;
      if(material!==undefined&&(!material.trim()||material.length>250))throw Error('OBJ 材质名称无效');
      const upAxis=url.searchParams.get('up')??'y',textures=url.searchParams.get('textures')??'preserve';
      if(!['y','z'].includes(upAxis)||!['preserve','blank'].includes(textures))throw Error('请选择有效的 OBJ 导入设置');
      send(res,201,await receiveModelFiles(req,'obj',name,material,upAxis,textures==='preserve'));return;
    }
    if(req.method==='POST'&&url.pathname==='/api/projects/paint-import'){
      if(req.headers['content-type']!=='application/zip'){send(res,415,{error:'请选择涂装交付 ZIP'});return;}
      send(res,201,await receivePaintArchive(req));return;
    }
    const materialUpload=req.method==='POST'&&/^\/api\/projects\/([\w-]{1,100})\/paint\/material-maps$/.exec(url.pathname);
    if(materialUpload){
      if(!String(req.headers['content-type']).startsWith('multipart/form-data;')){send(res,415,{error:'请选择材质贴图文件'});return;}
      const value=url.searchParams.get('revision');
      const revision=Number(value);
      if(!/^(0|[1-9]\d*)$/.test(value??'')||!Number.isSafeInteger(revision))throw Error('工程修订无效');
      send(res,201,await receiveMaterialFiles(req,materialUpload[1],revision));return;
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
          const seed=[nativeDemoProjectId,demoProjectId].find(id=>fs.existsSync(path.join(projectDir(id),'project.json')));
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
      const state=importingFiles||importingPaintArchive?'saving':hasPendingJobs()||hasBlendMigrations()?'jobs':'ready';
      send(res,200,{state});return;
    }
    if(parts[1]==='desktop-settings'&&parts.length===2){
      if(req.method==='GET'){send(res,200,readDesktopSettings());return;}
      if(req.method==='POST'){
        if(![local,`http://localhost:${PORT}`].includes(req.headers.origin)){
          send(res,403,{error:'请在本机工作台保存设置'});return;
        }
        send(res,200,writeDesktopSettings(await body(req,32768)));return;
      }
      send(res,405,{error:'方法不支持'});return;
    }
    if(parts[1]==='desktop-layout'&&parts.length===2){
      if(req.method==='GET'){send(res,200,readDesktopWorkspace());return;}
      if(req.method==='POST'){send(res,200,writeDesktopWorkspace(await body(req,12*1024*1024)));return;}
      send(res,405,{error:'方法不支持'});return;
    }
    if(parts[1]==='personal-library'){
      if(req.method==='GET'&&parts.length===2){send(res,200,personalLibrary.read());return;}
      if(req.method==='GET'&&parts.length===5&&parts[3]==='assets'){file(res,personalLibrary.assetFile(parts[2],parts[4]));return;}
      if(req.method==='POST'&&parts.length===3&&['save','rename','update','remove'].includes(parts[2])){send(res,200,personalLibrary[parts[2]](await body(req)));return;}
      send(res,404,{error:'个人库操作不存在'});return;
    }
    if(parts[1]==='health'){send(res,200,{ok:true,version:APP_VERSION,packageVersion:PACKAGE_VERSION,product:'Arachne',localOnly:true,interactiveCycles:interactiveCyclesAvailable,...(process.env.ARACHNE_BUILD_ID?{buildId:process.env.ARACHNE_BUILD_ID}:{})});return;}
    if(parts[1]==='cycles-devices'&&parts.length===2&&req.method==='GET'){send(res,200,await cyclesDevices({refresh:url.searchParams.get('refresh')==='1'}));return;}
    if(parts[1]!=='projects'){send(res,404,{error:'接口不存在'});return;}
    if(parts.length===2){
      if(req.method==='GET')send(res,200,list());
      else if(req.method==='POST'){const b=await body(req);if(b.workflowType!==PAINT)throw Error('请选择涂装工程');const doc=await createPaint(b);send(res,201,doc);}
      else send(res,405,{error:'方法不支持'});return;
    }
    const id=parts[2],action=parts[3];
    if(req.method==='GET'&&action==='paint'&&parts.length===4){sendPaintSnapshot(req,res,id,url);return;}
    let doc=read(id);
    if(parts.length===3&&req.method==='GET'){send(res,200,doc);return;}
    if(action==='paint'&&doc.workflowType===PAINT){
      const operation=parts[4];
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
      if(req.method==='GET'&&operation==='render-session'){
        const controller=new AbortController();
        const disconnect=()=>controller.abort();
        res.on('close',disconnect);
        try{
          const frame=await cyclesSessionFrame(id,url.searchParams.get('token'),Number(url.searchParams.get('after'))||0,controller.signal);
          if(res.destroyed)return;
          const headers={'Cache-Control':'no-store'};
          if(!frame){res.writeHead(204,headers);res.end();return;}
          res.writeHead(200,{...headers,'Content-Type':'image/png','Content-Length':frame.image.length,
            'X-Cycles-Sequence':String(frame.sequence),'X-Cycles-Frame':String(frame.number),'X-Cycles-Session':frame.session,
            'X-Cycles-Revision':String(frame.revision),'X-Cycles-Device':frame.device,
            'X-Cycles-Map-Resolution':String(frame.mapResolution),'X-Cycles-Sha256':frame.sha256});
          res.end(frame.image);
        }finally{res.off('close',disconnect);}
        return;
      }
      if(req.method==='GET'&&operation==='history'){send(res,200,projectHistory(id));return;}
      if(req.method==='GET'&&operation==='render-objects'){send(res,200,renderSceneObjects(doc));return;}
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
      // Opening a photo can carry both a 24 MiB original and a 24 MiB source ICC in base64.
      const b=await body(req,operation==='assets'?64*1024*1024+65536:undefined);
      doc=read(id);
      if(operation==='source-mark'){
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        const result=await placeSourceMark(doc,b,{signal:controller.signal});
        if(!res.destroyed)send(res,200,result);return;
      }
      if(operation==='commands'){
        const changesRenderVisibility=b.revision===doc.revision&&Array.isArray(b.operations)&&b.operations.length<=128&&b.operations.some(op=>op?.op==='renderVisibility');
        const sourceVisibility=changesRenderVisibility?(renderSceneObjects(doc)).visibility:undefined;
        const seeds=await prepareTextureSetMaps(doc,b);
        try{send(res,200,editPaint(changesRenderVisibility||seeds?read(id):doc,b,sourceVisibility,seeds));}
        finally{if(seeds)await fs.promises.rm(seeds.folder,{recursive:true,force:true});}
        return;
      }
      if(operation==='render-session'){
        updateCyclesSession(doc,b,()=>listJobs(id));send(res,202,{accepted:true});return;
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
      if(['image-live','image-clipboard','image-export'].includes(operation)){
        const inputFor={'image-live':b.moveTiles===undefined?imageDocumentInput:imageMoveTilesInput,
          'image-clipboard':imageClipboardInput,'image-export':imageExportInput}[operation];
        if(b.revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const textDraft=operation==='image-live'&&b.textDraft!==undefined;
        const input=textDraft?null:inputFor(doc,b);
        const controller=new AbortController();
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        if(input?.exportExr){
          const scratch=await fs.promises.mkdtemp(path.join(os.tmpdir(),'arachne-image-exr-'));
          const target=path.join(scratch,'output.exr');
          try{
            await livePaint({...input,exportExrFile:target},{signal:controller.signal});
            if(res.destroyed)return;
            if(read(id).revision!==b.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
            const {size}=await fs.promises.stat(target);
            res.writeHead(200,{'Content-Type':'image/x-exr','Content-Length':size,'Cache-Control':'no-store','X-Paint-Revision':String(b.revision)});
            await pipeline(fs.createReadStream(target),res,{signal:controller.signal});
          }finally{await fs.promises.rm(scratch,{recursive:true,force:true});}
          return;
        }
        const pixels=textDraft?await previewImageText(doc,b,{signal:controller.signal}):await livePaint(input,{signal:controller.signal});
        if(res.destroyed)return;
        if(read(id).revision!==b.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
        const window=input?.imageWindow&&pixels.length===input.imageWindow[2]**2*4+1&&pixels[0]===87?input.imageWindow:null;
        res.writeHead(200,{'Content-Type':input?.imageHueSample?'application/json':operation==='image-live'||input?.imageProof?.point?'application/octet-stream':input?.imageTiff?'image/tiff':'image/png','Cache-Control':'no-store',
          'X-Paint-Resolution':String(input?.liveResolution??b.resolution),'X-Paint-Revision':String(b.revision),
          ...(input?.imageBrushTile?{'X-Paint-Brush-Tile':'1'}:{}),
          ...((input?.imageBrushTile||input?.imageMoveTiles)&&pixels.length?{'Content-Encoding':'gzip'}:{}),
          ...(window?{'X-Paint-Window':window.join(',')}:{})});
        res.end(window?pixels.subarray(1):pixels);return;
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
          const prepare=input?.pickUv?prepareModelGeometry:preparePaintGeometry;
          const geometry=await prepare(scoped,{signal:controller.signal});
          if(res.destroyed||controller.signal.aborted)return;
          if(read(id).revision!==b.revision){res.writeHead(204);res.end();return;}
          const geometryInput={source:geometry.source,surfaceSources:geometry.surfaceSources};
          const resolution=textDraft?b.resolution:input.liveResolution;
          let pixels=textDraft?await previewImageText(scoped,{revision:b.revision,documentId:b.documentId,resolution,textDraft:b.textDraft},{
            signal:controller.signal,materialInput:next=>({...livePaintInput(next,b),...geometryInput})
          }):await livePaint({...input,...geometryInput},{signal:controller.signal});
          if(res.destroyed)return;
          if(read(id).revision!==b.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          const headers={'Content-Type':'application/octet-stream','Cache-Control':'no-store',
            'X-Paint-Resolution':String(resolution),'X-Paint-Revision':String(b.revision)};
          if(resolution===4096&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){
            pixels=await compressLive(pixels,{level:1});headers['Content-Encoding']='gzip';headers.Vary='Accept-Encoding';
          }
          if(res.destroyed)return;
          res.writeHead(200,headers);res.end(pixels);return;
        }finally{res.off('close',disconnect);}
      }
      if(b.revision!==doc.revision){send(res,409,{error:'工程修订已变化',currentRevision:doc.revision});return;}
      if(operation==='migrate-glb'){send(res,201,await migrateBlendProject(doc));return;}
      if(operation==='render-view'){
        const request=cyclesViewRequest(b),controller=new AbortController();
        const disconnect=()=>{if(!res.writableEnded)controller.abort();};
        res.on('close',disconnect);
        try{
          if(res.destroyed)return;
          const result=await renderCyclesView(doc,request,{signal:controller.signal,listBakes:()=>listJobs(id)});
          if(res.destroyed)return;
          if(!result||read(id).revision!==doc.revision){res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
          res.writeHead(200,{'Content-Type':'image/png','Content-Length':result.image.length,'Cache-Control':'no-store','X-Cycles-Device':result.device,
            'X-Cycles-Revision':String(doc.revision),'X-Cycles-Map-Resolution':String(result.textureResolution),'X-Cycles-Model':result.model,'X-Cycles-Texture':result.texture,'X-Cycles-Sha256':result.sha256,
            ...(result.material?{'X-Cycles-Material':result.material}:{})});
          res.end(result.image);return;
        }finally{res.off('close',disconnect);}
      }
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
      if(operation==='model'){send(res,200,saveProjectModel(doc,b));return;}
      if(operation==='assets')send(res,201,b.openWorkingSpace!==undefined?await openDocumentPhoto(doc,b):b.inputFormat?await importDocumentPhoto(doc,b):importPaint(doc,b));
      else if(operation==='fonts'&&parts.length===5)send(res,201,await importPaintFont(doc,b));
      else if(operation==='text')send(res,201,await savePaintText(doc,b));
      else if(['undo','redo'].includes(operation))send(res,200,travel(id,b.revision,operation,b.steps));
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
      else if(operation==='render-retry'){
        if(getJob(id,b.jobId).type!=='paint-render')throw Error('只能重试出图任务');
        send(res,202,retryJob(id,b.jobId,b.requestId));
      }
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
      if(parts.length===4&&req.method==='GET'){send(res,200,viewportManifest(doc));return;}
      if(parts.length===4&&req.method==='POST'){await body(req);send(res,202,startViewport(doc));return;}
      if(parts[4]==='topology'&&doc.workflowType===PAINT){
        if(parts.length===5&&req.method==='GET'){send(res,200,viewportTopology(doc));return;}
        if(parts.length===5&&req.method==='POST'){await body(req);send(res,202,viewportTopology(doc,true));return;}
        if(parts.length===6&&parts[5]==='file'&&req.method==='GET'){file(res,viewportTopologyFile(doc));return;}
      }
      if(parts.length===5&&parts[4]==='base'&&req.method==='GET'){file(res,doc.source.baseImage);return;}
      if(parts.length===6&&parts[4]==='files'&&req.method==='GET'){file(res,viewportFile(doc,parts[5],url.searchParams.get('key')));return;}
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
  server.close();meshMapQueue.close();meshMapShutdown.abort();stopCyclesDeviceProbe();
  const previewStop=stopPaintCyclesView(),interactiveStop=stopCyclesSessions();
  stopLivePaint();stopViewport();stopModelGeometry();stopBlendMigrations();
  try{await Promise.all([stop(),previewStop,interactiveStop]);}
  catch(error){console.error('无法清理工作台后台任务',error);code=1;}
  finally{process.exit(code);}
}
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>void shutdown());
if(process.send){
  process.once('disconnect',()=>void shutdown());
  if(!process.connected)void shutdown();
}
