import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {constants as buffers} from 'node:buffer';
import {Readable} from 'node:stream';
import {statSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

async function fileBatch(command,payload,signal,label,{args=[],maxBuffer=64*1024}={}){
  signal?.throwIfAborted();
  const task=execute(paintToolsExecutable(),[command,...args],{signal,windowsHide:true,maxBuffer});
  const sending=task.child.stdin?pipeline(Readable.from([JSON.stringify(payload)]),task.child.stdin):Promise.resolve();
  const [processResult,input]=await Promise.allSettled([task,sending]);
  signal?.throwIfAborted();
  if(processResult.status==='rejected')throw Error(label+'工具运行失败',{cause:processResult.reason});
  if(input.status==='rejected')throw Error('无法提交'+label+'请求',{cause:input.reason});
  return JSON.parse(processResult.value.stdout);
}

export async function recoverRegisteredModel(data,source,repair){
  const result=await fileBatch('recover-registered-model',{source,repair},undefined,'模型恢复',{args:[data],maxBuffer:buffers.MAX_STRING_LENGTH});
  if(result.error)throw Error(result.error);
  return result;
}

export async function prepareProjectFork(projects,request){
  const result=await fileBatch('project-fork',request,undefined,'工程副本',{args:[projects],maxBuffer:buffers.MAX_STRING_LENGTH});
  if(result.error)throw Object.assign(Error(result.error),result.status?{status:result.status}:{});
  return result;
}

export async function prepareModelBuild(data,request){
  const result=await fileBatch('model-build-request',request,undefined,'建模缓存请求',{args:[data]});
  if(result.error)throw Error(result.error);
  return result;
}

export async function verifyFileBatch(checks,{signal}={}){
  signal?.throwIfAborted();
  if(!checks.length)return;
  const failure=await fileBatch('verify-files',checks.map(({file,sha256,pngSize})=>({file,sha256,pngSize})),signal,'文件核验');
  if(!failure)return;
  const {file,changed}=checks[failure.index];
  if(failure.reason==='changed')throw Error(changed);
  if(failure.reason==='missing')throw Object.assign(Error('缺少核验文件：'+path.basename(file)),{code:'ENOENT'});
  throw Error('无法读取核验文件：'+path.basename(file));
}

export async function paintBakeFiles(request,{signal}={}){
  const maxBuffer=request.action==='reuseSets'?8*64*1024:undefined;
  const {failure,result}=await fileBatch('paint-bake-files',request,signal,'预览核验',{maxBuffer});
  if(failure)throw Object.assign(Error(failure.message),failure.code?{code:failure.code}:{});
  return result;
}

export async function preparePathTraceInput(request,{signal}={}){
  const result=await fileBatch('prepare-path-trace-input',request,signal,'正式出图输入',{maxBuffer:buffers.MAX_STRING_LENGTH});
  if(result.error)throw Error(result.error);
  return result;
}

export async function publishPathTraceOutput(request,{signal}={}){
  const result=await fileBatch('publish-path-trace-output',request,signal,'正式出图核验',{maxBuffer:buffers.MAX_STRING_LENGTH});
  if(result.error)throw Error(result.error);
  return result.render;
}

export async function sha256File(file,{signal}={}){
  signal?.throwIfAborted();
  try{
    const {stdout}=await execute(paintToolsExecutable(),['file-sha256',file],{signal,windowsHide:true});
    signal?.throwIfAborted();
    return stdout.trim();
  }catch(error){
    signal?.throwIfAborted();
    throw fileDigestError(file,error,error.code);
  }
}

// An upgrade can replace a worker at the same path while the server stays up.
// Include the file identity as well as high-resolution times for in-place writes.
export function fileVersion(file){
  const stat=statSync(file,{bigint:true,throwIfNoEntry:false});
  if(!stat)return null;
  return [file,stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

export function createFileFingerprint(digest=sha256FileSync){
  let cached;
  return file=>{
    const version=fileVersion(file);
    if(!version){cached=null;return null;}
    if(cached?.version===version)return cached.value;
    const value=digest(file);
    if(fileVersion(file)!==version)throw Error('计算指纹时文件已变化，请重试');
    cached={version,value};
    return value;
  };
}

export function sha256FileSync(file){
  try{
    return execFileSync(paintToolsExecutable(),['file-sha256',file],{encoding:'utf8',windowsHide:true}).trim();
  }catch(error){
    throw fileDigestError(file,error,error.status);
  }
}

function fileDigestError(file,error,code){
  if(code===4)return Object.assign(Error('找不到文件：'+path.basename(file)),{code:'ENOENT'});
  return Error(error.stderr?.trim()||'无法计算文件指纹：'+path.basename(file),{cause:error});
}
