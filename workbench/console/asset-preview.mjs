import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';
import {outputProfileLimit} from './public/image-output-profile.mjs';

const run=promisify(execFile),cache=new Map(),pending=new Map();
let queue=Promise.resolve();

// Source images are immutable and addressed by their fingerprint. Keep only
// small decoded previews in memory and decode at most one 8K source at a time.
export function assetPreview(assetId,file,channels,edge){
  const color=channels==='color',data=channels==='rgb'||channels==='red';
  if(color&&(!Number.isInteger(edge)||edge<1||edge>4096))
    throw Object.assign(Error('无效的材质预览尺寸'),{status:400});
  const args=color?['--color',String(edge)]:data?['--'+channels]:[];
  const id=[assetId,...args].join(':');
  const hit=cache.get(id);
  if(hit){cache.delete(id);cache.set(id,hit);return Promise.resolve(hit);}
  if(pending.has(id))return pending.get(id);
  if(pending.size>=32)throw Object.assign(Error('贴图预览正在排队，请稍后重试'),{status:503});
  const task=queue.then(async()=>{
    // Only regular thumbnails retain the ICC profile. Allow its compressed
    // bytes on the pipe without raising the size of an entry in the LRU.
    const limit=128*1024;
    const maxBuffer=limit+(color?edge*edge*4:data?0:outputProfileLimit+limit);
    const {stdout}=await run(paintToolsExecutable(),['asset-thumbnail',file,...args],
      {encoding:'buffer',windowsHide:true,timeout:color?30000:10000,maxBuffer});
    // Large pages are already retained by the viewport and HTTP cache.
    if(stdout.length<=limit)cache.set(id,stdout);
    while(cache.size>96)cache.delete(cache.keys().next().value);
    return stdout;
  }).finally(()=>pending.delete(id));
  pending.set(id,task);
  queue=task.catch(()=>{});
  return task;
}
