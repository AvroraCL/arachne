import {DataTexture,FloatType,RGBAFormat} from 'three';
import {restoreTraceAlpha} from './path-trace-display.mjs';

async function loadFilter(){
  const {loadDenoiser}=await import('/vendor/oidn-webgpu/dist/oidn.js');
  return loadDenoiser('/oidn-rt-hdr.tza',{hdr:true});
}

// Only the finished, stationary image is read back. The normal preview stays
// on screen until the neural filter finishes, even on devices without WebGPU.
export function createViewportDenoiser(renderer,refresh,load=loadFilter){
  let filter,current,unavailable=false;
  function clear(){
    current?.controller.abort();
    current?.texture?.dispose();
    current=null;
  }
  async function run(frame){
    const {target,width,height,controller:{signal}}=frame;
    try{
      filter??=load();
      const model=await filter;
      if(signal.aborted)return;
      const data=new Float32Array(width*height*4);
      await renderer.readRenderTargetPixelsAsync(target,0,0,width,height,data);
      if(signal.aborted)return;
      const {output}=await model.denoise({color:{data,width,height}},{signal});
      if(signal.aborted)return;
      const pixels=output.data;
      restoreTraceAlpha(pixels,data,true);
      frame.texture=new DataTexture(pixels,width,height,RGBAFormat,FloatType);
      frame.texture.needsUpdate=true;
    }catch(error){
      if(signal.aborted)return;
      unavailable=true;
      console.warn('WebGPU 降噪不可用，保留普通降噪',error);
    }
    refresh();
  }
  return {
    clear,
    texture(target,samples){
      if(current&&(current.target!==target||current.samples!==samples||
         current.width!==target.width||current.height!==target.height))clear();
      return current?.texture;
    },
    finish(target,samples){
      if(!current&&!unavailable){
        current={target,samples,width:target.width,height:target.height,controller:new AbortController()};
        void run(current);
      }
      return unavailable?'普通降噪':current.texture?'AI 降噪 · WebGPU':'AI 降噪中';
    },
    dispose(){
      clear();
      filter?.then(model=>model.dispose(),()=>{});
      filter=null;
    }
  };
}
