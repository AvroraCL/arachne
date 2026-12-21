import {originalBuffer,originalRegions} from './wt-glb-source.mjs';
import {inventory,render} from './wt-assist-core.mjs';

let scene,engine,latest;
function maskCanvas(mask,[w,h]){
  const canvas=new OffscreenCanvas(w,h),g=canvas.getContext('2d');
  const strip=g.createImageData(w,32),rgba=new Uint32Array(strip.data.buffer);
  for(let y=0;y<h;y+=32){
    for(let i=0;i<rgba.length;i++)rgba[i]=mask[y*w+i]&128?0xffffffff:0xff000000;
    g.putImageData(strip,0,y);
  }
  return canvas;
}
self.onmessage=async({data})=>{
  const {seq,type}=data;
  try{
    if(type==='load'){
      const [{buffer,model},wasm]=await Promise.all([originalBuffer(data.id,data.model),fetch('/chromove-dds.wasm')]);
      if(!wasm.ok)throw Error('无法读取战雷计算内核');
      engine=(await WebAssembly.instantiate(await wasm.arrayBuffer())).instance.exports;
      scene=inventory(engine,originalRegions(buffer),data.slot,data.protectedNames);
      postMessage({type,model,...scene});
    }else if(type==='draw'){
      latest=null;
      const {mask,...result}=render(engine,scene,data.params);
      latest={mask,seq};
      postMessage({type,seq,...result},[result.objects.buffer,result.rgba.buffer]);
    }else if(type==='save'){
      if(!latest||latest.seq!==seq)throw Error('预览已变化，请重新确认');
      const png=await maskCanvas(latest.mask,scene.size).convertToBlob();
      postMessage({type,seq,png});
    }
  }catch(error){postMessage({type,seq,error:error.message});}
};
