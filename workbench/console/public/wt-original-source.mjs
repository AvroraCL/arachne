import {originalRegions,originalBuffer} from './wt-glb-source.mjs';

export function readOriginalModel(buffer){
  const regions=originalRegions(buffer);
  return (encoder,slot,objects,size,includeNormal)=>{
    const {images,meshes,count,others,source}=regions(slot,objects,includeNormal);
    const check=(ok,msg)=>{if(!ok)throw Error(msg);};
    const [width,height]=Array.isArray(size)?size:[size,size];
    const ptr=encoder.protection_rect(width,height);
    check(ptr,'保护蒙版尺寸无效');
    function input(length){
      const addr=encoder.protection_buffer(length);
      check(addr,'原始数据块过大');
      return new Uint8Array(encoder.memory.buffer,addr,length);
    }
    for(const {uv,indices,protect} of meshes){
      const dest=input(uv.length+indices.length);
      dest.set(uv);dest.set(indices,uv.length);
      check(encoder.protection_mesh(uv.length,protect),'UV 或三角形索引无效，已停止保护');
    }
    const mask=new Uint8Array(encoder.memory.buffer,ptr,width*height);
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
