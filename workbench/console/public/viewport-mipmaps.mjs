import * as THREE from 'three';

// Budget CPU and GPU copies together. No generated levels or arbitrary formats.
export const maxMipBytes=128*1024**2;

export function validateChains(chains,slots,maxSize){
  if(!Array.isArray(chains)||!chains.length||chains.length>Math.min(slots.size,128))
    throw Error('需要 1 至 128 个有效材质槽');
  const seen=new Set(),validated=new Set();
  let total=0;
  for(const {slot,levels} of chains){
    if(!slots.has(slot)||seen.has(slot))throw Error('材质槽无效或重复');
    seen.add(slot);
    if(validated.has(levels))continue;
    validated.add(levels);
    if(!Array.isArray(levels)||!levels.length||levels.length>14)throw Error('Mip 层数无效');
    let previous;
    for(const level of levels){
      const {width:w,height:h,rgba}=level;
      if(!Number.isInteger(w)||!Number.isInteger(h)||Math.min(w,h)<1||Math.max(w,h)>Math.min(8192,maxSize))
        throw Error('Mip 尺寸超出限制');
      if(previous&&(previous.width*previous.height===1||
          w!==Math.max(1,previous.width>>1)||h!==Math.max(1,previous.height>>1)))
        throw Error('Mip 尺寸应逐级减半');
      if(!(rgba instanceof ArrayBuffer)||rgba.resizable||rgba.byteLength!==4*w*h)
        throw Error('需要完整的 RGBA8 缓冲区');
      total+=rgba.byteLength;
      if(total>maxMipBytes)throw Error('Mip 像素总量超过 128 MiB');
      previous=level;
    }
  }
  return total;
}

export function createMipPreview(){
  const overrides=new Map();
  function clear(){
    for(const material of new Set(overrides.values())){
      material.map.dispose();
      material.dispose();
    }
    overrides.clear();
  }
  function apply(chains,slots,maxSize,maxAnisotropy=1){
    validateChains(chains,slots,maxSize);
    clear();
    const shared=new Map();
    try{
      for(const {slot,levels} of chains){
        if(shared.has(levels)){overrides.set(slot,shared.get(levels));continue;}
        const maps=levels.map(({width,height,rgba})=>({width,height,data:new Uint8Array(rgba)}));
        const {width,height,data}=maps[0];
        const map=new THREE.DataTexture(data,width,height);
        map.mipmaps=maps;
        map.generateMipmaps=false;
        map.colorSpace=THREE.SRGBColorSpace;
        map.wrapS=map.wrapT=THREE.RepeatWrapping;
        map.magFilter=THREE.LinearFilter;
        map.minFilter=maps.length>1?THREE.LinearMipmapLinearFilter:THREE.LinearFilter;
        // Keep oblique surfaces consistent with live material preview. A single
        // supplied level must remain linear, without requesting generated mips.
        if(maps.length>1)map.anisotropy=Math.min(8,Math.max(1,maxAnisotropy));
        map.needsUpdate=true;
        overrides.set(slot,new THREE.MeshBasicMaterial({map,side:THREE.DoubleSide,toneMapped:false}));
        shared.set(levels,overrides.get(slot));
      }
    }catch(error){clear();throw error;}
  }
  function draw(root,render){
    const saved=[];
    try{
      root.traverseVisible(object=>{
        if(!object.isMesh||!object.geometry?.attributes.uv||object.userData.meshPaintPreview)return;
        const original=object.material,source=object.userData.original||object;
        const slots=source.userData.viewportOriginalMaterials;
        const replace=(material,i)=>{
          const ref=slots?.[i]||material;
          return overrides.get(ref?.userData?.sourceMaterial||ref?.name)||material;
        };
        const next=Array.isArray(original)?original.map(replace):replace(original,0);
        if(next===original)return;
        saved.push([object,original]);
        object.material=next;
      });
      render();
    }finally{for(const [object,material] of saved)object.material=material;}
  }
  return {apply,clear,draw,get active(){return overrides.size>0;}};
}
