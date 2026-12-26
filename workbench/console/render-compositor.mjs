import path from 'node:path';
import {spawn} from 'node:child_process';
import {getJob,jobDir} from './jobs.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

const formats=new Map([['labels','application/json'],['compose','image/png'],['crypto','image/x-exr']]);
let busy=false;
export async function compose(project,{jobId,secondId,action,nodes},res){
  if(!formats.has(action))throw Error('未知合成操作');
  if(busy)throw Error('正在合成，请稍后重试');
  function source(id){
    const job=getJob(project,id);
    if(job.type!=='paint-render'||job.status!=='completed'||!job.paintSettings?.multilayer||!job.outputUrl||job.extensionRenderer)
      throw Error('请选择已完成的多层 EXR 渲染');
    return path.join(jobDir(project,id),'path-tracing','render.exr');
  }
  const args=['render-compose',source(jobId)];
  if(action==='compose'&&secondId)args.push(source(secondId));
  const child=spawn(paintToolsExecutable(),args,{windowsHide:true});
  busy=true;
  const stop=()=>{if(child.exitCode===null)child.kill();};
  res.once('close',stop);
  try{
    let error='';
    child.stderr.on('data',chunk=>{if(error.length<2048)error+=chunk;});
    child.stdin.on('error',()=>{}); // An early exit is reported below.
    child.stdin.end(JSON.stringify({action,nodes}));
    res.setHeader('Content-Type',formats.get(action));
    child.stdout.pipe(res,{end:false});
    await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',code=>code===0?resolve():reject(Error(error.trim()||'合成中断')));
    });
    res.end();
  }catch(e){
    if(res.headersSent||res.destroyed)res.destroy();else throw e;
  }finally{
    busy=false;
    res.off('close',stop);
  }
}
