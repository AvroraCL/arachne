import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {paintToolsExecutable} from './paint-tools.mjs';

export function renderEnvironment(executable,oidn){
  // Developer builds may run the executable directly from Cargo's target
  // directory while npm installs OIDN alongside the console.
  const env=process.env;
  if(!oidn||env.ARACHNE_OIDN_LIBRARY!==undefined||!env.ARACHNE_PAINT_KERNEL)return env;
  const library=process.platform==='win32'?'oidn/bin/OpenImageDenoise.dll':
    'oidn/lib/libOpenImageDenoise.'+(process.platform==='darwin'?'dylib':'so');
  if(existsSync(path.join(path.dirname(executable),library)))return env;
  const local=path.join(import.meta.dirname,library);
  return existsSync(local)?{...env,ARACHNE_OIDN_LIBRARY:local}:env;
}

export async function openRenderInputs(files,{signal,oidn}={}){
  signal?.throwIfAborted();
  const token=randomBytes(32).toString('hex');
  const executable=paintToolsExecutable();
  const child=spawn(executable,['serve-render-inputs'],
    {signal,stdio:['pipe','pipe','pipe'],windowsHide:true,env:renderEnvironment(executable,oidn)});
  const ready=Promise.withResolvers();
  const lines=createInterface({input:child.stdout});
  let stderr='';
  child.stderr.setEncoding('utf8').on('data',chunk=>stderr=(stderr+chunk).slice(-4096));
  child.stdin.on('error',ready.reject);
  child.once('error',ready.reject);
  lines.once('line',ready.resolve);
  const exited=new Promise(resolve=>child.once('close',()=>{
    ready.reject(Error(stderr.trim()||'无法启动渲染输入服务'));
    resolve();
  }));
  const close=()=>{child.stdin.end();return exited;};
  try{
    child.stdin.write(JSON.stringify({token,files,oidn})+'\n');
    const port=Number(await ready.promise);
    signal?.throwIfAborted();
    if(!Number.isInteger(port)||port<1||port>65535)throw Error('渲染输入端口无效');
    return {origin:'http://127.0.0.1:'+port,headers:{'x-arachne-render-key':token},close};
  }catch(error){
    await close();
    signal?.throwIfAborted();
    throw error;
  }finally{
    lines.close();
  }
}
