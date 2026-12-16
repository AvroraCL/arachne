import {loadOriginalModel} from './wt-original-source.mjs';

let cache;
self.onmessage=async({data:{id,slot,size,objects,normal}})=>{
  try{
    cache??=Promise.all([loadOriginalModel(id),fetch('/chromove-dds.wasm').then(async res=>{
      if(!res.ok)throw Error('请先启用战雷涂装导出插件');
      return (await WebAssembly.instantiate(await res.arrayBuffer())).instance.exports;
    })]);
    const [{model,prepare},encoder]=await cache;
    const {mask,pixels,overlap,count,others}=prepare(encoder,slot,objects,size,normal);
    // Reduce by union instead of sampling so one-pixel islands remain visible.
    const preview=new Uint8Array(512*512);
    const canvas=new OffscreenCanvas(size,size),g=canvas.getContext('2d');
    const strip=g.createImageData(size,32),rgba=new Uint32Array(strip.data.buffer);
    for(let y=0;y<size;y+=32){
      for(let i=0;i<rgba.length;i++){
        const bits=mask[y*size+i];
        rgba[i]=bits&1?0xffffffff:0xff000000;
        if(bits&1)preview[Math.floor((y+Math.floor(i/size))*512/size)*512+Math.floor((i%size)*512/size)]|=bits;
      }
      g.putImageData(strip,0,y);
    }
    const png=await canvas.convertToBlob();
    postMessage({preview,png,pixels,overlap,count,others,model},[preview.buffer]);
  }catch(error){cache=null;postMessage({error:error.message});}
};
