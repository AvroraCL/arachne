import {baseShader} from './ocean-wetness.mjs';
import {tracePages} from './trace-tiles.mjs';
import * as THREE from 'three';
import {textureLayout,tileMap,udimAt,readTile} from './texture-layout.mjs';
import {updateTextureUsage} from './texture-resources.mjs';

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
// The small overview stays resident. A single high-detail window follows the
// pointer across materials. Each cell overrides one PBR channel.
export function materialPager(host,request,hitAt){
  const entries=new Map(),hooks=new WeakMap();
  let doc,focus,timer,point,stamp='',disposed=false,zoom=0,local=false,remote=false;
  const detail={value:null};
  function dropFocus(){
    if(focus?.owner.region)focus.owner.region.value.w=-1;
    focus?.controller.abort();focus=null;
    detail.value?.dispose();detail.value=null;delete host.dataset.texturePage;
  }
  function remove(name){
    const old=entries.get(name);
    if(!old)return;
    if(focus?.owner===old)dropFocus();
    old.controller.abort();old.atlas?.dispose();entries.delete(name);
  }
  function usage(){
    const textures=[],sources=[];
    local=false;remote=false;
    for(const entry of entries.values()){
      if(entry.raw&&!entry.tiles.length)local=true;
      if(entry.atlas)remote=true;
      if(entry.atlas)textures.push(entry.atlas);
      for(const map of Object.values(entry.maps||{}))textures.push(map);
      if(entry.pixels)sources.push(entry.pixels);
    }
    // A completed native map can supersede a scheduled hit test before
    // the next camera frame. No pointer or camera work remains in that case.
    if(!local&&!remote&&timer!=null){clearTimeout(timer);timer=null;}
    if(detail.value)textures.push(detail.value);
    updateTextureUsage(entries,entries.size?{textures,sources,slots:entries}:null);
  }
  async function overview(entry){
    const {pages,atlas,cols,cell,controller}=entry;
    const ctx=atlas.image.getContext('2d');
    for(const [i,t] of pages.entries()){
      if(controller.signal.aborted)return;
      const x=i%cols*cell,y=Math.floor(i/cols)*cell;
      if(t.color){ctx.fillStyle=t.color;ctx.fillRect(x,y,cell,cell);}
      else{
        const blob=await readTile(doc.id,t.asset,controller.signal,cell===128);
        const bmp=cell===128?await createImageBitmap(blob):
          await createImageBitmap(blob,{resizeWidth:cell,resizeHeight:cell,resizeQuality:'high'});
        try{if(controller.signal.aborted)return;ctx.drawImage(bmp,x,y,cell,cell);}
        finally{bmp.close();}
      }
      atlas.needsUpdate=true;request();
    }
  }
  function sync(next){
    doc=next;
    const slots=new Set([doc.source.material,...Object.keys(doc.paint.textureSets||{}),...Object.keys(doc.paint.textureLayout||{})]);
    for(const name of entries.keys())if(!slots.has(name))remove(name);
    for(const name of slots){
      const active=name===doc.source.material;
      const layout=textureLayout(doc,name),key=JSON.stringify([doc.id,active,layout]);
      const old=entries.get(name);
      if(old?.key===key)continue;
      const pages=layout.tiles.flatMap(t=>[
        ...(tileMap(t,'color')?[{...tileMap(t,'color'),number:t.number,channel:'color'}]:[]),
        ...Object.entries(t.maps??{}).map(([channel,map])=>({...map,channel,number:t.number}))
      ]);
      const cols=Math.ceil(Math.sqrt(pages.length));
      // Keep the active overview sharp after the first stroke. Bound the
      // upgraded atlas to 2048 square, leaving large sets on thumbnails.
      const cell=active&&cols<=4?Math.min(layout.size,cols===1?2048:cols===2?1024:512):128;
      remove(name);
      const entry={key,...layout,pages,cols,cell,maps:old?.maps,pixels:old?.pixels,raw:old?.raw,controller:new AbortController()};
      entries.set(name,entry);
      if(cols){
        entry.atlas=pageTexture(surface(cols*cell));
        entry.atlas.colorSpace=THREE.NoColorSpace;
        overview(entry).catch(e=>{if(!entry.controller.signal.aborted)console.warn(e.message);});
      }
      stamp='';
    }
    usage();
  }
  function source(name,maps,pixels,side){
    const e=entries.get(name);if(!e)return;
    e.maps=maps;e.pixels=pixels;
    e.raw=pixels&&side>maps?.color?.image.width?{pixels,side}:null;
    if(focus?.owner===e)dropFocus();
    stamp='';usage();
  }
  function bind(material,name,enabled,inspection=''){
    const entry=entries.get(name);
    const present=inspection?entry?.pages.some(p=>p.channel===inspection):entry?.tiles.length||entry?.raw;
    const page=enabled&&present?entry:null;
    if(page&&!page.tiles.length){
      page.repeatS=material.map?.wrapS===THREE.RepeatWrapping;
      page.repeatT=material.map?.wrapT===THREE.RepeatWrapping;
    }
    tracePages(material,inspection?null:page);
    let hook=hooks.get(material);
    if(!hook&&!page)return;
    const base=baseShader(material);
    if(!hook||hook.compile!==base.onBeforeCompile){
      const compile=base.onBeforeCompile,key=hook?.key??base.customProgramCacheKey.call(base);
      // Three may reuse a program when only the image on a tile changes.
      // Keep the uniform wrappers stable across replacements and undo.
      hook={key,region:{value:null},atlas:{value:null}};hooks.set(material,hook);
      base.customProgramCacheKey=()=>key+'|pages:'+hook.page?.cell+'|'+hook.inspection+'|'+
        (hook.page?.tiles.length?hook.page.pages.map(t=>t.channel+t.number).join(','):
          hook.page?'raw'+Number(hook.page.repeatS)+Number(hook.page.repeatT):'off');
      hook.compile=base.onBeforeCompile=function(shader,renderer){
        compile.call(this,shader,renderer);
        // Three reuses the last compiled uniform table when a cached program
        // returns. Keep these bindings even in variants that do not sample them.
        shader.uniforms.pageRegion=hook.region;
        shader.uniforms.pageDetail=detail;
        shader.uniforms.pageOverview=hook.atlas;
        const owner=hook.page;if(!owner)return;
        const {pages,cols}=owner;
        let declarations='varying vec2 tileUV;\nuniform vec4 pageRegion;\nuniform sampler2D pageDetail;\n';
        let fragment='vec2 localUV = vec2(fract(tileUV.x), 1.0-fract(1.0-tileUV.y));\n'+
          'float tileNo=1001.0+floor(tileUV.x)+10.0*floor(1.0-tileUV.y);\n'+
          'if(tileUV.x<0.0||tileUV.x>=10.0)tileNo=-2.0;\n';
        if(!owner.tiles.length){
          fragment+='tileNo=1001.0;\n';
          if(!owner.repeatS)fragment+='if(tileUV.x<0.0||tileUV.x>1.0)tileNo=-2.0;\n';
          if(!owner.repeatT)fragment+='if(tileUV.y<0.0||tileUV.y>1.0)tileNo=-2.0;\n';
        }
        if(pages.length){
          declarations+='uniform sampler2D pageOverview;\n';
          const names=new Set(pages.map(p=>p.channel));
          for(const name of names)fragment+='float cell_'+name+'=-1.0;\n';
          pages.forEach((p,i)=>fragment+='if(tileNo=='+p.number+'.0)cell_'+p.channel+'='+i+'.0;\n');
          declarations+=`vec4 udimFetch(float cell,vec2 xy){
            vec2 grid=vec2(mod(cell,${cols}.0),floor(cell/${cols}.0));
            return texture2D(pageOverview,(grid+clamp(xy,${0.5/owner.cell},${1-0.5/owner.cell}))/${cols}.0);
          }\n`;
          if(hook.inspection){
            const name=hook.inspection;
            fragment+='if(cell_'+name+'>=0.0)diffuseColor.rgb=sRGBTransferEOTF(udimFetch(cell_'+name+',localUV)).rgb;\n';
            shader.vertexShader='varying vec2 tileUV;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\ntileUV=uv;');
            shader.fragmentShader=declarations+shader.fragmentShader.replace('#include <alphamap_fragment>',fragment+'\n#include <alphamap_fragment>');
            return;
          }
          if(names.has('color'))fragment+='if(cell_color>=0.0)diffuseColor.rgb=sRGBTransferEOTF(udimFetch(cell_color,localUV)).rgb;\n';
          function override(channel,chunk,body,before=false){
            if(!names.has(channel))return;
            const mark='#include <'+chunk+'>',code='\nif(cell_'+channel+'>=0.0){vec3 pageValue=udimFetch(cell_'+channel+',localUV).rgb;'+body+'}\n';
            shader.fragmentShader=shader.fragmentShader.replace(mark,before?code+mark:mark+code);
          }
          override('alpha','alphamap_fragment','diffuseColor.a=opacity*pageValue.r;');
          override('metallic','metalnessmap_fragment','metalnessFactor=pageValue.r;');
          override('roughness','roughnessmap_fragment','roughnessFactor=pageValue.r;');
          override('emission','emissivemap_fragment','totalEmissiveRadiance=sRGBTransferEOTF(vec4(pageValue,1.0)).rgb;');
          override('ao','aomap_fragment','reflectedLight.indirectDiffuse*=pageValue.r;');
          if(names.has('normal')||names.has('height')){
            const anchor='#include <emissivemap_fragment>';
            // Derivatives must be computed outside nonuniform tile branches.
            shader.fragmentShader=shader.fragmentShader.replace(anchor,`
              vec3 qx=dFdx(-vViewPosition),qy=dFdy(-vViewPosition);
              vec2 sx=dFdx(tileUV),sy=dFdy(tileUV);
              vec3 tx=cross(qy,normal),ty=cross(normal,qx);
              vec3 axisU=tx*sx.x+ty*sy.x,axisV=tx*sx.y+ty*sy.y;
              float basisScale=inversesqrt(max(1e-16,max(dot(axisU,axisU),dot(axisV,axisV))));
              mat3 tileBasis=mat3(axisU*basisScale,axisV*basisScale,normal);
              ${anchor}`);
            override('normal','emissivemap_fragment','normal=normalize(tileBasis*(pageValue*2.0-1.0));',true);
            override('height','emissivemap_fragment',`
              vec2 stepUV=vec2(1.0/${owner.cell}.0,0.);
              vec2 grad=vec2(udimFetch(cell_height,localUV+stepUV).r,udimFetch(cell_height,localUV+stepUV.yx).r)-pageValue.rr;
              normal=normalize(normal-tileBasis*vec3(grad*${owner.cell*.05},0.0));`,true);
          }
        }
        fragment+='vec2 pageXY=(localUV-pageRegion.xy)/pageRegion.z;\n'+
          'if(tileNo==pageRegion.w&&all(greaterThanEqual(pageXY,vec2(0.0)))&&all(lessThanEqual(pageXY,vec2(1.0)))){'+
          'vec2 fade=smoothstep(vec2(0.0),vec2(0.035),min(pageXY,1.0-pageXY));'+
          'diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(pageDetail,pageXY).rgb,fade.x*fade.y);}\n';
        shader.vertexShader='varying vec2 tileUV;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\ntileUV=uv;');
        shader.fragmentShader=declarations+shader.fragmentShader.replace('#include <color_fragment>',fragment+'\n#include <color_fragment>');
      };
    }
    if(page)page.region??={value:new THREE.Vector4(0,0,1,-1)};
    hook.region.value=page?.region.value??null;
    hook.atlas.value=page?.atlas??null;
    hook.page=page;hook.inspection=inspection;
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
      const blob=await readTile(doc.id,item.asset,job.controller.signal);
      if(focus!==job)return;
      const asset=doc.paint.assets[item.asset],sx=asset.width/side,sy=asset.height/side;
      const bmp=await createImageBitmap(blob,Math.floor(x*sx),Math.floor(y*sy),Math.max(1,Math.round(edge*sx)),Math.max(1,Math.round(edge*sy)),
        {resizeWidth:edge,resizeHeight:edge,resizeQuality:'high'});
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
    if(!local&&!remote)return;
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
  return {sync,source,bind,clear,
    camera(key,projected){if(key===stamp)return;stamp=key;zoom=projected;schedule();},
    dispose(){disposed=true;clear();host.removeEventListener('pointermove',move);host.removeEventListener('pointerleave',leave);}
  };
}
