import {pageBindings} from './texture-page-bindings.mjs';
import * as THREE from 'three';
import {textureLayout,tileMap,udimAt,readTile} from './texture-layout.mjs';
import {updateTextureUsage} from './texture-resources.mjs';
import {resourceBudget} from './resource-budget.mjs';
import {planTexturePages} from './uv-selection-geometry.mjs';
import {channelSpecs,textureInk,textureLabel} from './paint-channels.mjs';
import {rgbBitmap,scalarBitmap} from './texture-scalar-bitmap.mjs';

const pageSide=512;
function pageTexture(canvas){
  const map=new THREE.CanvasTexture(canvas);
  map.flipY=false;map.colorSpace=THREE.SRGBColorSpace;
  map.generateMipmaps=false;map.minFilter=THREE.LinearFilter;
  return map;
}
function surface(size){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size;return canvas;
}
function usesSrgb(channel){return channel==='color'||channel==='emission';}
export function tilePages(layout,assets){
  let target=0;
  function row(tile,map,channel){
    let side=0,sourceEdge=0;
    if(map.asset){
      const asset=assets?.[map.asset],edge=tile.size??layout.size??4096;
      sourceEdge=Math.max(asset?.width||0,asset?.height||0);
      side=Math.min(sourceEdge||edge,edge);
      target=Math.max(target,side);
    }
    return {...map,number:tile.number,channel,side,sourceEdge};
  }
  const pages=layout.tiles.flatMap(t=>[
    ...(tileMap(t,'color')?[row(t,tileMap(t,'color'),'color')]:[]),
    ...Object.entries(t.maps??{}).map(([channel,map])=>row(t,map,channel))
  ]);
  // UV addresses stay distinct. Identical source pixels only need one
  // decode and one physical cell, even across disconnected UDIM tiles.
  const indices=new Map(),cells=[];
  for(const p of pages){
    // Color and emission can share a linear-light reduction. A normal
    // page from that same file must still carry its original data bytes.
    const srgb=p.sourceEdge&&usesSrgb(p.channel);
    const key=p.color?'ink:'+textureInk(p.channel,p.color):
      (channelSpecs[p.channel].type==='scalar'?'red:':srgb?'srgb:':'rgb:')+p.asset;
    if(!indices.has(key)){
      indices.set(key,cells.length);
      cells.push(p);
    }
    p.index=indices.get(key);
    p.sourceKey=key;
  }
  return {pages,cells,target,cols:Math.ceil(Math.sqrt(cells.length))};
}
function overviewTexture(cols,cell){
  const atlas=pageTexture(surface(cols*cell));
  atlas.colorSpace=THREE.NoColorSpace;
  return atlas;
}
// A repaint changes the image, not the UV-to-cell mapping. Reuse a sheet
// only when every channel still points at the same physical position.
function sameSheet(old,project,plan,cell){
  return old?.atlas&&old.project===project&&old.cell===cell&&old.cols===plan.cols&&
    old.pages.length===plan.pages.length&&old.pages.every((page,i)=>{
      const next=plan.pages[i];
      return page.number===next.number&&page.channel===next.channel&&page.index===next.index;
    });
}

async function overview(id,entry,signal,request){
  const {cells,atlas,cols,cell}=entry;
  const ctx=atlas.image.getContext('2d');
  const loaded=entry.loaded??=[];
  for(const [i,t] of cells.entries()){
    if(signal.aborted)return;
    if(loaded[i]===t.sourceKey)continue;
    const x=i%cols*cell,y=Math.floor(i/cols)*cell;
    if(t.color){ctx.fillStyle=textureInk(t.channel,t.color);ctx.fillRect(x,y,cell,cell);}
    else{
      // Each material page has its own coverage map. Ordinary UI previews
      // premultiply hidden RGB, so request the independent material variant.
      const scalar=channelSpecs[t.channel].type==='scalar';
      const preview=t.sourceEdge>cell&&usesSrgb(t.channel)?{edge:cell}:
        !scalar&&request&&cell===128?'rgb':false;
      try{
        const blob=await readTile(id,t.asset,signal,preview);
        const resize={resizeWidth:cell,resizeHeight:cell,resizeQuality:'high'};
        const bmp=preview?await createImageBitmap(blob,{colorSpaceConversion:'none'}):
          await (scalar?scalarBitmap:rgbBitmap)(blob,{...resize,signal});
        try{
          if(signal.aborted)return;
          // Clear all of the preceding edit before reusing its atlas cell.
          ctx.clearRect(x,y,cell,cell);
          ctx.drawImage(bmp,x,y,cell,cell);
        }
        finally{bmp.close();}
      }catch(cause){
        if(signal.aborted)throw cause;
        throw Error('无法载入 UDIM '+t.number+' 的'+textureLabel(t.channel)+'贴图',{cause});
      }
    }
    loaded[i]=t.sourceKey;
    if(request){atlas.needsUpdate=true;request();}
  }
  if(!request)atlas.needsUpdate=true;
}

// Static consumers await every cell before their first draw. A broken page
// aborts export instead of silently substituting the underlying paint.
export async function loadStaticPages(id,layout,plan,cell,signal){
  const entry={...plan,tiles:layout.tiles,cell,atlas:overviewTexture(plan.cols,cell)};
  try{
    await overview(id,entry,signal);
    signal.throwIfAborted();
    return entry;
  }catch(error){
    entry.atlas.dispose();
    throw error;
  }
}

// The small overview stays resident. A single high-detail window follows the
// pointer across materials. Each cell overrides one PBR channel.
export function materialPager(host,request,hitAt){
  const entries=new Map();
  let exporting=false;
  let doc,focus,timer,point,stamp='',disposed=false,zoom=0,local=false,remote=false;
  const detail={value:null},apply=pageBindings(detail);
  function dropFocus(){
    if(focus?.owner.region)focus.owner.region.value.w=-1;
    focus?.controller.abort();focus=null;
    detail.value?.dispose();detail.value=null;delete host.dataset.texturePage;
  }
  function remove(name,retainSheet=false){
    const old=entries.get(name);
    if(!old)return;
    if(focus?.owner===old)dropFocus();
    old.controller.abort();
    if(!retainSheet)old.atlas?.dispose();
    entries.delete(name);
  }
  function usage(){
    const textures=[],sources=[];
    local=false;remote=false;
    for(const entry of entries.values()){
      if(entry.raw&&!entry.overridesBase)local=true;
      if(entry.remoteDetail.size)remote=true;
      if(entry.atlas)textures.push(entry.atlas);
      for(const map of Object.values(entry.maps||{}))textures.push(map);
      if(entry.pixels)sources.push(entry.pixels);
    }
    // A completed native map can supersede a scheduled hit test before
    // the next camera frame. No pointer or camera work remains in that case.
    if(!local&&!remote&&timer!=null){clearTimeout(timer);timer=null;}
    if(detail.value)textures.push(detail.value);
    updateTextureUsage(entries,entries.size?{textures,sources,slots:entries,retryFailed}:null);
  }
  function retryFailed(){
    if(disposed||exporting)return;
    for(const entry of entries.values())if(entry.failed&&!entry.loading)load(entry);
  }
  function load(entry){
    const {signal}=entry.controller;
    entry.failed=null;entry.retry=false;
    entry.loading=overview(doc.id,entry,signal,request).catch(error=>{
      if(!signal.aborted){entry.failed=error;console.warn(error.message);}
    }).finally(()=>{entry.loading=null;});
  }
  function setExporting(enabled){
    exporting=enabled;
    if(!enabled){schedule();return;}
    clearTimeout(timer);timer=null;
    // A high-detail patch under the mouse must not travel into the film.
    if(focus){dropFocus();usage();}
    for(const entry of entries.values())if(entry.retry) {
      entry.retry=false;load(entry);
    }
  }
  async function ready(cancelled){
    const started=performance.now();
    for(;;){
      if(disposed||!exporting||cancelled())throw Error('已停止导出');
      const loading=[];
      for(const [name,entry] of entries){
        if(entry.failed){
          entry.retry=true;
          throw Error(name+'　'+entry.failed.message,{cause:entry.failed});
        }
        if(entry.loading)loading.push(entry.loading);
      }
      if(!loading.length)return;
      if(performance.now()-started>120000)throw Error('UDIM 贴图仍在加载，请稍后重试');
      // Resolve on actual decode completion. Poll only while a blocked
      // request would otherwise prevent the user cancelling an export.
      let timer;
      try{
        await Promise.race([Promise.all(loading),new Promise(resolve=>{
          timer=setInterval(()=>{
            if(disposed||!exporting||cancelled()||performance.now()-started>120000)resolve();
          },50);
        })]);
      }finally{clearInterval(timer);}
    }
  }
  let lastBudget='';
  function sync(next,materials,maxEdge=4096){
    doc=next;
    const slots=new Set([doc.source.material,...Object.keys(doc.paint.textureSets||{}),...Object.keys(doc.paint.textureLayout||{})]);
    // A detached stack remains editable, but has no mesh to sample a page.
    // Keep hidden meshes in the set so toggling visibility requires no fetch.
    if(materials)for(const name of slots)if(!materials.has(name))slots.delete(name);
    const budget=resourceBudget.gpuMiB+'/'+maxEdge;
    let changed=slots.size!==entries.size||budget!==lastBudget;
    const plans=[],sheets=[];
    for(const name of slots){
      const active=name===doc.source.material;
      const layout=textureLayout(doc,name),key=JSON.stringify([doc.id,active,layout]);
      const old=entries.get(name);
      const plan=old?.key===key?old.plan:tilePages(layout,doc.paint.assets);
      if(plan!==old?.plan)changed=true;
      plans.push({name,old,key,layout,plan});
      if(plan.cols)sheets.push({active,target:plan.target,cols:plan.cols});
    }
    if(!changed)return false;
    const sizes=sheets.length?planTexturePages(sheets,resourceBudget.gpuMiB,maxEdge):[];
    lastBudget=budget;
    for(const name of entries.keys())if(!slots.has(name))remove(name);
    let i=0;
    for(const {name,old,key,layout,plan} of plans){
      const cell=plan.cols?sizes[i++]:0;
      if(old?.key===key&&old.cell===cell)continue;
      const reuse=sameSheet(old,doc.id,plan,cell);
      remove(name,reuse);
      const entry={key,project:doc.id,...layout,plan,...plan,cell,maps:old?.maps,pixels:old?.pixels,raw:old?.raw,controller:new AbortController()};
      entry.remoteDetail=new Set(plan.pages.filter(p=>p.channel==='color'&&p.side>cell).map(p=>p.number));
      entry.overridesBase=plan.pages.some(p=>p.channel==='color'&&p.number===1001);
      entries.set(name,entry);
      if(plan.cols){
        entry.atlas=reuse?old.atlas:overviewTexture(plan.cols,cell);
        entry.loaded=reuse?old.loaded:[];
        load(entry);
      }
      stamp='';
    }
    usage();
    return true;
  }
  function source(name,maps,pixels,side){
    const e=entries.get(name);if(!e)return;
    e.maps=maps;e.pixels=pixels;
    e.raw=pixels&&side>maps?.color?.image.width?{pixels,side}:null;
    if(focus?.owner===e)dropFocus();
    stamp='';usage();
  }
  function bind(material,name,enabled,inspection='',displayOpacity=1,opaqueFallback=false){
    const entry=entries.get(name);
    const present=inspection?entry?.pages.some(p=>p.channel===inspection):
      entry?.tiles.length?entry.pages.length:entry?.raw;
    const page=enabled&&present?entry:null;
    apply(material,page,inspection,displayOpacity,opaqueFallback);
  }
  function clear(){
    clearTimeout(timer);timer=null;stamp='';dropFocus();
    for(const name of entries.keys())remove(name);
    usage();
  }
  function reset(){
    dropFocus();usage();request();
  }
  async function refine(){
    if(disposed||!doc||!entries.size)return;
    const rect=host.getBoundingClientRect();
    const hit=hitAt(...(point||[rect.left+rect.width/2,rect.top+rect.height/2]));
    const owner=entries.get(hit?.sourceMaterial||doc.source.material);
    const tile=hit&&owner&&!owner.tiles.length?{
      number:1001,
      u:owner.repeatS?hit.u-Math.floor(hit.u):Math.min(1,Math.max(0,hit.u)),
      v:owner.repeatT?hit.v-Math.floor(hit.v):Math.min(1,Math.max(0,hit.v))
    }:hit&&udimAt(hit.u,hit.v);
    const item=tile&&tileMap(owner?.tiles.find(t=>t.number===tile.number),'color');
    const raw=!item&&tile?.number===1001?owner?.raw:null;
    if(!owner?.region||!tile||(!item?.asset&&!raw)){if(focus)reset();return;}
    const side=raw?.side||owner.tiles.find(t=>t.number===tile.number)?.size||owner.size;
    if(!raw&&!owner.remoteDetail.has(tile.number)){if(focus)reset();return;}
    const edge=Math.min(side,pageSide),step=edge/2;
    const offset=v=>Math.max(0,Math.min(side-edge,Math.round((v*side-step)/step)*step));
    const x=offset(tile.u),y=offset(tile.v),key=[tile.number,x,y].join('/');
    if(focus?.owner===owner&&focus.key===key)return;
    if(raw){
      // Keep one GPU allocation while moving across cells of the same map.
      if(focus?.owner!==owner||!detail.value?.isDataTexture){
        dropFocus();
        focus={owner,key,controller:new AbortController()};
        const map=detail.value=new THREE.DataTexture(new Uint8Array(edge*edge*4),edge,edge);
        map.colorSpace=THREE.SRGBColorSpace;
        map.magFilter=map.minFilter=THREE.LinearFilter;
        usage();
      }
      focus.key=key;
      const data=detail.value.image.data,stride=raw.pixels.length/(side*side);
      for(let j=0,d=0;j<edge;j++){
        const start=((y+j)*side+x)*stride,row=raw.pixels.subarray(start,start+edge*stride);
        for(let i=0,k=0;i<edge;i++,k+=stride){
          data[d++]=row[k];data[d++]=row[k+1];data[d++]=row[k+2];data[d++]=255;
        }
      }
      detail.value.needsUpdate=true;
    }else{
      reset();
      const job=focus={owner,key,controller:new AbortController()};
      const canvas=surface(edge),ctx=canvas.getContext('2d');
      // Reduce oversized albedo in linear light, exactly as the resident
      // sheet does. Browser crop-and-resize would average encoded sRGB and
      // darken the high-detail region as the pointer moved over it.
      const {width,height}=doc.paint.assets[item.asset];
      const preview=width>side||height>side?{edge:side}:false;
      const blob=await readTile(doc.id,item.asset,job.controller.signal,preview);
      if(focus!==job)return;
      const sx=Math.min(width,side)/side,sy=Math.min(height,side)/side;
      const crop=[Math.floor(x*sx),Math.floor(y*sy),Math.max(1,Math.round(edge*sx)),Math.max(1,Math.round(edge*sy))];
      const bmp=await rgbBitmap(blob,{crop,resizeWidth:edge,resizeHeight:edge,signal:job.controller.signal});
      try{if(focus!==job)return;ctx.drawImage(bmp,0,0);}finally{bmp.close();}
      detail.value=pageTexture(canvas);usage();
    }
    host.dataset.texturePage=key;
    owner.region.value.set(x/side,y/side,edge/side,tile.number);
    request();
  }
  function schedule(){
    // Coalesce motion without indefinitely postponing a local memory read.
    // Remote UDIM decodes still wait for the pointer to settle.
    if(exporting||!local&&!remote)return;
    if(zoom<680){
      clearTimeout(timer);timer=null;
      if(focus)reset();
      return;
    }
    if(local&&timer!=null)return;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      timer=null;
      refine().catch(e=>{if(e.name!=='AbortError'){reset();console.warn(e.message);}});
    },local?32:130);
  }
  function move(e){point=[e.clientX,e.clientY];schedule();}
  function leave(){point=null;schedule();}
  host.addEventListener('pointermove',move);host.addEventListener('pointerleave',leave);
  return {sync,source,bind,clear,ready,setExporting,
    camera(key,projected){if(key===stamp)return;stamp=key;zoom=projected;schedule();},
    dispose(){disposed=true;clear();host.removeEventListener('pointermove',move);host.removeEventListener('pointerleave',leave);}
  };
}
