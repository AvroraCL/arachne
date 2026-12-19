import {createPatchHistory} from './paint-detail-patch.mjs';
import {createHash} from 'node:crypto';
import {fileVersion} from './file-fingerprint.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

// Keep compressed, completed frames only. A single decoded 4K PBR frame is
// 240 MiB. The digest covers the full compositor input, including file hashes,
// geometry, material slot, inspection mode and authored revision.
export function createDetailCache({maxBytes=48*1024*1024,maxFrames=8,disk}={}){
  const describe=createPatchHistory();
  const frames=new Map(),pending=new Map();
  let bytes=0;
  // A viewport owns only its subscription. Stop the compositor when the
  // last viewport leaves, even if it was the first one to start the job.
  function subscribe(key,job,signal){
    return new Promise((resolve,reject)=>{
      const finish=(error,pixels)=>{
        signal?.removeEventListener('abort',cancel);
        job.waiters.delete(finish);
        if(pixels===undefined)reject(error);else resolve(pixels);
      };
      const cancel=()=>{
        finish(signal.reason);
        if(!job.waiters.size){
          if(pending.get(key)===job)pending.delete(key);
          job.controller.abort();
        }
      };
      job.waiters.add(finish);
      signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  async function render(key,job,config,options,compose){
    try{
      const signal=job.controller.signal;
      const cached=disk?await disk.read(key):null;
      signal.throwIfAborted();
      if(cached)await options.verifyInputs?.(signal);
      signal.throwIfAborted();
      const pixels=cached||await compose(config,{...options,signal});
      if(cached)job.disk=true;
      else if(disk&&pending.get(key)===job)void disk.save(key,pixels);
      if(pending.get(key)===job&&pixels.length<=maxBytes&&maxFrames>0){
        while(frames.size>=maxFrames||bytes+pixels.length>maxBytes){
          const oldest=frames.keys().next().value;
          bytes-=frames.get(oldest).length;
          frames.delete(oldest);
        }
        frames.set(key,pixels);
        bytes+=pixels.length;
      }
      for(const finish of job.waiters)finish(null,pixels);
    }catch(error){
      for(const finish of job.waiters)finish(error);
    }finally{
      if(pending.get(key)===job)pending.delete(key);
    }
  }
  return {
    async read(config,options,compose){
      options.signal?.throwIfAborted();
      const tool=fileVersion(paintToolsExecutable());
      if(options.onDetail){
        const detail=describe(config,options.detailBase,tool,options.sparseMaterial);
        if(detail.patch){
          try{
            const {maskIndex}=detail.patch;
            const job=maskIndex===undefined?{livePatch:detail.patch}:{liveMaskPatch:maskIndex};
            const bytes=await compose({...config,...job},options);
            // A dense mask or an older worker may return the ordinary full body.
            const full=maskIndex!==undefined&&bytes.readUInt32LE(bytes.length-4)===4096*4096*15;
            options.onDetail(full?{token:detail.token}:detail);
            options.onCache?.(full?'miss':'patch');
            return bytes;
          }catch(error){
            if(error.name==='AbortError'||error.status===503)throw error;
            // Older workers and unsupported surfaces use the full compositor.
          }
        }
        options.onDetail({token:detail.token});
      }
      const key=createHash('sha256').update(JSON.stringify([tool,config])).digest('hex');
      const active=pending.get(key);
      const saved=active?await subscribe(key,active,options.signal):frames.get(key);
      if(saved){
        // Inputs on disk can change without a project revision.
        await options.verifyInputs?.(options.signal);
        options.signal?.throwIfAborted();
        if(frames.get(key)===saved){
          frames.delete(key);
          frames.set(key,saved);
        }
        options.onCache?.('hit');
        return saved;
      }
      const job={controller:new AbortController(),waiters:new Set()};
      pending.set(key,job);
      const request=subscribe(key,job,options.signal);
      void render(key,job,config,options,compose);
      const pixels=await request;
      options.signal?.throwIfAborted();
      options.onCache?.(job.disk?'hit':'miss');
      return pixels;
    },
    stats(){return {ram:bytes,disk:disk?.bytes||0};},
    clear(){pending.clear();frames.clear();bytes=0;}
  };
}
