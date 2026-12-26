import {originalBuffer,originalRegions} from './wt-glb-source.mjs';
import {inventory,render,panelImage} from './wt-assist-core.mjs';

import {scanVehicle} from './wt-vehicle-scan.mjs';
import {inspectDDS} from './wt-quality.mjs';
let proof,proofId;
let scene,engine,latest,project,photoId,maskKey,existing,regions,aspect;

async function readMask({asset,channel},size){
  if(!/^[0-9a-f]{64}$/.test(asset))throw Error('找不到蒙版素材');
  const response=await fetch('/api/projects/'+project+'/paint/assets/'+asset);
  if(!response.ok)throw Error('工程蒙版不可用');
  const image=await decode(await response.blob(),size);
  if(channel===-1)return image.data;
  const gray=new Uint8Array(image.width*image.height);
  for(let i=0;i<gray.length;i++)gray[i]=image.data[4*i+channel];
  return gray;
}

async function decode(blob,expected){
  const image=await createImageBitmap(blob,{premultiplyAlpha:'none'});
  try{
    const {width:w,height:h}=image;
    if(w>4096||h>4096)throw Error('请使用长边不超过 4096 的图片');
    if(expected&&(w!==expected[0]||h!==expected[1]))throw Error('蒙版尺寸与原 UV 输出不符');
    const g=new OffscreenCanvas(w,h).getContext('2d');
    g.drawImage(image,0,0);
    return g.getImageData(0,0,w,h);
  }finally{image.close();}
}
async function prepare(data){
  const p=data.params;
  if(p.kind!==6){proof=proofId=null;}
  if(p.kind===4&&data.file){
    if(photoId!==data.photoId){
      const image=await decode(data.file);
      panelImage(engine,image.width,image.height,image.data);
      const ratio=Math.min(1,1536/Math.max(image.width,image.height));
      const src=new OffscreenCanvas(image.width,image.height);
      src.getContext('2d').putImageData(image,0,0);
      const thumb=new OffscreenCanvas(Math.max(1,Math.round(image.width*ratio)),Math.max(1,Math.round(image.height*ratio)));
      const ctx=thumb.getContext('2d');
      ctx.drawImage(src,0,0,thumb.width,thumb.height);
      const thumbnail=ctx.getImageData(0,0,thumb.width,thumb.height);
      aspect=image.width/image.height;
      postMessage({type:'art',photoId:data.photoId,thumbnail},[thumbnail.data.buffer]);
      photoId=data.photoId;
    }
    p.photo=true;
  }else if(photoId!=null){
    engine.assist_image(0,0);photoId=null;
  }
  if(p.kind===6){
    if(!data.file||data.file.size>128+scene.size[0]*scene.size[1]*6+256)throw Error('请核对成品 DDS 文件及尺寸');
    if(!proof||proofId!==data.photoId){
      proof=inspectDDS(engine,scene.size,new Uint8Array(await data.file.arrayBuffer()),data.file.name);
      proofId=data.photoId;
    }
    p.dds=proof;
  }
  if(p.kind===5){
    if(!/^[0-9a-f]{64}$/.test(data.asset))throw Error('请选择同尺寸、未变换的原始蒙版');
    if(maskKey!==data.asset){
      existing=await readMask({asset:data.asset,channel:0},scene.size);maskKey=data.asset;
    }
    p.existing=existing;
  }
}
function maskCanvas(mask,[w,h],atlas){
  const canvas=new OffscreenCanvas(w,h),g=canvas.getContext('2d');
  const strip=g.createImageData(w,32),rgba=new Uint32Array(strip.data.buffer);
  for(let y=0;y<h;y+=32){
    if(atlas)strip.data.set(atlas.subarray(y*w*4,(y+32)*w*4));
    else for(let i=0;i<rgba.length;i++)rgba[i]=0xff000000|(mask[y*w+i]*0x010101);
    g.putImageData(strip,0,y);
  }
  return canvas;
}
self.onmessage=async({data})=>{
  const {seq,type}=data;
  try{
    if(type==='scan'){
      if(!regions){
        const {buffer}=await originalBuffer(data.id,data.model);
        regions=originalRegions(buffer);project=data.id;
        const wasm=await fetch('/chromove-dds.wasm');
        engine=(await WebAssembly.instantiate(await wasm.arrayBuffer())).instance.exports;
      }
      await scanVehicle(engine,regions,data.jobs,readMask,row=>postMessage({type,seq,row},row.rgba?[row.rgba.buffer,row.original.buffer]:[]),data.detail);
      postMessage({type,seq,done:true});
    }else if(type==='load'){
      const [{buffer,model},wasm]=await Promise.all([originalBuffer(data.id,data.model),fetch('/chromove-dds.wasm')]);
      if(!wasm.ok)throw Error('无法读取战雷计算内核');
      engine=(await WebAssembly.instantiate(await wasm.arrayBuffer())).instance.exports;
      project=data.id;
      scene=inventory(engine,originalRegions(buffer),data.slot,data.protectedNames);
      postMessage({type,model,...scene});
    }else if(type==='draw'){
      latest=null;
      await prepare(data);
      const {mask,atlas,coverage,...result}=render(engine,scene,data.params);
      if(result.pixels)latest={coverage,atlas,seq};
      const buffers=[result.objects.buffer,result.rgba.buffer];
      if(result.fittingIds)buffers.push(result.fittingIds.buffer);
      if(result.drag){
        result.drag.aspect=aspect;
        buffers.push(result.drag.risk.buffer,result.drag.xy.buffer,result.drag.shade.buffer,result.drag.valid.buffer);
      }
      postMessage({type,seq,...result},buffers);
    }else if(type==='save'){
      if(!latest||latest.seq!==seq)throw Error('预览已变化，请重新确认');
      const png=await maskCanvas(latest.coverage,scene.size,latest.atlas).convertToBlob();
      postMessage({type,seq,png});
    }
  }catch(error){postMessage({type,seq,error:error.message});}
};
