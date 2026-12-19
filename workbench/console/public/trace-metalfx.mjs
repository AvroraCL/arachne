import * as T from 'three';

// Keep all images in GL row order throughout the round trip. Metal therefore
// sees vertically flipped frames, motion and jitter in that same convention.
export function createMetalResolve(width,height){
  const url='/api/animation/metalfx';
  const headers={'x-arachne-metalfx':crypto.randomUUID(),'x-output-width':String(width),'x-output-height':String(height)};
  const output=new T.DataTexture(null,width,height,T.RGBAFormat,T.HalfFloatType);
  const controller=new AbortController();
  let motion,raw,started=false;
  return {
    async render(renderer,target,filtered,offset,reset){
      const {width:w,height:h,textures}=target;
      const length=w*h*4;
      motion??=new Float32Array(length);
      const reads=[renderer.readRenderTargetPixelsAsync(target,0,0,w,h,motion,undefined,textures.length-1)];
      let rgba=filtered?.image.data;
      if(!rgba){
        raw??=new Float32Array(length);
        rgba=raw;
        reads.push(renderer.readRenderTargetPixelsAsync(target,0,0,w,h,rgba,undefined,0));
      }
      await Promise.all(reads);
      const body=new Blob([Uint8Array.of(Number(reset)),new Float32Array([offset.x,offset.y]),rgba,motion],
        {type:'application/octet-stream'});
      started=true;
      const response=await fetch(url,{method:'POST',headers,body,signal:controller.signal});
      if(!response.ok){
        const error=await response.json().catch(()=>null);
        throw Error(error?.error||'MetalFX 重建失败，请改用均衡模式');
      }
      const buffer=await response.arrayBuffer();
      if(buffer.byteLength!==width*height*8)throw Error('MetalFX 输出帧不完整');
      output.image.data=new Uint16Array(buffer);
      output.needsUpdate=true;
      return output;
    },
    dispose(){
      controller.abort();
      output.dispose();
      if(started)fetch(url,{method:'DELETE',headers,keepalive:true}).catch(()=>{});
    }
  };
}
