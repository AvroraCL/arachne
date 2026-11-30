import path from 'node:path';
import {spawn} from 'node:child_process';
import {ROOT} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {documentFrame} from './public/image-document-size.mjs';

// Full UV surfaces are large. Run one disposable detail compositor at a time;
// interactive strokes keep their own small, persistent worker.
const queue=[];
let active=null;
const abortError=()=>Object.assign(Error('4K 实时预览已取消'),{name:'AbortError'});

function pump(){
  if(active||!queue.length)return;
  const task=active=queue.shift();
  const child=task.child=spawn(task.executable,task.args,
    {cwd:ROOT,stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
  const clipboard=!!task.config.clipboardRegion,selection=!!task.config.imageSelectionSample;
  const encoded=clipboard||task.config.imagePng||task.config.imageTiff||selection||task.config.imageOpacityPlanes;
  const [width,height]=task.config.imageViewSize??[4096,4096];
  const profileBytes=Math.ceil((task.config.exportProfile?.data.length??0)*.75);
  const size=task.config.exportExrFile?0:encoded?(clipboard?24:68)*1024*1024+profileBytes:width*height*(task.config.liveFormat==='rgba'?4:task.config.liveFormat==='pbr8'?15:6);
  let pixels=encoded?[]:Buffer.allocUnsafe(size),offset=0,log='';
  const timer=setTimeout(()=>task.cancel(Error('4K 实时合成超时，请重试')),120000);
  task.cancel=error=>{task.error=error;child.kill();};
  child.stdout.on('data',chunk=>{
    if(offset+chunk.length>size){task.cancel(Error(clipboard?'选区 PNG 超过 24 MiB，请缩小选区':'4K 实时贴图尺寸无效'));return;}
    if(encoded)pixels.push(chunk);
    else chunk.copy(pixels,offset);
    offset+=chunk.length;
  });
  child.stderr.on('data',chunk=>{log=(log+chunk).slice(-3000);});
  child.on('error',error=>{task.error=error;});
  child.stdin.on('error',error=>{task.error??=error;child.kill();});
  child.on('close',code=>{
    clearTimeout(timer);task.signal?.removeEventListener('abort',task.abort);
    active=null;
    if(task.error||code!==0||(encoded?offset<(task.config.imageOpacityPlanes?6:selection?8:45):offset!==size))
      task.reject(task.error||Error(log.trim()||'4K 实时合成失败'));
    else task.resolve(encoded?Buffer.concat(pixels,offset):pixels);
    pixels=null;pump();
  });
  child.stdin.end(JSON.stringify(task.input));
}

export function livePaintDetail(config,{signal}={}){
  if(signal?.aborted)return Promise.reject(abortError());
  if(queue.length>=3)return Promise.reject(Object.assign(Error('4K 实时合成忙，请重试'),{status:503}));
  const selection=config.imageSelectionSample;
  const nativeSelection=selection&&(selection.source==='path'||selection.source==='refine'&&selection.edge?.layerId===undefined);
  const nativeExport=config.exportDocument||config.imageProof;
  const nativeDrawing=config.imageDocumentId&&!selection;
  let executable=process.env.ARACHNE_PYTHON||'python';
  let args=['-X','utf8',path.join(ROOT,'paint_worker.py'),'--live-detail'],input=config;
  if(nativeSelection||nativeExport||nativeDrawing){
    try{executable=paintToolsExecutable();}
    catch(error){return Promise.reject(error);}
    args=[nativeExport?'image-export':nativeSelection?'image-selection':'image-preview'];
    if(nativeSelection){
      const document=config.paint.imageDocuments[config.imageDocumentId];
      input={size:config.liveResolution,frame:documentFrame(document),assets:config.assets,selection};
    }
  }
  return new Promise((resolve,reject)=>{
    const task={config,signal,resolve,reject,executable,args,input};
    task.abort=()=>{
      if(active===task)task.cancel(abortError());
      else{
        const index=queue.indexOf(task);if(index>=0)queue.splice(index,1);
        signal?.removeEventListener('abort',task.abort);reject(abortError());
      }
    };
    signal?.addEventListener('abort',task.abort,{once:true});
    queue.push(task);pump();
  });
}

export function stopLivePaintDetails(){
  for(const task of [...queue])task.abort();
  active?.cancel(abortError());
}
