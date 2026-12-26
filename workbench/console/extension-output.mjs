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
  return stage(source,name,stat.size);
}

export async function publishBoardOutput(dir,owner,name){
  if(!owner)throw Error('缺少画板导出工程');
  const source=path.join(dir,'result.zip');
  const stat=await fs.lstat(source);
  if(!stat.isFile()||stat.nlink!==1||!stat.size)throw Error('画板 ZIP 无效');
  return stage(source,name,stat.size,owner);
}

async function stage(source,name,size,owner){
  const root=await fs.mkdtemp(path.join(scratchRoot(),'arachne-extension-'));
  const file=path.join(root,owner?'result.zip':name),id=randomUUID();
  try{await fs.rename(source,file);}
  catch(e){await fs.rm(root,{recursive:true,force:true});throw e;}
  const clear=async()=>{
    pending.delete(id);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  };
  const timer=setTimeout(clear,owner?60000:10*60*1000);
  timer.unref();
  pending.set(id,{file,name,size,owner,timer,clear});
  return {id,name,bytes:size};
}

// A disconnected caller must not revoke a download already in progress.
export async function discardBoardOutput(id,owner){
  const job=pending.get(id);
  if(owner&&job?.owner===owner){clearTimeout(job.timer);await job.clear();}
}

export async function takeOutput(id,res,owner){
  const job=pending.get(id);
  if(!job||job.owner!==owner){res.writeHead(404);res.end();return;}
  pending.delete(id);
  clearTimeout(job.timer);
  try{
    const file=await fs.open(job.file,'r');
    try{
      const filename=owner?`filename="boards.zip"; filename*=UTF-8''`+
        encodeURIComponent(job.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)):'filename="'+job.name+'"';
      res.writeHead(200,{'Content-Type':owner?'application/zip':'application/octet-stream','Content-Length':job.size,
        'Content-Disposition':'attachment; '+filename,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      await pipeline(file.createReadStream(),res);
    }finally{await file.close();}
  }finally{await job.clear();}
}
