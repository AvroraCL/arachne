import {channelSpecs} from './paint-channels.mjs';

function codecSession(signal){
  signal.throwIfAborted();
  let worker;
  function send(message){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      worker??=new Worker('/texture-scalar-worker.mjs',{type:'module'});
      const abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      const clear=()=>signal.removeEventListener('abort',abort);
      worker.onerror=e=>{clear();reject(Error(e.message||'16 位瓦片编码器未启动'));};
      worker.onmessage=({data})=>{clear();if(data.error)reject(Error(data.error));else resolve(data.next??data.file);};
      try{worker.postMessage(message);}catch(e){clear();reject(e);}
    });
  }
  return {send,close:()=>worker?.terminate()};
}

// The mask worker streams a row at a time. A null result means remove the
// mask; false means a repeated stroke had no effect and needs no undo step.
export async function paintStrokeMask(side,runs,previous,reveal,signal){
  const {send,close}=codecSession(signal);
  try{
    return await send({blob:new Blob(previous?[runs,previous]:[runs]),editMask:side,split:runs.byteLength,reveal});
  }finally{close();}
}

// tilePng has already validated the file and normalized scalar R as opaque gray.
// Read only IHDR. Ordinary 8-bit edits never spawn a codec worker.
export async function depthBrush(base,channel,side,signal){
  if(new Uint8Array(await base.slice(24,25).arrayBuffer())[0]!==16)return;
  const {type,srgb}=channelSpecs[channel],rgb=type==='color';
  const {send,close}=codecSession(signal);
  let loaded=false;
  return {
    fitMask:blob=>send({blob,maskSide:side}),
    fitOverlay:rgb?undefined:blob=>send({blob,overlaySide:side}),
    repair:rgb?undefined:async(runs,mode,donor)=>{
      // Never transfer the original run buffer. Other synchronized
      // channels in the same stroke may still need it.
      let next=await send({blob:new Blob([runs]),repairSide:side,smear:mode==='smear'});
      while(next){
        signal.throwIfAborted();
        next=await send({donor:next,...await donor(next)});
      }
      return send({repairFinish:true});
    },
    async stroke(blob,opacity,mask,origin){
      if(!loaded){await send({blob:base,side,rgb,srgb});loaded=true;}
      await send({blob,opacity,mask,origin});
    },
    finish:()=>loaded?send({}):base,
    close
  };
}
