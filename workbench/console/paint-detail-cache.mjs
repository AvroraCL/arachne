import {createHash} from 'node:crypto';
import {statSync} from 'node:fs';
import {paintToolsExecutable} from './paint-tools.mjs';

// Keep compressed, completed frames only. A single decoded 4K PBR frame is
// 240 MiB. The digest covers the full compositor input, including file hashes,
// geometry, material slot, inspection mode and authored revision.
export function createDetailCache({maxBytes=48*1024*1024,maxFrames=8}={}){
  const frames=new Map();
  let bytes=0;
  return {
    async read(config,options,compose){
      const tool=statSync(paintToolsExecutable());
      const key=createHash('sha256').update(JSON.stringify([tool.ino,tool.size,tool.mtimeMs,config])).digest('hex');
      const saved=frames.get(key);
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
      const pixels=await compose(config,options);
      options.signal?.throwIfAborted();
      if(pixels.length<=maxBytes&&maxFrames>0&&!frames.has(key)){
        while(frames.size>=maxFrames||bytes+pixels.length>maxBytes){
          const oldest=frames.keys().next().value;
          bytes-=frames.get(oldest).length;
          frames.delete(oldest);
        }
        frames.set(key,pixels);
        bytes+=pixels.length;
      }
      options.onCache?.('miss');
      return pixels;
    },
    clear(){frames.clear();bytes=0;}
  };
}
