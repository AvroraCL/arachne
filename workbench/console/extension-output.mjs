// Short-lived capability URLs for a single export. Files never enter JSON-RPC.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {scratchRoot} from './workbench-scratch.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';

const pending=new Map();
export async function publishOutput(dir,format){
  if(!['step','iges'].includes(format))throw Error('不支持的插件输出格式');
  const name='result.'+format,source=path.join(dir,name);
  const stat=await fs.lstat(source);
  if(!stat.isFile()||stat.nlink!==1||!stat.size||stat.size>capacity.modelBytes)throw Error('插件输出无效或超过模型容量限制');
  const root=await fs.mkdtemp(path.join(scratchRoot(),'arachne-extension-'));
  const file=path.join(root,name),id=randomUUID();
  try{await fs.rename(source,file);}
  catch(e){await fs.rm(root,{recursive:true,force:true});throw e;}
  const clear=async()=>{
    pending.delete(id);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  };
  const timer=setTimeout(clear,10*60*1000);
  timer.unref();
  pending.set(id,{file,name,size:stat.size,timer,clear});
  return {id,name,bytes:stat.size};
}

export async function takeOutput(id,res){
  const job=pending.get(id);
  if(!job){res.writeHead(404);res.end();return;}
  pending.delete(id);
  clearTimeout(job.timer);
  try{
    const file=await fs.open(job.file,'r');
    try{
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':job.size,
        'Content-Disposition':'attachment; filename="'+job.name+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      await pipeline(file.createReadStream(),res);
    }finally{await file.close();}
  }finally{await job.clear();}
}
