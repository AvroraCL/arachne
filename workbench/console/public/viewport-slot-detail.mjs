import {bandRows,pbrStride,readMaterialBands} from './material-frame.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';
import {classifyLiveFrameReply,packProxyBand} from './uv-selection-geometry.mjs';
import {livePaintTextureSpaces,updateLivePaintTextures,fillLivePaintTextures} from './viewport-materials.mjs';
import {Box3,Matrix4} from 'three';

// Rank only when scheduling a background upload. Project cached mesh bounds,
// not individual triangles, and clip them to the visible part of the viewport.
export function slotCoverage(model,camera){
  const areas=new Map(),box=new Box3(),mvp=new Matrix4();
  const view=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const span=(a,b)=>Math.max(0,Math.min(1,b)-Math.max(-1,a));
  model.traverseVisible(mesh=>{
    if(!mesh.isMesh||!mesh.layers.test(camera.layers))return;
    const geometry=mesh.geometry;
    if(!geometry.boundingBox)geometry.computeBoundingBox();
    box.copy(geometry.boundingBox).applyMatrix4(mvp.multiplyMatrices(view,mesh.matrixWorld));
    if(box.max.z<-1||box.min.z>1)return;
    const area=span(box.min.x,box.max.x)*span(box.min.y,box.max.y);
    if(!(area>0))return;
    for(const material of mesh.userData.viewportOriginalMaterials??[mesh.material].flat()){
      const name=material.userData.sourceMaterial||material.name;
      areas.set(name,(areas.get(name)||0)+area);
    }
  });
  return areas;
}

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

// Only flat UV fills can be identified without the owning mesh. A new
// field, projection, stroke, document binding or graph opts out by default.
const fillFields=new Set(['id','name','kind','visible','opacity','blend','channels','values',
  'x','y','scale','rotation','mask','maskEnabled','maps']);
export function flatSlotInfo(stack,assets,shape,wrap){
  if(!shape||Object.keys(stack).some(k=>k!=='layers'&&k!=='base'))return null;
  const [w,h]=shape;
  let nativeFill=w!==h,hasGrid=false;
  const layers=[];
  for(const layer of stack.layers){
    if(layer.kind!=='fill'||Object.keys(layer).some(k=>!fillFields.has(k)))return null;
    const {id,name,...content}=layer;
    layers.push(content);
    if(!layer.visible||!layer.channels?.color)continue;
    for(const key of [layer.maps?.color,layer.maskEnabled!==false&&layer.mask]){
      if(!key)continue;
      hasGrid=true;
      if(assets[key]?.width!==w||assets[key]?.height!==h)nativeFill=false;
    }
  }
  return {key:JSON.stringify([shape,wrap,stack.base,layers]),nativeFill:nativeFill&&hasGrid};
}

// Shared maps are immutable. A draft or eviction must detach before the
// quick-frame writer reuses a texture, even when its dimensions match.
export function detachSlotMaps(entries,entry){
  const maps=entry.maps;
  if(!maps)return;
  entry.maps=null;
  for(const other of entries.values())if(other.maps===maps)return;
  for(const map of Object.values(maps))map.dispose();
}

export function shareSlotDetails(entries,revision,install){
  const ready=new Map();
  for(const entry of entries.values()){
    if(entry.flat&&entry.promoted&&!entry.draft&&entry.revision===revision)
      ready.set(entry.flat.key,entry);
  }
  for(const [name,entry] of entries){
    if(!entry.flat||entry.draft||entry.revision!==revision||!entry.maps||entry.promoted||entry.attempted)continue;
    const source=ready.get(entry.flat.key);
    if(source)install(name,entry,source.maps,source.limited);
  }
}

// Evict all references together. Dropping just one would allocate a new
// preview without freeing the shared maps. Rank by combined screen area.
export function slotGroups(entries,areas){
  const groups=new Map();
  for(const [name,entry] of entries){
    if(!entry.promoted)continue;
    if(!groups.has(entry.maps))groups.set(entry.maps,{area:0,slots:[]});
    const group=groups.get(entry.maps);
    group.slots.push([name,entry]);
    group.area+=areas.get(name)||0;
  }
  return [...groups.values()].sort((a,b)=>a.area-b.area);
}

export function slotDetailPlan(shape,fits,reserve=0){
  if(!shape)return null;
  let [w,h]=shape;
  while(Math.max(w,h)>512){
    // The preview service accepts 2048 and 4096, but not 1024.
    const size=Math.max(2048,w,h);
    for(let proxy=size/2;proxy>=512;proxy/=2){
      // Spend spare space on scalar maps only after the other colors fit.
      if(fits(w,h,proxy,proxy>512?reserve:0))return {size,proxy,colorShape:[w,h]};
    }
    if(size===2048&&w===1024&&h===1024)break;
    w=Math.max(1024,w/2);h=Math.max(1024,h/2);
  }
  return null;
}

// The primary frame can be resized while the slot queue is still streaming.
// Reserve only the missing color pixels. Quick frames are already in GPU usage.
function missingColorPixels(entry){
  const image=entry.maps?.color?.image;
  return Math.max(0,entry.colorShape[0]*entry.colorShape[1]-(image?image.width*image.height:0));
}
export function slotColorReserve(entries){
  let reserve=0;
  let shared;
  for(const entry of entries.values()){
    if(!entry.colorShape||entry.draft)continue;
    if(entry.attempted){
      if(!entry.promoted||!entry.limited||shared?.has(entry.maps))continue;
      (shared??=new Set()).add(entry.maps);
    }
    reserve+=missingColorPixels(entry);
  }
  return reserve;
}

// A reduced upload can outlive the temporary pressure that caused it. Once
// previews have settled, trade only optional PBR resolution for native color.
// Never count an aliased texture twice, or evict color to fund another slot.
export function slotColorRecovery(entries,areas,revision,fits,failed){
  const groups=slotGroups(entries,areas).filter(g=>g.slots.every(([,e])=>
    e.revision===revision&&!e.draft&&e.attempted));
  const donors=groups.filter(group=>{
    const entry=group.slots[0][1];
    return entry.pixels&&entry.previewSize===512&&entry.maps.scalar.image.width>512;
  });
  for(let i=groups.length-1;i>=0;i--){
    const [name,entry]=groups[i].slots[0];
    if(!entry.limited||!entry.colorShape||!missingColorPixels(entry)||failed?.has(entry.maps))continue;
    const [w,h]=entry.colorShape,release=[];
    const plan={size:Math.max(2048,w,h),proxy:512,colorShape:[w,h]};
    if(fits(entry,w,h,512,0))return {name,entry,plan,release};
    let credit=0;
    for(const group of donors){
      const donor=group.slots[0][1];
      if(donor===entry)continue;
      const side=donor.maps.scalar.image.width;
      credit+=(side**2-512**2)*(Object.keys(donor.maps).length-1);
      release.push(group);
      if(fits(entry,w,h,512,-credit))return {name,entry,plan,release};
    }
  }
  return null;
}

// Reuse the cached quick frame and the existing Rust packer. All aliases keep
// the same color object and mip chain, including while the new maps upload.
export function shrinkSlotProxies(group,create,rebind){
  const {maps,pixels,previewSize:size,enabled}=group.slots[0][1];
  const {maps:small}=updateLivePaintTextures(null,size,[...enabled],space=>create(space,size));
  fillLivePaintTextures(pixels,size,small);
  small.color.dispose();
  for(const [key,map] of Object.entries(small)){
    if(key==='color')continue;
    maps[key].dispose();
    map.needsUpdate=true;
    maps[key]=map;
  }
  for(const [name,owner] of group.slots){
    owner.limited=true;
    rebind(name,owner);
  }
}

export function nextSlotDetail(entries,areas,revision,fits,reserve=0){
  const waiting=[...entries].filter(([,e])=>e.colorShape&&!e.draft&&!e.attempted);
  waiting.sort(([a],[b])=>(areas.get(b)||0)-(areas.get(a)||0));
  reserve+=slotColorReserve(entries);
  for(const [name,entry] of waiting){
    reserve-=missingColorPixels(entry);
    if(!entry.maps||entry.revision!==revision){
      // A fast response for a small part must not jump the upload queue.
      if(entry.view.pendingFrame())return null;
      continue;
    }
    const plan=slotDetailPlan(entry.colorShape,(...args)=>fits(entry,...args),reserve);
    if(plan)return {name,entry,plan};
  }
  return null;
}

// Read one band at a time into the Rust packer. Keep native color and filtered
// PBR maps, without retaining a second 240 MiB raw frame for each 4K set.
export async function readSlotDetail({id,revision,textureSet},{size,proxy,colorShape,nativeFill=false},channels,create,signal){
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
      packProxyBand(band,size,pbrStride,size/proxy,maps,top/bandRows,null,colorShape,nativeFill);
    });
    for(const map of Object.values(maps))map.needsUpdate=true;
    return maps;
  }catch(error){
    for(const map of Object.values(maps))map.dispose();
    throw error;
  }
}
