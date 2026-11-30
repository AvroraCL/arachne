import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

async function fileBatch(command,payload,signal,label){
  signal?.throwIfAborted();
  const task=execute(paintToolsExecutable(),[command],{signal,windowsHide:true,maxBuffer:64*1024});
  const sending=task.child.stdin?pipeline(Readable.from([JSON.stringify(payload)]),task.child.stdin):Promise.resolve();
  const [processResult,input]=await Promise.allSettled([task,sending]);
  signal?.throwIfAborted();
  if(processResult.status==='rejected')throw Error(label+'工具运行失败',{cause:processResult.reason});
  if(input.status==='rejected')throw Error('无法提交'+label+'请求',{cause:input.reason});
  return JSON.parse(processResult.value.stdout);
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

export async function copyProjectAssets(source,destination,checks){
  if(!checks.length)return;
  const files=checks.map(({file,sha256,sidecar})=>({file,sha256,sidecar}));
  const failure=await fileBatch('copy-project-assets',{source,destination,files},undefined,'素材复制');
  if(!failure)return;
  const {file,missing,changed,status}=checks[failure.index];
  const reason=failure.reason;
  const message=reason==='missing'?(missing??'缺少工程素材：'+file):
    reason==='changed'?changed:'无法复制工程素材：'+file;
  throw Object.assign(Error(message),reason==='unreadable'||status===undefined?{}:{status});
}

// Keep large registered model and UV files off the HTTP thread's synchronous
// path. Limit each synchronous hash update and stop reading on cancellation.
export async function sha256File(file,{signal,inspectHead}={}){
  const digest=createHash('sha256');
  let checked=false;
  for await(const bytes of createReadStream(file,{signal,highWaterMark:512*1024})){
    if(inspectHead&&!checked){inspectHead(bytes);checked=true;}
    digest.update(bytes);
  }
  if(inspectHead&&!checked)inspectHead(Buffer.alloc(0));
  return digest.digest('hex');
}
