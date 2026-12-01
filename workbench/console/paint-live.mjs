import fs from 'node:fs';
import {promisify} from 'node:util';
import {inflate} from 'node:zlib';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {ROOT,hash} from './store.mjs';
import {livePaintDetail,stopLivePaintDetails} from './paint-live-detail.mjs';
import {createPaintLiveQueue,paintAbortError} from './paint-live-queue.mjs';
import {previewReplyLimit,readPreviewReplies} from './paint-live-reply.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

const expandWindow=promisify(inflate);
const run=promisify(execFile);
const verified=new Map();

function checkFile(file,expected){
  const stat=fs.statSync(file);
  const key=`${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${expected}`;
  if(verified.get(file)===key)return;
  if(hash(file)!==expected)throw Error('实时制作输入指纹变化：'+path.basename(file));
  if(verified.size>=512)verified.clear();
  verified.set(file,key);
}

function checkSourceFiles(source){
  for(const [file,digest] of Object.entries(source.files))checkFile(file,digest);
}

function startPreviewWorker(executable,args,handlers){
  const consume=readPreviewReplies((id,kind,bytes)=>{
    if(kind===1){
      const message=bytes.toString('utf8');
      const missing=message.startsWith('ENOENT\0');
      const error=Error((missing?message.slice(7):message)||'实时合成失败');
      if(missing)error.code='ENOENT';
      handlers.result(id,null,error);
    }else handlers.result(id,{bytes,deflated:kind===2},null);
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
  return {request(id,config){consume.expect(id);child.stdin.write(JSON.stringify({id,checkedConfig:config})+'\n');},
    stop(){consume.close();child.kill();}};
}
const fastQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['material-preview-worker'],handlers));
// Canvas hit tests are user input. Keep thumbnail and brush preview bursts
// from dropping a click when the preview queue is full.
const layoutQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers));
const uvPickQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['uv-pick'],handlers));
const uvGuideQueue=createPaintLiveQueue(({result})=>{
  let controller;
  return {
    request(id,source){
      controller=new AbortController();
      const args=['uv-guide',source.cacheRun,source.material];
      if(source.uvSha256!==undefined)args.push(source.uvSha256);
      run(paintToolsExecutable(),args,{signal:controller.signal,encoding:'buffer',windowsHide:true,maxBuffer:5*1024*1024})
        .then(({stdout})=>result(id,stdout),error=>result(id,null,error));
    },
    stop(){controller?.abort();}
  };
});
const selectionPreviewQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers));
const drawingPreviewQueue=createPaintLiveQueue(handlers=>
  startPreviewWorker(paintToolsExecutable(),['image-preview-worker'],handlers));
const previewBytes=({bytes,deflated})=>
  deflated?expandWindow(bytes,{maxOutputLength:previewReplyLimit}):bytes;

export function liveUvGuide(source,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  checkSourceFiles(source);
  return uvGuideQueue.submit(source,options);
}

export function livePaint(config,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  if(config.pickUv){
    const {source:{cacheRun,material,uvSha256,files},bindingFingerprint,pickUv:uv}=config;
    return uvPickQueue.submit({source:{cacheRun,material,uvSha256,files,bindingFingerprint},uv},options)
      .then(({bytes})=>bytes);
  }
  if(config.embeddedAssets)config={...config,assets:{...config.embeddedAssets,...config.assets}};
  if(config.selectionPreview)return selectionPreviewQueue.submit({
    command:'image-selection-preview',input:{...config.selectionPreview,assets:config.assets}
  },options).then(({bytes})=>bytes);
  if(config.imageEdgeView)return selectionPreviewQueue.submit({command:'image-preview',input:config},options).then(({bytes})=>bytes);
  if(config.liveResolution===4096){
    if(!config.imageDocumentId)checkSourceFiles(config.source);
    for(const [id,file] of Object.entries(config.assets))checkFile(file,id);
    return livePaintDetail(config,options);
  }
  if(config.imageDocumentId){
    const command=config.imageMoveTiles?'image-move-tiles':'image-preview';
    const queue=config.imageLayoutProbe?layoutQueue:drawingPreviewQueue;
    return queue.submit({command,input:config},options).then(previewBytes);
  }
  return fastQueue.submit(config,options).then(previewBytes);
}

export function stopLivePaint(){
  stopLivePaintDetails();
  fastQueue.stop();
  layoutQueue.stop();
  uvGuideQueue.stop();
  uvPickQueue.stop();
  selectionPreviewQueue.stop();
  drawingPreviewQueue.stop();
}
