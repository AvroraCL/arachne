import {channelSpecs} from './paint-channels.mjs';

// tilePng has already validated the file and normalized R as opaque gray.
// Read only IHDR. Ordinary 8-bit edits never spawn a codec worker.
export async function scalarBrush(base,channel,side,signal){
  if(channelSpecs[channel].type!=='scalar'||new Uint8Array(await base.slice(24,25).arrayBuffer())[0]!==16)return;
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
      worker.onmessage=({data})=>{clear();if(data.error)reject(Error(data.error));else resolve(data.file);};
      try{worker.postMessage(message);}catch(e){clear();reject(e);}
    });
  }
  return {
    async stroke(blob,opacity,mask){
      if(!worker)await send({blob:base,side});
      await send({blob,opacity,mask});
    },
    finish:()=>worker?send({}):base,
    close:()=>worker?.terminate()
  };
}
