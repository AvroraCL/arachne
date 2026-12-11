import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createInterface} from 'node:readline';
import {paintToolsExecutable} from './paint-tools.mjs';

export async function openRenderInputs(files,{signal,oidn}={}){
  signal?.throwIfAborted();
  const token=randomBytes(32).toString('hex');
  const child=spawn(paintToolsExecutable(),['serve-render-inputs'],
    {signal,stdio:['pipe','pipe','pipe'],windowsHide:true});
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
