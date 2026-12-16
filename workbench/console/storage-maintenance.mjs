import {Worker} from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

function scan(data,action){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./storage-inventory.mjs',import.meta.url),{
      workerData:{operation:'storage-inventory',data,action},execArgv:[]
    });
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',code=>{if(code)reject(Error('存储扫描未完成'));});
  });
}

// The service lock spans both the startup check and the final worker exit.
export async function startMaintenance(data){
  let active,stopped=false;
  async function run(action){
    if(stopped||active)throw Object.assign(Error('正在扫描存储，请稍后重试'),{status:409});
    try{active=scan(data,action);return await active;}
    finally{active=null;}
  }
  const plan=path.join(data,'.resource-cleanup-v1.json');
  if(fs.lstatSync(plan,{throwIfNoEntry:false})?.size>32){
    try{await run('startup');}catch(e){console.warn('已跳过启动清理',e.message);}
  }
  function review(){
    if(!active&&!stopped)void run('review').catch(e=>console.warn('无法检查存储',e.message));
  }
  const initial=setTimeout(review,60000).unref();
  const timer=setInterval(review,6*3600000).unref();
  return {
    report:()=>run('report'),schedule:()=>run('schedule'),
    async stop(){stopped=true;clearTimeout(initial);clearInterval(timer);await active?.catch(()=>{});}
  };
}
