import {promisify} from 'node:util';
import {inflate} from 'node:zlib';
import {spawn} from 'node:child_process';
import {ROOT,DATA} from './store.mjs';
import {readMachinePolicy,managedDirectory} from './studio-storage.mjs';
import {previewBudget} from './resource-device.mjs';
import {textureDisk} from './texture-disk-cache.mjs';
import {livePaintDetail,stopLivePaintDetails} from './paint-live-detail.mjs';
import {createDetailCache} from './paint-detail-cache.mjs';
import {createPreviewPaths} from './paint-live-paths.mjs';
import {createPaintLiveQueue,paintAbortError} from './paint-live-queue.mjs';
import {previewReplyLimit,readPreviewReplies} from './paint-live-reply.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {livePreviewRoute} from './project-transaction.mjs';

const expandWindow=promisify(inflate);
let policy=readMachinePolicy(DATA);
const initialBudget=previewBudget(policy);
if(initialBudget.threads){
  const external=Number(process.env.ARACHNE_BAKE_THREADS);
  if(!(external>0&&external<=initialBudget.threads))process.env.ARACHNE_BAKE_THREADS=String(initialBudget.threads);
}
const disk=textureDisk(managedDirectory(DATA,policy.cache,'preview'),(policy.diskMiB??1024)*1024**2,DATA);
// Both caches share the user's memory budget. Reserve drawing memory
// only when a preview can reuse tiles or decoded source images.
let drawingActive=false,drawingLimit=0,drawingBytes=0;
async function readDrawingCache(limit){
  const {bytes}=await drawingPreviewQueue.submit({command:'image-cache',tileCacheBytes:limit});
  drawingBytes=Number(bytes.toString());
}
function updateMemoryLimit(){
  const bytes=previewBudget(policy).ramMiB*1024**2,previous=drawingLimit;
  drawingLimit=drawingActive?Math.min(32*1024**2,Math.floor(bytes/4)):0;
  detailCache.setLimit(bytes-drawingLimit);
  // A busy queue also picks up the new limit at dispatch, before rendering.
  if(drawingActive&&drawingLimit<previous&&!drawingPreviewQueue.pending)
    readDrawingCache(drawingLimit).catch(()=>{drawingBytes=0;});
}
export function applyPreviewBudget(){
  policy=readMachinePolicy(DATA);
  updateMemoryLimit();
  return disk.setLimit((policy.diskMiB??1024)*1024**2);
}
const detailCache=createDetailCache({disk,maxBytes:initialBudget.ramMiB*1024**2});
setInterval(()=>{
  if(policy.budgetMode!=='fixed')updateMemoryLimit();
},10000).unref();
export async function textureCacheStats(clear=false){
  if(clear){
    if(drawingActive){
      // Queue the flush before yielding. New window requests may immediately
      // re-activate the cache and must then reserve their own budget again.
      drawingActive=false;
      updateMemoryLimit();
      await readDrawingCache(0);
    }
    detailCache.clear();
    await disk.clear();
  }else if(drawingActive&&!drawingPreviewQueue.pending){
    await readDrawingCache(drawingLimit);
  }
  const stats=detailCache.stats();
  return {...stats,ram:stats.ram+drawingBytes};
}

function startPreviewWorker(executable,args,handlers,paths){
  const consume=readPreviewReplies((id,kind,bytes)=>{
    if(kind===1){
      const message=bytes.toString('utf8');
      const retry=paths?.reply(message);
      if(retry)return send(id,retry);
      const missing=message.startsWith('ENOENT\0');
      const error=Error((missing?message.slice(7):message)||'实时合成失败');
      if(missing)error.code='ENOENT';
      handlers.result(id,null,error);
    }else{
      paths?.reply();
      handlers.result(id,{bytes,deflated:kind===2},null);
    }
  },{matchRequests:true});
  const child=spawn(executable,args,{
    cwd:ROOT,stdio:['pipe','pipe','inherit'],windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1'}
  });
  child.stdout.on('data',chunk=>{
    try{consume(chunk);}
    catch(error){handlers.fail(error);}
  });
  child.on('error',handlers.fail);
  child.stdin.on('error',handlers.fail);
  child.on('close',()=>{consume.close();handlers.fail(Error('实时处理进程已退出'));});
  function send(id,checkedConfig){
    consume.expect(id);
    child.stdin.write(JSON.stringify({id,checkedConfig})+'\n');
  }
  return {request(id,config){send(id,paths?paths.prepare(config):config);},
    stop(){consume.close();child.kill();}};
}
const fastQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['material-preview-worker'],handlers));
// Repeated UVs can take longer than an interactive preview during delivery.
// Keep that work off the viewport queue, with the same deadline as 4K detail.
const exportQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['material-preview-worker'],handlers),{timeout:120000});
// Canvas hit tests are user input. Keep thumbnail and brush preview bursts
// from dropping a click when the preview queue is full.
const layoutQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers));
const uvPickQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['uv-pick'],handlers));
const startInputWorker=handlers=>startPreviewWorker(paintToolsExecutable(),['live-input-worker'],handlers);
const uvGuideQueue=createPaintLiveQueue(startInputWorker);
const detailInputsQueue=createPaintLiveQueue(startInputWorker,{timeout:120000});
const selectionPreviewQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers));
const drawingPreviewQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers,createPreviewPaths()));
const previewBytes=({bytes,deflated})=>
  deflated?expandWindow(bytes,{maxOutputLength:previewReplyLimit}):bytes;

export function liveUvGuide({cacheRun,material,uvSha256,files},options={}){
  return uvGuideQueue.submit({source:{files},uvGuide:{cacheRun,material,uvSha256}},options)
    .then(({bytes})=>bytes);
}

// A checked GLB preview can sample the original triangles directly. The
// compositor alone decides whether the stack needs a mesh or projection.
export async function tryCoveragePreview(doc,input,options){
  // The primary 4K surface also supplies guides and picking. Secondary
  // texture sets can produce their own detail frames without that cache.
  if(!input||input.pickUv||(input.liveResolution===4096&&!doc.textureSetName)||
      doc.source.format!=='glb'||doc.source.preservedSurface||doc.modeling||
      doc.paint.surfaceBindings||input.paint.uvTransfers?.length||input.paint.imageDocuments)return null;
  try{
    return await livePaint({...input,directCoverage:true},options);
  }catch(error){
    if(error.message==='ARACHNE_NEED_SURFACE')return null;
    throw error;
  }
}

export function livePaint(config,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  const route=livePreviewRoute(config);
  if(route==='pick'){
    const {source:{cacheRun,material,uvSha256,files},bindingFingerprint,pickUv:uv}=config;
    return uvPickQueue.submit({source:{cacheRun,material,uvSha256,files,bindingFingerprint},uv},options)
      .then(({bytes})=>bytes);
  }
  if(config.embeddedAssets)config={...config,assets:{...config.embeddedAssets,...config.assets}};
  if(route==='selection')return selectionPreviewQueue.submit({
    command:'image-selection-preview',input:{...config.selectionPreview,assets:config.assets}
  },options).then(({bytes})=>bytes);
  if(route==='edge')return selectionPreviewQueue.submit({command:'image-preview',input:config},options).then(({bytes})=>bytes);
  if(route==='detail'){
    const files=config.imageDocumentId?undefined:config.source?.files,assets=config.assets;
    const hasInputs=Object.keys(files??{}).length||Object.keys(assets??{}).length;
    const verifyInputs=hasInputs?signal=>detailInputsQueue.submit({source:{files},assets},{signal}):undefined;
    const detailOptions={...options,verifyInputs};
    if(options.gzip&&config.liveFormat==='pbr8'&&config.liveResolution===4096&&!config.imageDocumentId)
      return detailCache.read(config,detailOptions,livePaintDetail);
    return livePaintDetail(config,detailOptions);
  }
  if(route==='material'){
    const queue=options.tileBase&&config.liveResolution===2048?exportQueue:fastQueue;
    return queue.submit(config,options).then(previewBytes);
  }
  const command=route==='tiles'||route==='layout-tiles'?'image-move-tiles':'image-preview';
  const queue=route==='layout'||route==='layout-tiles'?layoutQueue:drawingPreviewQueue;
  if(queue===drawingPreviewQueue&&!drawingActive&&
    (config.imageWindow||config.imageNativeRegion||config.imageBrushTile||
      config.paint?.imageDocuments?.[config.imageDocumentId]?.layers?.some(
        layer=>layer.kind==='image'&&layer.visible!==false&&layer.asset&&!layer.warp))){
    drawingActive=true;
    updateMemoryLimit();
  }
  return queue.submit({command,input:config,get tileCacheBytes(){
    return queue===drawingPreviewQueue?drawingLimit:0;
  }},options).then(previewBytes);
}

export function stopLivePaint(){
  drawingActive=false;
  drawingBytes=0;
  updateMemoryLimit();
  detailCache.clear();
  stopLivePaintDetails();
  fastQueue.stop();
  exportQueue.stop();
  layoutQueue.stop();
  uvGuideQueue.stop();
  detailInputsQueue.stop();
  uvPickQueue.stop();
  selectionPreviewQueue.stop();
  drawingPreviewQueue.stop();
}
