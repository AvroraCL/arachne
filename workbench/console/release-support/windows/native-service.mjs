import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export async function startNativeService({signal}={}){
  signal?.throwIfAborted();
  const name=process.platform==='win32'?'arachne-paint-tools.exe':'arachne-paint-tools';
  const executable=path.resolve(import.meta.dirname,'../workspace/workbench/console',name);
  const child=spawn(executable,['release-workbench'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const exit=new Promise(resolve=>child.once('close',resolve));
  const stop=()=>{
    if(!child.stdin.writableEnded)child.stdin.end();
    return exit;
  };
  child.stdin.on('error',()=>{});
  let failure='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{failure=(failure+chunk).slice(-4000);});
  const lines=createInterface({input:child.stdout});
  const abort=()=>{void stop();};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    const ready=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      exit.then(()=>reject(signal?.reason??Error(failure.trim()||'本机服务启动失败，请查看日志')));
      lines.on('line',line=>{
        if(!line.startsWith('ARACHNE_READY '))return;
        try{resolve(JSON.parse(line.slice(14)));}catch(error){reject(error);}
      });
    });
    signal?.throwIfAborted();
    return {...ready,stop,exit};
  }catch(error){
    await stop();
    throw error;
  }finally{
    signal?.removeEventListener('abort',abort);
    lines.close();
  }
}
