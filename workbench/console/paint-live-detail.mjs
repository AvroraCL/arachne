import {spawn} from 'node:child_process';
import {closeSync,openSync,statSync} from 'node:fs';
import {ROOT} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {documentFrame} from './public/image-document-size.mjs';
import {callProjectKernel,createDetailPreviewReceipt,createPreviewQueueState} from './project-transaction.mjs';

// Full UV surfaces are large. Run one disposable detail compositor at a time;
// interactive strokes keep their own small, persistent worker.
const state=createPreviewQueueState(4),tasks=new Map();
const abortError=()=>Object.assign(Error('4K 实时预览已取消'),{name:'AbortError'});

function settle(task,error,pixels){
  clearTimeout(task.timer);
  task.signal?.removeEventListener('abort',task.abort);
  tasks.delete(task.id);
  task.input=null;
  if(error)task.reject(error);else task.resolve(pixels);
}

function cancel(task,error){
  const action=state.remove(task.id,true);
  if(action==='terminate')task.cancel(error);
  else if(action==='waiting')settle(task,error);
}

function pump(){
  if(!state.ready())return;
  const id=state.take(),generation=state.generation(),task=tasks.get(id);
  const finish=(error,pixels)=>{
    if(!state.complete(generation,id))return;
    settle(task,error,pixels);
    if(!tasks.size)state.reset();
    else pump();
  };
  if(task.verifyInputs){
    const verification=new AbortController();
    task.cancel=error=>{task.error??=error;verification.abort();};
    Promise.resolve().then(()=>task.verifyInputs(verification.signal)).then(()=>{
      if(task.error)finish(task.error);
      else start(task,finish);
    },error=>finish(task.error??error));
  }else start(task,finish);
}

function start(task,finish){
  const {exact,maxBytes,overflow,gzipRawBytes}=task.plan;
  const keepChunks=exact&&task.outputChunks&&!task.outputFile;
  let input,pixels,child,fd;
  try{
    input=JSON.stringify(task.input);
    task.input=null;
    if(task.outputFile)fd=openSync(task.outputFile,'wx');
    else pixels=exact&&!keepChunks?Buffer.allocUnsafe(maxBytes):[];
    child=spawn(task.executable,[task.plan.command,...task.args],
      {cwd:ROOT,stdio:['pipe',fd??'pipe','pipe'],windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1'}});
  }catch(error){finish(error);return;}
  finally{if(fd!==undefined)closeSync(fd);}
  const receipt=createDetailPreviewReceipt(task.plan);
  let log='';
  task.cancel=error=>{task.error??=error;child.kill();};
  task.timer=setTimeout(()=>cancel(task,Error('4K 实时合成超时，请重试')),120000);
  child.stdout?.on('data',chunk=>{
    if(task.error)return;
    const offset=receipt.append(chunk.length);
    if(offset<0){task.cancel(Error(overflow));return;}
    if(exact&&!keepChunks)chunk.copy(pixels,offset);
    else pixels.push(chunk);
  });
  child.stderr.on('data',chunk=>{if(process.env.ARACHNE_GPU_TRACE==='1')process.stderr.write(chunk);log=(log+chunk).slice(-3000);});
  child.on('error',error=>{task.error??=error;});
  child.stdin.on('error',task.cancel);
  child.once('close',code=>{
    let size;
    if(task.outputFile&&code===0&&!task.error){
      try{size=statSync(task.outputFile).size;}
      catch(error){task.error=error;}
    }
    const length=receipt.finish(code===0&&!task.error,size);
    const error=task.error||(length===-1?Error(overflow):length<0?Error(log.trim()||'4K 实时合成失败'):null);
    let result=null;
    if(!error){
      if(task.outputFile)result=length;
      else if(keepChunks)result={chunks:pixels,length};
      else result=exact?pixels:Buffer.concat(pixels,length);
    }
    pixels=null;
    if(!error&&gzipRawBytes){
      const size=length>=18?result.readUInt32LE(length-4):0;
      const sparse=task.plan.sparseMaterial&&size>=8&&size<=8+19*(task.deltaBase?2097152:1048576)&&(size-8)%19===0;
      if(length<18||result.readUInt16LE(0)!==0x8b1f||(!sparse&&(task.deltaBase||size!==gzipRawBytes))){
        finish(Error(overflow));return;
      }
    }
    if(error&&(!task.error||['EPIPE','ECONNRESET'].includes(error.code))&&(task.deltaBase||task.plan.sparseMaterial||task.inputPatch))
      error.materialFallback=true;
    finish(error,result);
  });
  try{
    if(task.deltaBase){
      child.stdin.write(input+'\n');
      child.stdin.end(task.deltaBase);
    }else child.stdin.end(input);
  }
  catch(error){task.cancel(error);}
}

export function livePaintDetail(config,{signal,assetStage,outputFile,verifyInputs,gzip=false,outputChunks=false,deltaBase}={}){
  if(signal?.aborted)return Promise.reject(abortError());
  const id=state.submit();
  if(!id)return Promise.reject(Object.assign(Error('4K 实时合成忙，请重试'),{status:503}));
  let executable,plan,input=config;
  try{
    const selection=config.imageSelectionSample;
    const metadata={image:!!config.imageDocumentId,assetStage:!!assetStage,export:!!(config.exportDocument||config.imageProof),file:!!config.exportExrFile,
      clipboard:!!config.clipboardRegion,png:!!config.imagePng,tiff:!!config.imageTiff,opacity:!!config.imageOpacityPlanes,
      size:config.imageViewSize??[4096,4096],format:config.liveFormat,gzip,profileLength:config.exportProfile?.length??0,
      selection:selection?{source:selection.source,hasLayer:selection.edge?.layerId!==undefined}:null};
    plan=callProjectKernel('preview_detail_call',0,Buffer.from(JSON.stringify(metadata)),bytes=>JSON.parse(bytes));
    if(!plan||gzip&&!plan.gzipRawBytes)throw Error('4K 实时贴图尺寸无效');
    if(config.liveMaskPatch!==undefined||deltaBase)plan.sparseMaterial=true;
    if(config.livePatch){
      const [,,width,height,stride]=config.livePatch.window;
      plan.gzipRawBytes=width*height*stride;
    }
    executable=paintToolsExecutable();
    if(plan.command==='image-selection'||plan.command==='prepare-image-selection'){
      const document=config.paint.imageDocuments[config.imageDocumentId];
      const outputSize=document.width&&document.height?[document.width,document.height]:undefined;
      input={size:config.liveResolution,frame:documentFrame(document),outputSize,assets:config.assets,selection};
    }
  }catch(error){
    state.remove(id,true);
    if(!tasks.size)state.reset();
    return Promise.reject(error);
  }
  return new Promise((resolve,reject)=>{
    const args=assetStage?[assetStage]:plan.gzipRawBytes?['--gzip']:[];
    if(deltaBase)args.push('--xor');
    const task={id,deltaBase,inputPatch:!!config.livePatch,signal,resolve,reject,executable,input,plan,outputFile,outputChunks,verifyInputs,args};
    task.abort=()=>cancel(task,abortError());
    tasks.set(id,task);
    signal?.addEventListener('abort',task.abort,{once:true});
    pump();
  });
}

export function stopLivePaintDetails(){
  const error=abortError();
  let running;
  for(const task of tasks.values()){
    const action=state.remove(task.id,true);
    if(action==='waiting')settle(task,error);
    else if(action==='terminate')running=task;
  }
  running?.cancel(error);
}
