import {originalRegions,originalBuffer,rasterUV} from './wt-glb-source.mjs';

export function readOriginalModel(buffer){
  return prepareOriginal(originalRegions(buffer));
}

export function prepareOriginal(regions){
  return (encoder,slot,objects,size,includeNormal)=>{
    const {images,meshes,count,others,source}=regions(slot,objects,includeNormal);
    const {mask,check,input}=rasterUV(encoder,meshes,size);
    let pixels=0,overlap=0;
    for(const value of mask){pixels+=value&1;if(value===3)overlap++;}
    check(pixels,'当前尺寸下没有可保护的 UV 像素');
    return {mask,pixels,overlap,count,others,source,restore(material){
      images.forEach((data,plane)=>{
        if(material!==undefined&&material!==(plane!==0))return;
        input(data.length).set(data);
        check(encoder.protection_restore(plane),'无法从导入原图恢复 '+slot+' 的通道');
      });
    }};
  };
}

export async function loadOriginalModel(id,model){
  const {buffer,model:hash}=await originalBuffer(id,model);
  return {model:hash,prepare:readOriginalModel(buffer)};
}
