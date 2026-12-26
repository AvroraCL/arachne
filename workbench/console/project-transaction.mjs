import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {constants as buffers} from 'node:buffer';
import {paintToolsExecutable} from './paint-tools.mjs';
import {runStorageViaWorker, stopProjectStorageWorker, startDraftWrite} from './project-storage-worker.mjs';

export {stopProjectStorageWorker as stopProjectStorage};

export const invalidProjectTransaction=()=>Object.assign(Error('工程的待恢复保存记录损坏，原文件已保留'),{status:422,code:'EINVALIDPROJECT'});
let kernel,active,previewChunk;

const view=(address,length)=>Buffer.from(kernel.memory.buffer,address,length);
const file=(address,length)=>path.join(active.folder,view(address,length).toString('utf8'));
function host(operation,missing){
  try{return operation();}
  catch(error){
    if(missing!==undefined&&(error.code==='ENOENT'||error.code==='ENOTDIR'))return missing;
    active.error??=error;
    return -1;
  }
}

const files={
  take_error(address,capacity){
    const error=active.error;
    active.error=null;
    return error?.code?view(address,capacity).write(error.code,'utf8'):0;
  },
  open_read(address,length){return host(()=>fs.openSync(file(address,length),'r'),-2);},
  regular_file_size(address,length){
    return host(()=>{
      const stat=fs.lstatSync(file(address,length));
      return stat.isFile()?stat.size:-3;
    },-2);
  },
  job_file_stamp(address,length,output,capacity){
    return host(()=>{
      const stat=fs.lstatSync(file(address,length),{bigint:true});
      if(!stat.isFile())return 0;
      const {dev,ino,size,mtimeNs,ctimeNs}=stat;
      return view(output,capacity).write(`${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`,'utf8');
    },0);
  },
  file_length(fd){return host(()=>fs.fstatSync(fd).size);},
  file_stamp(address,length,output,capacity){
    return host(()=>{
      const {ino,size,mtimeNs,ctimeNs}=fs.statSync(file(address,length),{bigint:true});
      return view(output,capacity).write(`${ino}:${size}:${mtimeNs}:${ctimeNs}`,'utf8');
    });
  },
  read(fd,address,length,position){return host(()=>fs.readSync(fd,view(address,length),0,length,position<0?null:position));},
  close(fd){host(()=>fs.closeSync(fd));},
  append_file(address,length,data,bytes){
    return host(()=>{fs.appendFileSync(file(address,length),view(data,bytes));return 0;});
  },
  replace_file(address,length,data,bytes){
    return host(()=>{
      const target=file(address,length);
      const stage=fs.mkdtempSync(path.join(active.folder,'.save-'));
      try{
        const temporary=path.join(stage,'document');
        fs.writeFileSync(temporary,view(data,bytes),{flag:'wx'});
        fs.renameSync(temporary,target);
      }finally{
        try{fs.rmSync(stage,{recursive:true,force:true});}
        catch(error){console.warn('无法清理后台任务暂存目录：',error.code);}
      }
      return 0;
    });
  },
};

const preview={
  copy_header(address,start,count){previewChunk.copy(view(address,count),0,start,start+count);}
};

function projectKernel(){
  if(!kernel){
    try{
      const module=new WebAssembly.Module(fs.readFileSync(new URL('./public/project-transaction-kernel.wasm',import.meta.url)));
      const clock={valid_timestamp:(address,length)=>Number(Number.isFinite(Date.parse(view(address,length).toString('utf8'))))};
      const text={compare_local:(a,aLength,b,bLength)=>view(a,aLength).toString('utf8').localeCompare(view(b,bLength).toString('utf8'))};
      const viewport={exists:(address,length)=>fs.existsSync(view(address,length).toString('utf8'))};
      kernel=new WebAssembly.Instance(module,{files,clock,preview,text,viewport}).exports;
    }catch(cause){throw Error('无法加载 Rust 工程保存组件，请重新构建或更新桌面版',{cause});}
  }
  return kernel;
}

export const previewFrameLimit=()=>projectKernel().preview_reply_limit();
const previewRoutes=['pick','selection','edge','detail','material','image','tiles','layout','layout-tiles'];
export function livePreviewRoute(config){
  return previewRoutes[projectKernel().live_preview_route(
    !!config.pickUv,!!config.selectionPreview,!!config.imageEdgeView,config.liveResolution===4096,
    !!config.imageDocumentId,!!config.imageLayoutProbe,!!config.imageMoveTiles)];
}
export function createDetailPreviewReceipt({minBytes,maxBytes}){
  const core=projectKernel(),handle=core.preview_detail_receipt(minBytes,maxBytes);
  return {
    append:count=>core.preview_detail_append(handle,count),
    finish(success,size=-1){
      const length=core.preview_detail_finish(handle,success,size);
      core.preview_detail_receipt_drop(handle);
      return length;
    }
  };
}
const snapshotDocumentStart=Buffer.from('{"document":');
const snapshotJobsStart=Buffer.from(',"jobs":');
const snapshotEnd=Buffer.from('}');

export function projectSnapshot(request,folder,document){
  const input=Buffer.from(JSON.stringify({...request,document:document?.head}));
  const consume=bytes=>{
    const end=4+Buffer.from(bytes.buffer,bytes.byteOffset,4).readUInt32BE(0);
    const {includeDocument,...head}=JSON.parse(bytes.subarray(4,end).toString('utf8'));
    if(bytes.length>end){
      const body=Buffer.from(bytes.subarray(end));
      head.body=includeDocument?[snapshotDocumentStart,document.bytes,snapshotJobsStart,body,snapshotEnd]:body;
    }
    return head;
  };
  const result=folder===undefined
    ?callProjectKernel('project_snapshot_call',0,input,consume)
    :callProjectFileKernel(folder,'project_snapshot_call',0,input,consume);
  if(!result)throw Error('无法读取工程快照');
  return result;
}

function openToolOutput(folder,mode){
  const core=projectKernel(),handle=core.job_output_create(mode);
  const stdout=Buffer.from([0]),stderr=Buffer.from([1]),end=Buffer.from([2]);
  function feed(input){
    const lines=callProjectFileKernel(folder,'job_output_feed',handle,input,
      value=>JSON.parse(value.toString('utf8')));
    if(lines===undefined)throw Error('无法写入任务日志');
    return lines;
  }
  return {
    stdout:bytes=>feed([stdout,bytes]),
    stderr:bytes=>feed([stderr,bytes]),
    finish:()=>feed(end),
    dispose:()=>core.job_output_drop(handle)
  };
}
let modelCache;
export function modelCacheCommand(folder,request){
  modelCache??=projectKernel().open_model_cache();
  const result=callProjectFileKernel(folder,'project_model_cache',modelCache,Buffer.from(JSON.stringify(request)),
    bytes=>JSON.parse(bytes));
  if(result?.error)throw Error(result.error);
  if(result===undefined)throw Error('建模缓存读取请求无效');
  return result;
}

export function planProjectViewport({operation,...args}){
  const input=Buffer.from(JSON.stringify({operation,args})),parse=bytes=>JSON.parse(bytes);
  const result=operation==='location'&&!args.native
    ?callProjectFileKernel(args.data,'project_viewport_paths',0,input,parse)
    :callProjectKernel('project_viewport_paths',0,input,parse);
  if(result?.error)throw Object.assign(Error(result.error),result.status?{status:result.status}:{});
  if(result===undefined)throw Error('三维模型登记路径或版本无效');
  return result;
}

export function readViewportFiles(folder,modelPresent,bundle){
  const empty=Buffer.alloc(0);
  const read=(directory,operation)=>callProjectFileKernel(directory,'project_viewport_files',operation,empty,
    bytes=>JSON.parse(bytes));
  const report=modelPresent?read(folder,0):null;
  if(report===undefined)throw Error('三维模型登记元数据无效');
  return {report,topUp:read(bundle||folder,bundle?1:2)};
}

export function planMeshMapOperation(operation,request){
  const result=callProjectKernel('project_mesh_map_plan',0,Buffer.from(JSON.stringify([operation,request])),
    bytes=>JSON.parse(bytes));
  if(!result||result.error)throw Error(result?.error||'网格贴图参数无效');
  return result;
}

export const createJobOutput=(folder,progress)=>openToolOutput(folder,progress?1:0);
export const createModelBuildOutput=folder=>openToolOutput(folder,2);

export function createPreviewReplyDecoder(strict){
  const core=projectKernel();
  let decoder=core.preview_reply_create(strict);
  const address=core.preview_reply_transfer(decoder);
  let transfer;
  return {
    expect(id){return !!decoder&&!!core.preview_reply_expect(decoder,id);},
    advance(chunk,offset){
      if(!decoder)return 0;
      previewChunk=chunk;
      try{return core.preview_reply_advance(decoder,offset,chunk.length);}
      finally{previewChunk=null;}
    },
    transfer(){
      if(transfer?.buffer!==core.memory.buffer)transfer=view(address,28);
      return transfer;
    },
    close(){if(decoder){core.preview_reply_drop(decoder);decoder=0;}}
  };
}

export function createPreviewQueueState(limit){
  const core=projectKernel();
  const removal=['missing','waiting','detached','terminate'];
  let queue=0,sequence=0;
  return {
    submit(priority=0){
      if(!queue)queue=core.preview_queue_create(limit,sequence);
      const id=core.preview_queue_submit(queue,priority);
      if(id)sequence=id;
      return id;
    },
    pending:()=>queue?core.preview_queue_pending(queue):0,
    ready:()=>!!queue&&!!core.preview_queue_ready(queue),
    generation:()=>core.preview_queue_generation(queue),
    isCurrent:generation=>!!queue&&generation===core.preview_queue_generation(queue),
    take:()=>queue?core.preview_queue_take(queue):0,
    discardWaiting:()=>queue?core.preview_queue_discard_waiting(queue):0,
    complete:(generation,id)=>!!queue&&typeof id==='number'&&!!core.preview_queue_complete(queue,generation,id),
    remove:(id,terminateActive)=>queue?removal[core.preview_queue_remove(queue,id,terminateActive)]:'missing',
    reset(){if(queue){core.preview_queue_drop(queue);queue=0;}}
  };
}

export function callProjectKernel(entry,operation,input,consume){
  const parts=Array.isArray(input)?input:null,inputLength=parts?parts.reduce((total,part)=>total+part.length,0):input.length;
  const core=projectKernel(),address=core.transaction_alloc(inputLength);
  try{
    const payload=view(address,inputLength);
    if(parts){
      let offset=0;
      for(const part of parts){payload.set(part,offset);offset+=part.length;}
    }else payload.set(input);
    const result=core[entry](operation,address,inputLength);
    if(!result)return undefined;
    const offset=Number(result&0xffffffffn),length=Number(result>>32n);
    try{return consume(view(offset,length));}
    finally{core.transaction_free(offset,length);}
  }finally{core.transaction_free(address,inputLength);}
}

export function callProjectFileKernel(folder,entry,operation,input,consume){
  active={folder,error:null};
  try{
    const result=callProjectKernel(entry,operation,input,consume);
    if(active.error)throw active.error;
    return result;
  }finally{active=null;}
}

const projectRecordPrefix=Buffer.from('[{"document":');
const projectSnapshotPrefix=Buffer.from('[{"snapshot":{"head":');
const projectSnapshotDelimiter=Buffer.from(',"document":');

function rawProjectDocument(output){
  if(output.subarray(0,projectRecordPrefix.length).equals(projectRecordPrefix))
    return {document:output.subarray(projectRecordPrefix.length,-2)};
}

function rawProjectSnapshot(output){
  if(!output.subarray(0,projectSnapshotPrefix.length).equals(projectSnapshotPrefix))return;
  // The native header contains only the revision and workflow flag. Skip the
  // closing storage envelope after the untouched document bytes.
  const end=output.indexOf(projectSnapshotDelimiter,projectSnapshotPrefix.length);
  if(end<0)throw Error('无法读取工程快照');
  const head=JSON.parse(output.subarray(projectSnapshotPrefix.length,end));
  return {snapshot:{head,bytes:output.subarray(end+projectSnapshotDelimiter.length,-3)}};
}

function runStorage(args,input,decode){
  let output=null;
  if(args.length===2&&args[0]==='project-storage'&&process.env.ARACHNE_DISABLE_STORAGE_WORKER!=='1'){
    output=runStorageViaWorker(args[1],input);
  }
  if(output===null){
    output=execFileSync(paintToolsExecutable(),args,{
      input,encoding:decode?undefined:'utf8',windowsHide:true,maxBuffer:buffers.MAX_STRING_LENGTH,
    });
  }else if(!decode){
    output=output.toString('utf8');
  }
  // Native storage returns one entry containing the resolved document. Keep
  // that JSON as bytes when it is only being sent to the browser.
  const raw=decode?.(output);
  if(raw!==undefined)return raw;
  return decodeStorageReply(output);
}

function decodeStorageReply(output){
  const reply=JSON.parse(output);
  if(Array.isArray(reply))return reply[0];
  if(reply.code==='EINVALIDPROJECTTRANSACTION')throw invalidProjectTransaction();
  throw Object.assign(Error(reply.message),{code:reply.code});
}

export const callProjectStorage=(folder,action,args)=>
  runStorage(['project-storage',folder],JSON.stringify([action,args]));

export function startDraftStorage(folder,args){
  const job=startDraftWrite(folder,['history',args]);
  return job&&{ready:job.ready,finish:timeout=>decodeStorageReply(job.finish(timeout))};
}

export const readFrozenJob=(folder,project,revision)=>
  callProjectFileKernel(folder,'jobs_call',17,Buffer.from(JSON.stringify([project,revision,buffers.MAX_STRING_LENGTH])),
    bytes=>JSON.parse(bytes.toString('utf8')));

export const writeJobUpdate=(folder,job,patch,updated)=>
  callProjectFileKernel(folder,'jobs_call',15,Buffer.from(JSON.stringify([job.projectId,job.id,job,patch,updated])),
    bytes=>JSON.parse(bytes.toString('utf8')));

export const publishProjectPreparedAssets=(folder,staging,assets)=>
  callProjectStorage(folder,'publish-assets',[staging,assets]);
export const installProjectSlotAssets=(folder,stage,files)=>
  callProjectStorage(folder,'publish-slot-assets',{stage,files});
export const checkProjectPngSnapshot=(folder,id,grayscale)=>
  callProjectFileKernel(folder,'project_png_snapshot',0,Buffer.from(JSON.stringify([id,grayscale])),
    bytes=>JSON.parse(bytes.toString('utf8')));
export const validProjectFont=(id,entry)=>
  callProjectKernel('project_font_check',0,Buffer.from(JSON.stringify([id,entry])),()=>true);
export const publishProjectFont=(folder,descriptor)=>callProjectStorage(folder,'publish-font',descriptor);

export const listProjectRecords=(folder,includeSource=false)=>callProjectStorage(folder,'catalog',includeSource);

function readProjectValue(folder,id,layout,action,key,decode){
  const result=runStorage(['project-storage',folder],JSON.stringify([action,[id,layout]]),decode);
  if(result&&Object.hasOwn(result,key))return result[key];
  switch(result?.error){
    case 'id': throw Error('工程 ID 无效');
    case 'pending': throw invalidProjectTransaction();
    case 'missing': throw Object.assign(Error('找不到该工程'),{status:404,code:'ENOENT'});
    case 'document': throw Object.assign(Error('工程文件损坏，无法打开'),{status:422,code:'EINVALIDPROJECT'});
    case 'source': throw Error('登记路径无效或越出工作区');
    case 'snapshot': throw Error('无法读取工程快照');
    default: throw Error('无法读取工程');
  }
}

export const readProjectRecord=(folder,id,layout)=>readProjectValue(folder,id,layout,'read','document');
export const readProjectRecordBytes=(folder,id,layout)=>readProjectValue(folder,id,layout,'read','document',rawProjectDocument);
export const readProjectSnapshotRecord=(folder,id,layout)=>readProjectValue(folder,id,layout,'read-snapshot','snapshot',rawProjectSnapshot);
export const readProjectHead=(folder,id,layout)=>readProjectValue(folder,id,layout,'revision','revision');
export const readProjectRevision=(folder,id,layout)=>readProjectHead(folder,id,layout).value;

export const recoverProjectTransaction=folder=>
  fs.existsSync(path.join(folder,'.save-pending.json'))&&callProjectStorage(folder,'recover',null);

const pretty=value=>JSON.stringify(value,null,2)+'\n';

export function saveProjectTransaction(folder,project,history){
  callProjectStorage(folder,'save',[JSON.stringify(history)+'\n',pretty(project)]);
}

export function publishNewProject(projects,stage,project){
  callProjectStorage(projects,'publish',[stage,pretty(project)]);
}

export function replaceJsonFile(target,value){
  callProjectStorage(path.dirname(target),'replace',[path.basename(target),pretty(value)]);
}
