import fs from 'node:fs';
import {promisify} from 'node:util';
import {inflate} from 'node:zlib';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {ROOT,hash} from './store.mjs';
import {livePaintDetail,stopLivePaintDetails} from './paint-live-detail.mjs';
import {createPaintLiveQueue,paintAbortError} from './paint-live-queue.mjs';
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

function start({result,fail}){
  const child=spawn(process.env.ARACHNE_PYTHON||'python',
    ['-X','utf8',path.join(ROOT,'paint_worker.py'),'--interactive'],
    {cwd:ROOT,stdio:['pipe','pipe','inherit'],windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
  createInterface({input:child.stdout}).on('line',line=>{
    try{
      const {id,pixels,deflated,error}=JSON.parse(line);
      result(id,{pixels,deflated},error?Error(error):null);
    }catch(error){fail(error);}
  });
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.on('close',()=>fail(Error('实时合成进程已退出')));
  return {request(id,config){child.stdin.write(JSON.stringify({id,config,compressWindow:true})+'\n');},stop(){child.kill();}};
}
const fastQueue=createPaintLiveQueue(start);
// Canvas hit tests are user input. Keep thumbnail and brush preview bursts
// from dropping a click when the preview queue is full.
const layoutQueue=createPaintLiveQueue(start);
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

export function liveUvGuide(source,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  checkSourceFiles(source);
  return uvGuideQueue.submit(source,options);
}

export function livePaint(config,options={}){
  if(options.signal?.aborted)return Promise.reject(paintAbortError());
  if(!config.imageDocumentId)checkSourceFiles(config.source);
  if(config.embeddedAssets)config={...config,assets:{...config.embeddedAssets,...config.assets}};
  for(const [id,file] of Object.entries(config.assets))checkFile(file,id);
  if(config.liveResolution===4096)return livePaintDetail(config,options);
  const queue=config.imageLayoutProbe?layoutQueue:fastQueue;
  return queue.submit(config,options).then(({pixels,deflated})=>{
    const bytes=Buffer.from(pixels,'base64');
    return deflated?expandWindow(bytes):bytes;
  });
}

export function stopLivePaint(){
  stopLivePaintDetails();
  fastQueue.stop();
  layoutQueue.stop();
  uvGuideQueue.stop();
}
