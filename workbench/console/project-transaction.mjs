import fs from 'node:fs';
import path from 'node:path';
import {hash as hashBytes} from 'node:crypto';
import {crc32} from 'node:zlib';

const pending='.save-pending.json';
export const invalidProjectTransaction=()=>Object.assign(Error('工程的待恢复保存记录损坏，原文件已保留'),{status:422,code:'EINVALIDPROJECT'});
let kernel,active,previewChunk,assetBuffer;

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
  clear_missing_error(){
    if(active.error?.code!=='ENOENT')return 0;
    active.error=null;
    return 1;
  },
  project_birthtime(address,length,output){
    return host(()=>{
      view(output,8).writeDoubleLE(fs.statSync(file(address,length)).birthtimeMs);
      return 0;
    },1);
  },
  new_stage(address){
    return host(()=>{
      const stage=fs.mkdtempSync(path.join(active.folder,'.save-'));
      view(address,12).write(path.basename(stage),'ascii');
      return 0;
    });
  },
  exists(address,length){return Number(fs.existsSync(file(address,length)));},
  ensure_dir(address,length){
    return host(()=>{fs.mkdirSync(file(address,length),{recursive:true});return 0;});
  },
  open_read(address,length){return host(()=>fs.openSync(file(address,length),'r'),-2);},
  regular_file_size(address,length){
    return host(()=>{
      const stat=fs.lstatSync(file(address,length));
      return stat.isFile()?stat.size:-3;
    },-2);
  },
  file_length(fd){return host(()=>fs.fstatSync(fd).size);},
  read(fd,address,length,position){return host(()=>fs.readSync(fd,view(address,length),0,length,position<0?null:position));},
  close(fd){host(()=>fs.closeSync(fd));},
  append_file(address,length,data,bytes){
    return host(()=>{fs.appendFileSync(file(address,length),view(data,bytes));return 0;});
  },
  write_exclusive(address,length,data,bytes,flush){
    return host(()=>{fs.writeFileSync(file(address,length),view(data,bytes),{flag:'wx',flush:Boolean(flush)});return 0;});
  },
  rename(from,fromLength,to,toLength){
    return host(()=>{fs.renameSync(file(from,fromLength),file(to,toLength));return 0;});
  },
  clone_file(from,fromLength,to,toLength){
    return host(()=>{
      const source=file(from,fromLength),target=file(to,toLength);
      try{fs.linkSync(source,target);}
      catch(error){
        if(!['EXDEV','ENOSYS','ENOTSUP','EPERM'].includes(error.code))throw error;
        fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      }
      return 0;
    });
  },
  remove_marker(address,length){
    return host(()=>{fs.unlinkSync(file(address,length));return 0;});
  },
  remove_stage(address,length,unpublished){
    const directory=file(address,length);
    if(unpublished){host(()=>fs.rmSync(directory,{recursive:true,force:true}));return;}
    try{fs.rmdirSync(directory);}
    catch(error){if(error.code!=='ENOENT')console.warn('无法清理已完成的工程保存暂存目录',error.code);}
  }
};

const preview={
  copy_header(address,start,count){previewChunk.copy(view(address,count),0,start,start+count);}
};

const assets={
  read_bytes(offset,address,length){assetBuffer.copy(view(address,length),0,offset,offset+length);},
  checksum(offset,length){return crc32(assetBuffer.subarray(offset,offset+length));},
  fingerprint(address){view(address,32).set(hashBytes('sha256',assetBuffer,'buffer'));},
  same_bytes(offset,address,length){return assetBuffer.subarray(offset,offset+length).equals(view(address,length));},
  write_buffer(address,length){
    return host(()=>{fs.writeFileSync(file(address,length),assetBuffer,{flag:'wx'});return 0;});
  }
};

function projectKernel(){
  if(!kernel){
    try{
      const module=new WebAssembly.Module(fs.readFileSync(new URL('./public/project-transaction-kernel.wasm',import.meta.url)));
      const clock={valid_timestamp:(address,length)=>Number(Number.isFinite(Date.parse(view(address,length).toString('utf8'))))};
      const text={compare_local:(a,aLength,b,bLength)=>view(a,aLength).toString('utf8').localeCompare(view(b,bLength).toString('utf8'))};
      kernel=new WebAssembly.Instance(module,{files,clock,preview,assets,text}).exports;
    }catch(cause){throw Error('无法加载 Rust 工程保存组件，请重新构建或更新桌面版',{cause});}
  }
  return kernel;
}

export const previewFrameLimit=()=>projectKernel().preview_reply_limit();
export const jobStateVersion=()=>Number(projectKernel().job_updates());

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

function projectAsset(operation,request,bytes,folder){
  const args=['project_asset_call',operation,Buffer.from(JSON.stringify(request)),value=>JSON.parse(value.toString('utf8'))];
  assetBuffer=bytes;
  try{return folder===undefined?callProjectKernel(...args):callProjectFileKernel(folder,...args);}
  finally{assetBuffer=null;}
}

export const describeProjectPng=(bytes,limit)=>projectAsset(0,[bytes.length,limit],bytes);
export const installProjectPng=(folder,entry,existing,bytes)=>
  projectAsset(1,{id:entry.id,file:entry.file,existing:Boolean(existing),length:bytes.length},bytes,folder);
export const publishProjectPreparedAssets=(folder,staging,assets)=>
  projectAsset(6,[staging,assets],null,folder);
export const checkProjectPngSnapshot=(folder,id,grayscale)=>projectAsset(2,[id,grayscale],null,folder);
export const describeProjectFont=(name,bytes)=>projectAsset(3,[name,bytes.length],bytes);
export const validProjectFont=(id,entry)=>projectAsset(4,[id,entry]);
export const installProjectFont=(folder,id,file,existing,bytes)=>
  projectAsset(5,{id,file,existing:Boolean(existing),length:bytes.length},bytes,folder);

export function listProjectRecords(folder,includeSource){
  const entries=fs.readdirSync(folder,{withFileTypes:true})
    .filter(entry=>entry.isDirectory()||entry.isSymbolicLink()).map(entry=>entry.name);
  const result=callProjectFileKernel(folder,'project_catalog_call',0,Buffer.from(JSON.stringify({entries,includeSource})),
    bytes=>JSON.parse(bytes.toString('utf8')));
  if(!Array.isArray(result))throw Error('无法读取工程列表');
  return result;
}

export function readProjectRecord(folder,id,layout){
  const result=callProjectFileKernel(folder,'project_catalog_call',1,Buffer.from(JSON.stringify([id,layout])),
    bytes=>JSON.parse(bytes.toString('utf8')));
  if(result?.document)return result.document;
  switch(result?.error){
    case 'id': throw Error('工程 ID 无效');
    case 'pending': throw invalidProjectTransaction();
    case 'missing': throw Object.assign(Error('找不到该工程'),{status:404,code:'ENOENT'});
    case 'document': throw Object.assign(Error('工程文件损坏，无法打开'),{status:422,code:'EINVALIDPROJECT'});
    case 'source': throw Error('登记路径无效或越出工作区');
    default: throw Error('无法读取工程');
  }
}

function transact(folder,operation,badRecord=invalidProjectTransaction){
  const core=projectKernel();
  active={folder,error:null};
  try{
    const result=operation(core);
    if(result===2)throw badRecord();
    if(active.error)throw active.error;
    if(result===3)throw Error('无法写入或恢复工程保存记录');
    return result===1;
  }finally{active=null;}
}

export function recoverProjectTransaction(folder){
  if(!fs.existsSync(path.join(folder,pending)))return false;
  return transact(folder,core=>core.transaction_recover());
}

function writeDocuments(folder,entry,left,right,badRecord){
  const leftLength=Buffer.byteLength(left),rightLength=Buffer.byteLength(right);
  transact(folder,core=>{
    const length=leftLength+rightLength,offset=core.transaction_alloc(length);
    try{
      view(offset,leftLength).write(left);
      view(offset+leftLength,rightLength).write(right);
      return core[entry](offset,leftLength,offset+leftLength,rightLength);
    }finally{core.transaction_free(offset,length);}
  },badRecord);
}

export function saveProjectTransaction(folder,project,history){
  writeDocuments(folder,'transaction_save',JSON.stringify(history)+'\n',JSON.stringify(project,null,2)+'\n');
}

export function publishNewProject(projects,stage,project){
  writeDocuments(projects,'transaction_publish_new',stage,JSON.stringify(project,null,2)+'\n');
}

export function replaceJsonFile(target,value){
  writeDocuments(path.dirname(target),'transaction_replace_document',path.basename(target),JSON.stringify(value,null,2)+'\n',
    ()=>Error('无法保存 JSON，文件名无效'));
}
