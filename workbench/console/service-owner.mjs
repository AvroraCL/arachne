import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {paintToolsExecutable} from './paint-tools.mjs';

export async function acquireServiceProfile(data,url,onLost){
  const child=spawn(paintToolsExecutable(),['claim-service-profile',data,String(process.pid),url],
    {windowsHide:true,stdio:['pipe','pipe','pipe']});
  let acquired=false,closing=false,failure='';
  const exit=new Promise(resolve=>child.once('close',resolve));
  const release=()=>{
    closing=true;
    if(!child.stdin.writableEnded)child.stdin.end();
    return exit;
  };
  child.stdin.on('error',()=>{});
  child.stderr.setEncoding('utf8').on('data',part=>{
    if(acquired)process.stderr.write(part);
    else failure=(failure+part).slice(-2000);
  });
  const lines=createInterface({input:child.stdout});
  let timer;
  try{
    const ready=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('数据目录锁启动超时')),8000);
      child.once('error',reject);
      exit.then(()=>reject(Error(failure.trim()||'无法锁定数据目录')));
      lines.once('line',resolve);
    });
    if(ready!=='ready'||child.exitCode!==null||child.signalCode!==null)throw Error('无法锁定数据目录');
    acquired=true;
    child.once('exit',()=>{if(!closing)onLost?.();});
    return release;
  }catch(error){
    release();
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exit;
    throw error;
  }finally{
    clearTimeout(timer);
    lines.close();
  }
}
