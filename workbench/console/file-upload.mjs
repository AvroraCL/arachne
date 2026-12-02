import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

async function stageUpload(parts,args,sizeError,formatError){
  const task=execute(paintToolsExecutable(),args,{windowsHide:true,maxBuffer:16*1024*1024});
  const sent=pipeline(parts,task.child.stdin).catch(error=>error);
  const result=await task.catch(error=>{
    throw Error('无法暂存上传文件：'+(error.stderr?.trim()||error.message),{cause:error});
  });
  const {status,value}=JSON.parse(result.stdout);
  // The client can still be sending data when Rust reaches the limit.
  if(status==='tooLarge')throw Object.assign(Error(sizeError),{status:413});
  const streamError=await sent;
  if(streamError)throw streamError;
  if(status==='invalid')throw Error(formatError);
  return value;
}

export async function stageRawUpload(parts,file,maxBytes,sizeError){
  await stageUpload(parts,['stage-raw-upload',file,String(maxBytes)],sizeError);
}

export function stageMultipartUpload(parts,directory,contentType,kind,fileLimit,formatError,maxBytes,sizeError){
  return stageUpload(parts,
    ['stage-multipart-upload',directory,contentType,kind,String(fileLimit),String(maxBytes)],sizeError,formatError);
}
