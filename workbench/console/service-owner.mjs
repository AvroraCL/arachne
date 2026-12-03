import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {paintToolsExecutable} from './paint-tools.mjs';

// Bump with the native command when the workbench requires an incompatible tool.
const runtimeApi='1';
const incompatible='Rust 工作台工具与当前版本不匹配，请重新构建原生组件或更新桌面版';

export async function acquireServiceProfile(data,url,onLost){
  const child=spawn(paintToolsExecutable(),['claim-service-profile',data,String(process.pid),url,runtimeApi],
    {windowsHide:true,stdio:['pipe','pipe','pipe']});
  let compatible=false,acquired=false,closing=false,failure='';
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
      exit.then(()=>reject(Error(compatible?(failure.trim()||'无法锁定数据目录'):incompatible)));
      lines.on('line',line=>{
        if(compatible)resolve(line);
        else if(line==='workbench-api '+runtimeApi)compatible=true;
        else reject(Error(incompatible));
      });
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
