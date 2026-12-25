import {createPatchHistory} from './paint-detail-patch.mjs';
import {createHash} from 'node:crypto';
import {fileVersion} from './file-fingerprint.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

// Keep compressed, completed frames only. A single decoded 4K PBR frame is
// 240 MiB. The digest covers the full compositor input, including file hashes,
// geometry, material slot, inspection mode and authored layer data.
export function createDetailCache({maxBytes=48*1024*1024,maxFrames=8,disk}={}){
  const describe=createPatchHistory();
  const frames=new Map(),pending=new Map();
  let bytes=0;
  function trim(limit,count){
    while(frames.size&&(frames.size>count||bytes>limit)){
      const oldest=frames.keys().next().value;
      bytes-=frames.get(oldest).length;
      frames.delete(oldest);
    }
  }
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
      const cached=disk&&!options.patch?await disk.read(key):null;
      signal.throwIfAborted();
      if(cached)await options.verifyInputs?.(signal);
      signal.throwIfAborted();
      const pixels=cached||await compose(config,{...options,signal});
      if(cached)job.disk=true;
      else if(disk&&!options.patch&&pending.get(key)===job)void disk.save(key,pixels);
      if(pending.get(key)===job&&pixels.length<=maxBytes&&maxFrames>0){
        trim(maxBytes-pixels.length,maxFrames-1);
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
  async function lookup(key,config,options,compose){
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
    options.onCache?.(job.disk?'hit':options.patch?'patch':'miss');
    return pixels;
  }
  return {
    async read(config,options,compose){
      options.signal?.throwIfAborted();
      const tool=fileVersion(paintToolsExecutable());
      // Revisions guard delivery in the HTTP handler. Identical compositor
      // inputs after an undo have identical bytes, even at a new revision.
      const content=config.paint?.layers?{...config,revision:undefined}:config;
      const key=createHash('sha256').update(JSON.stringify([tool,content])).digest('hex');
      if(options.onDetail){
        const detail=describe(config,options.detailBase,tool,options.sparseMaterial,key);
        const {token,patch}=detail;
        // The browser may retain one bounded undo frame. It can only reuse
        // it after the complete content digest and disk inputs are confirmed.
        if(patch?.xor&&options.xorMaterial&&token===options.retainedDetail){
          await options.verifyInputs?.(options.signal);
          options.signal?.throwIfAborted();
          options.onDetail({token,reuse:true});
          options.onCache?.('hit');
          return null;
        }
        if(patch&&(!patch.xor||options.xorMaterial)){
          const pair=[options.detailBase,token];
          // XOR is symmetric, AP01 and rectangular patches are directional.
          const id=patch.xor?'xor:'+pair.sort().join(':'):'patch:'+pair.join(':');
          const base=patch.xor?frames.get(patch.baseKey):undefined;
          if(!patch.xor||base||frames.has(id)||pending.has(id)){
            const input=patch.xor?(patch.bandMask?{...config,deltaMask:patch.bandMask}:config):{...config,...(patch.maskIndex===undefined?
              {livePatch:patch}:{liveMaskPatch:patch.maskIndex})};
            let status;
            try{
              const bytes=await lookup(id,input,{...options,patch:true,deltaBase:base,onCache:v=>{status=v;}},compose);
              const full=bytes.readUInt32LE(bytes.length-4)===4096*4096*15;
              options.onDetail(full?{token}:detail);
              options.onCache?.(full?'miss':status);
              return bytes;
            }catch(error){
              if(error.name==='AbortError'||error.status===503||!error.materialFallback)throw error;
              // Older workers, dense edits and failed reference decoding
              // fall through to the verified full-frame compositor.
            }
          }
        }
        options.onDetail({token});
      }
      return lookup(key,config,options,compose);
    },
    setLimit(limit){
      maxBytes=Math.max(0,limit);
      trim(maxBytes,maxFrames);
    },
    stats(){return {ram:bytes,disk:disk?.bytes||0};},
    clear(){pending.clear();frames.clear();bytes=0;}
  };
}
