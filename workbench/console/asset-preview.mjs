import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';

const run=promisify(execFile),cache=new Map(),pending=new Map();
let queue=Promise.resolve();

// Source images are immutable and addressed by their fingerprint. Keep only
// small decoded previews in memory and decode at most one 8K source at a time.
export function assetPreview(assetId,file,rgb=false){
  const id=rgb?assetId+':rgb':assetId;
  const hit=cache.get(id);
  if(hit){cache.delete(id);cache.set(id,hit);return Promise.resolve(hit);}
  if(pending.has(id))return pending.get(id);
  if(pending.size>=32)throw Object.assign(Error('贴图预览正在排队，请稍后重试'),{status:503});
  const task=queue.then(async()=>{
    const {stdout}=await run(paintToolsExecutable(),['asset-thumbnail',file,...(rgb?['--rgb']:[])],
      {encoding:'buffer',windowsHide:true,timeout:10000,maxBuffer:128*1024});
    cache.set(id,stdout);
    while(cache.size>96)cache.delete(cache.keys().next().value);
    return stdout;
  }).finally(()=>pending.delete(id));
  pending.set(id,task);
  queue=task.catch(()=>{});
  return task;
}
