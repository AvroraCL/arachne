import {bandRows,pbrStride,readMaterialBands} from './material-frame.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';
import {classifyLiveFrameReply,packProxyBand} from './uv-selection-geometry.mjs';
import {livePaintTextureSpaces} from './viewport-materials.mjs';

// Secondary sets have no document-sized frame of their own in the viewport.
// Estimate the visible image density, stopping at a fully opaque flat coat.
export function slotColorShape(stack,assets,layout,maxSize){
  if(layout.tiles.length)return null;
  let width=512,height=512;
  for(let i=stack.layers.length-1;i>=0;i--){
    const l=stack.layers[i];
    if(!layerIsVisible(stack.layers,l)||!l.opacity||!l.channels?.color)continue;
    const mask=l.maskEnabled!==false&&l.mask;
    for(const key of [l.maps?.color,l.image,mask]){
      const asset=assets?.[key];
      if(!asset)continue;
      if(l.kind==='decal'&&key===l.image&&l.space==='uv'&&l.scale>0){
        const density=Math.max(asset.width,asset.height)/l.scale;
        const u=density/Math.abs(l.uvScale?.[0]||1),v=density/Math.abs(l.uvScale?.[1]||1);
        const angle=(l.rotation||0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
        width=Math.max(width,Math.round(Math.hypot(u*c,v*s)));
        height=Math.max(height,Math.round(Math.hypot(u*s,v*c)));
      }else{
        width=Math.max(width,asset.width);
        height=Math.max(height,asset.height);
      }
    }
    if(l.kind==='fill'&&l.opacity===1&&l.blend==='normal'&&!mask&&!l.maps?.color&&
       !l.maskEffects?.length&&!l.maskStrokes?.length&&!l.layerEffects?.length&&!l.parentId)break;
  }
  const cap=[4096,2048,1024,512].find(n=>n<=layout.size&&n<=maxSize)??512;
  if(cap<=512||Math.max(width,height)<=512)return null;
  const extent=n=>Math.min(cap,n>2048?4096:n>1024?2048:1024);
  const side=extent(Math.max(width,height));
  return [Math.max(side/2,extent(width)),Math.max(side/2,extent(height))];
}

export function slotDetailPlan(shape,fits){
  if(!shape)return null;
  let [w,h]=shape;
  while(Math.max(w,h)>512){
    // The preview service accepts 2048 and 4096, but not 1024.
    const size=Math.max(2048,w,h);
    for(let proxy=size/2;proxy>=512;proxy/=2){
      if(fits(w,h,proxy))return {size,proxy,colorShape:[w,h]};
    }
    if(size===2048&&w===1024&&h===1024)break;
    w=Math.max(1024,w/2);h=Math.max(1024,h/2);
  }
  return null;
}

// Read one band at a time into the Rust packer. Keep native color and filtered
// PBR maps, without retaining a second 240 MiB raw frame for each 4K set.
export async function readSlotDetail({id,revision,textureSet},{size,proxy,colorShape},channels,create,signal){
  const response=await fetch('/api/projects/'+id+'/paint/live',{
    method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify({revision,textureSet,uvGuide:true,resolution:size,format:'pbr8'})
  });
  if(!response.ok||response.status===204||!response.body||
      classifyLiveFrameReply(response.headers,size,revision)!=='full'){
    await response.body?.cancel();
    throw Error('材质预览修订或尺寸不一致');
  }
  const maps={};
  try{
    for(const [key,space] of Object.entries(livePaintTextureSpaces(channels)))
      maps[key]=key==='color'?create(space,...colorShape):create(space,proxy);
    await readMaterialBands(response.body,size,pbrStride,(band,top)=>{
      signal.throwIfAborted();
      packProxyBand(band,size,pbrStride,size/proxy,maps,top/bandRows,null,colorShape);
    });
    for(const map of Object.values(maps))map.needsUpdate=true;
    return maps;
  }catch(error){
    for(const map of Object.values(maps))map.dispose();
    throw error;
  }
}
