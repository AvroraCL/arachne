import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

export async function verifyFileBatch(checks,{signal}={}){
  signal?.throwIfAborted();
  if(!checks.length)return;
  const payload=JSON.stringify(checks.map(({file,sha256,pngSize})=>({file,sha256,pngSize})));
  const task=execute(paintToolsExecutable(),['verify-files'],{signal,windowsHide:true,maxBuffer:64*1024});
  const sending=task.child.stdin?pipeline(Readable.from([payload]),task.child.stdin):Promise.resolve();
  const [processResult,input]=await Promise.allSettled([task,sending]);
  signal?.throwIfAborted();
  if(processResult.status==='rejected')throw Error('文件核验工具运行失败',{cause:processResult.reason});
  if(input.status==='rejected')throw Error('无法提交文件核验请求',{cause:input.reason});
  const failure=JSON.parse(processResult.value.stdout);
  if(!failure)return;
  const {file,changed}=checks[failure.index];
  if(failure.reason==='changed')throw Error(changed);
  if(failure.reason==='missing')throw Object.assign(Error('缺少核验文件：'+path.basename(file)),{code:'ENOENT'});
  throw Error('无法读取核验文件：'+path.basename(file));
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
