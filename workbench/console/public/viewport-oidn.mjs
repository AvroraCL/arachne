import {DataTexture,FloatType,RGBAFormat} from 'three';
import {restoreTraceAlpha} from './path-trace-display.mjs';

export async function loadFilter(guided=false){
  const {loadDenoiser}=await import('/vendor/oidn-webgpu/dist/oidn.js');
  return loadDenoiser(guided?'/oidn-rt-hdr-guided.tza':'/oidn-rt-hdr.tza',{hdr:true});
}

// At most one readback/inference per viewport. Keep showing the last result
// while the tracer accumulates, then pick up the newest complete sample.
const interval=250;
export function createViewportDenoiser(renderer,refresh,load=loadFilter){
  let filter,pending,shown,spare,unavailable=false,lastStart=-Infinity;
  function clear(){
    pending?.controller.abort();
    pending=null;
    spare=null;
    shown?.texture.dispose();
    shown=null;
    lastStart=-Infinity;
  }
  async function run(frame,target){
    const {width,height,controller:{signal}}=frame;
    try{
      // Lease the input until both the read and inference have completed.
      // An aborted job may still be writing after the next camera starts.
      const length=width*height*4;
      const data=spare?.length===length?spare:new Float32Array(length);
      spare=null;
      // Submit the read before yielding, or the next tile may overwrite it
      // while the weights load. Never feed filtered pixels into accumulation.
      const [model]=await Promise.all([
        filter??=load(),
        renderer.readRenderTargetPixelsAsync(target,0,0,width,height,data)
      ]);
      if(signal.aborted)return;
      const {output}=await model.denoise({color:{data,width,height}},{signal});
      if(signal.aborted)return;
      const pixels=output.data;
      restoreTraceAlpha(pixels,data,true);
      const texture=shown?.texture??new DataTexture(pixels,width,height,RGBAFormat,FloatType);
      texture.image.data=pixels;
      texture.needsUpdate=true;
      // A filter can return the input (or another view of its buffer).
      // That storage remains live until the displayed result changes.
      if(pixels.buffer!==data.buffer)spare=data;
      shown={texture,width,height,samples:frame.samples};
    }catch(error){
      if(signal.aborted)return;
      unavailable=true;
      clear();
      console.warn('WebGPU 降噪不可用，保留普通降噪',error);
    }
    pending=null;
    refresh();
  }
  return {
    clear,
    texture(target,samples){
      // Transparent scenes alternate between two accumulation targets.
      const frame=pending||shown;
      if(frame&&(frame.samples>samples||frame.width!==target.width||frame.height!==target.height))clear();
      return shown?.texture;
    },
    update(target,samples,final){
      if(unavailable)return '普通降噪';
      // Reducing the sample limit mid-pass can freeze a tiled frame between
      // whole samples. There will be no later tile to trigger its final pass.
      if(!pending&&shown?.samples!==samples&&(final||Number.isInteger(samples))){
        const now=performance.now();
        if(final||now-lastStart>=interval){
          lastStart=now;
          pending={samples,width:target.width,height:target.height,controller:new AbortController()};
          void run(pending,target);
        }
      }
      return !shown||(final&&shown.samples!==samples)?'OIDN 降噪中':'OIDN · WebGPU';
    },
    dispose(){
      clear();
      filter?.then(model=>model.dispose(),()=>{});
      filter=null;
    }
  };
}
