import fs from 'node:fs';
import {promisify} from 'node:util';
import {inflate} from 'node:zlib';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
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

function lineWorker(executable,args,{result,fail},encode,decode,env=process.env){
  const child=spawn(executable,args,{cwd:ROOT,stdio:['pipe','pipe','inherit'],windowsHide:true,env});
  createInterface({input:child.stdout}).on('line',line=>{
    try{
      const {id,error,...value}=JSON.parse(line);
      if(error)result(id,null,Error(error));
      else result(id,decode(value),null);
    }catch(error){fail(error);}
  });
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.on('close',()=>fail(Error('实时处理进程已退出')));
  return {request(id,config){child.stdin.write(JSON.stringify({id,...encode(config)})+'\n');},stop(){child.kill();}};
}
function start(handlers){
  const child=spawn(process.env.ARACHNE_PYTHON||'python',['-X','utf8',path.join(ROOT,'paint_worker.py'),'--interactive'],{
    cwd:ROOT,stdio:['pipe','pipe','inherit'],windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1'}
  });
  let requestId=null;
  const consume=readPreviewReplies((id,kind,bytes)=>{
    if(id!==requestId)throw Error('实时预览进程返回了未请求的数据');
    requestId=null;
    if(kind===1)handlers.result(id,null,Error(bytes.toString('utf8')||'实时合成失败'));
    else handlers.result(id,{bytes,deflated:kind===2},null);
  });
  child.stdout.on('data',chunk=>{
    try{consume(chunk);}
    catch(error){handlers.fail(error);}
  });
  child.on('error',handlers.fail);
  child.stdin.on('error',handlers.fail);
  child.on('close',()=>handlers.fail(Error('实时处理进程已退出')));
  return {request(id,config){requestId=id;child.stdin.write(JSON.stringify({id,config})+'\n');},stop(){child.kill();}};
}
const fastQueue=createPaintLiveQueue(start);
// Canvas hit tests are user input. Keep thumbnail and brush preview bursts
// from dropping a click when the preview queue is full.
const layoutQueue=createPaintLiveQueue(start);
const uvPickQueue=createPaintLiveQueue(handlers=>lineWorker(paintToolsExecutable(),['uv-pick'],handlers,
  ({source,bindingFingerprint,pickUv})=>({
    source:{cacheRun:source.cacheRun,material:source.material,uvSha256:source.uvSha256,bindingFingerprint},
    uv:pickUv
  }),({code})=>{
    if(!Number.isInteger(code)||code<0||code>3)throw Error('原 UV 拾取进程返回了无效状态');
    return Buffer.from([code]);
  }));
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
const selectionPreviewQueue=createPaintLiveQueue(({result})=>{
  let child;
  async function render(config){
    const task=run(paintToolsExecutable(),['image-selection-preview'],
      {cwd:ROOT,encoding:'buffer',windowsHide:true,maxBuffer:8*1024*1024});
    child=task.child;
    const input=child.stdin?pipeline(Readable.from([JSON.stringify(config)]),child.stdin):Promise.resolve();
    const [processResult,sent]=await Promise.allSettled([task,input]);
    if(processResult.status==='rejected'){
      const error=processResult.reason;
      throw Error(error.stderr?.toString().trim()||'无法生成选区预览',{cause:error});
    }
    if(sent.status==='rejected')throw Error('无法提交选区预览',{cause:sent.reason});
    return processResult.value.stdout;
  }
  return {
    request(id,config){render(config).then(bytes=>result(id,bytes),error=>result(id,null,error));},
    stop(){child?.kill();}
  };
});

export function liveUvGuide(source,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  checkSourceFiles(source);
  return uvGuideQueue.submit(source,options);
}

export function livePaint(config,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  if(!config.imageDocumentId)checkSourceFiles(config.source);
  if(config.pickUv)return uvPickQueue.submit(config,options);
  if(config.embeddedAssets)config={...config,assets:{...config.embeddedAssets,...config.assets}};
  for(const [id,file] of Object.entries(config.assets))checkFile(file,id);
  if(config.selectionPreview)return selectionPreviewQueue.submit({...config.selectionPreview,assets:config.assets},options);
  if(config.liveResolution===4096)return livePaintDetail(config,options);
  const queue=config.imageLayoutProbe?layoutQueue:fastQueue;
  return queue.submit(config,options).then(({bytes,deflated})=>
    deflated?expandWindow(bytes,{maxOutputLength:previewReplyLimit}):bytes);
}

export function stopLivePaint(){
  stopLivePaintDetails();
  fastQueue.stop();
  layoutQueue.stop();
  uvGuideQueue.stop();
  uvPickQueue.stop();
  selectionPreviewQueue.stop();
}
