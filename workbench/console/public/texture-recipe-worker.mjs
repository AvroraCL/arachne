// Keep codec scratch memory and the mip chain out of the editor. One worker per file.
import {readMaterialBands,bandRows,pbrStride} from './material-frame.mjs';

async function encode({id,revision,textureSet,side,lanes,overrides,mode}){
  const {encoder:e}=await import('./texture-codec.mjs');
  const input=e.recipe_begin(side,lanes);
  if(!input)throw Error('模板分辨率或通道无效');
  if((lanes&0x7f7f7f7f)!==0x0f0f0f0f){
    const resolution=side===512?512:4096;
    const {reduceMaterial}=side===resolution?{}:await import('./uv-selection-geometry.mjs');
    const response=await fetch('/api/projects/'+id+'/paint/live',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision,textureSet,tileBase:true,resolution,format:'pbr8'})});
    if(response.status===204)throw Error('工程已更新，请重新导出');
    if(!response.ok)throw Error((await response.json()).error||'合成失败');
    await readMaterialBands(response.body,resolution,pbrStride,(band,top)=>{
      const bytes=reduceMaterial?reduceMaterial(band,resolution,side,bandRows):band;
      new Uint8Array(e.memory.buffer,input,bytes.length).set(bytes);
      if(!e.recipe_rows(top*side/resolution,bandRows*side/resolution))throw Error('模板分块顺序无效');
    });
  }
  for(const {blob,lanes} of overrides){
    const ptr=e.recipe_source(blob.size);
    if(!ptr)throw Error('单张源贴图超过编码器容量');
    new Uint8Array(e.memory.buffer,ptr,blob.size).set(new Uint8Array(await blob.arrayBuffer()));
    if(!e.recipe_overlay(lanes))throw Error('瓦片尺寸或 PNG 通道无效');
  }
  const ptr=e.recipe_finish(mode);
  if(!ptr)throw Error('模板编码失败');
  return new Blob([new Uint8Array(e.memory.buffer,ptr,e.recipe_len())],{type:mode<3?'image/png':'image/vnd-ms.dds'});
}
self.onmessage=({data})=>encode(data).then(file=>postMessage({file})).catch(e=>postMessage({error:e.message}));
