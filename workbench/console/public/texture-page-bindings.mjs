import {baseShader} from './ocean-wetness.mjs';
import {tracePages} from './trace-tiles.mjs';
import * as THREE from 'three';

// Reuse Three's diffuse, sheen, clearcoat and specular occlusion response.
// A local AO is an absolute replacement, not a second attenuation pass.
function pageOcclusion(){
  const source=THREE.ShaderChunk.aomap_fragment;
  const match=source.match(/^\s*#ifdef USE_AOMAP\b[\s\S]*?float ambientOcclusion = ([^;]+);([\s\S]*)#endif\s*$/);
  if(!match)throw Error('实时渲染环境遮蔽接口已变化');
  return `{
    float ambientOcclusion=1.;
    #ifdef USE_AOMAP
      ambientOcclusion=${match[1]};
    #endif
    if(cell_ao>=0.)ambientOcclusion=udimFetch(cell_ao,localUV).r;
    ${match[2]}
  }`;
}

// Page selection and per-channel overrides are identical in the live viewport
// and in photo exports. Only the live viewport follows the cursor for detail.
export function pageBindings(detail={value:null}){
  const hooks=new WeakMap();
  return function bind(material,page,inspection='',displayOpacity=1,opaqueFallback=false){
    if(page&&!page.tiles.length){
      page.repeatS=material.map?.wrapS===THREE.RepeatWrapping;
      page.repeatT=material.map?.wrapT===THREE.RepeatWrapping;
    }
    tracePages(material,inspection?null:page,displayOpacity,opaqueFallback);
    let hook=hooks.get(material);
    if(!hook&&!page)return;
    const base=baseShader(material);
    if(!hook||hook.compile!==base.onBeforeCompile){
      const compile=base.onBeforeCompile,key=hook?.key??base.customProgramCacheKey.call(base);
      // Three may reuse a program when only the image on a tile changes.
      // Keep the uniform wrappers stable across replacements and undo.
      hook={key,displayOpacity:{value:1},opaqueFallback:{value:false},region:{value:null},atlas:{value:null}};hooks.set(material,hook);
      base.customProgramCacheKey=()=>key+'|pages:'+hook.page?.cell+'|'+hook.inspection+'|'+
        (hook.page?.tiles.length?hook.page.pages.map(t=>t.channel+t.number+'='+t.index).join(','):
          hook.page?'raw'+Number(hook.page.repeatS)+Number(hook.page.repeatT):'off');
      hook.compile=base.onBeforeCompile=function(shader,renderer){
        compile.call(this,shader,renderer);
        // Three reuses the last compiled uniform table when a cached program
        // returns. Keep these bindings even in variants that do not sample them.
        shader.uniforms.pageRegion=hook.region;
        shader.uniforms.pageOpacity=hook.displayOpacity;
        shader.uniforms.pageOpaque=hook.opaqueFallback;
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
          for(const p of pages)fragment+='if(tileNo=='+p.number+'.0)cell_'+p.channel+'='+p.index+'.0;\n';
          declarations+=`vec4 udimFetch(float cell,vec2 xy){
            vec2 grid=vec2(mod(cell,${cols}.0),floor(cell/${cols}.0));
            return texture2D(pageOverview,(grid+clamp(xy,${0.5/owner.cell},${1-0.5/owner.cell}))/${cols}.0);
          }\n`;
          if(hook.inspection){
            const name=hook.inspection;
            // The override follows Three's color fragment. Restore only
            // the vertex factor that belongs to this inspected channel.
            fragment+='if(cell_'+name+'>=0.0){vec4 inspected=udimFetch(cell_'+name+',localUV);\n';
            if(name==='alpha')fragment+='#ifdef USE_COLOR_ALPHA\ninspected.rgb*=vColor.a;\n#endif\n';
            fragment+='diffuseColor.rgb=sRGBTransferEOTF(inspected).rgb;\n';
            if(name==='color')fragment+='#if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)\ndiffuseColor.rgb*=vColor.rgb;\n#endif\n';
            fragment+='}\n';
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
          if(names.has('alpha')){
            declarations+='uniform float pageOpacity; uniform bool pageOpaque;\n';
            const mark='#include <alphamap_fragment>';
            shader.fragmentShader=shader.fragmentShader.replace(mark,mark+`
              if(cell_alpha>=0. || pageOpaque){
                diffuseColor.a=pageOpacity;
                if(cell_alpha>=0.)diffuseColor.a*=udimFetch(cell_alpha,localUV).r;
                #ifdef USE_COLOR_ALPHA
                  diffuseColor.a*=vColor.a;
                #endif
              }
            `);
          }
          override('metallic','metalnessmap_fragment','metalnessFactor=pageValue.r;');
          override('roughness','roughnessmap_fragment','roughnessFactor=pageValue.r;');
          override('emission','emissivemap_fragment','totalEmissiveRadiance=sRGBTransferEOTF(vec4(pageValue,1.0)).rgb;');
          if(names.has('ao'))shader.fragmentShader=shader.fragmentShader.replace('#include <aomap_fragment>',pageOcclusion());
          if(names.has('normal')||names.has('height')){
            const anchor='#include <emissivemap_fragment>';
            // Derivatives must be computed outside nonuniform tile branches.
            shader.fragmentShader=shader.fragmentShader.replace(anchor,`
              vec3 qx=dFdx(-vViewPosition),qy=dFdy(-vViewPosition);
              vec2 sx=dFdx(tileUV),sy=dFdy(tileUV);
              vec3 tileNormal=${names.has('normal')?'cell_normal>=0.?nonPerturbedNormal:normal':'normal'};
              vec3 tx=cross(qy,tileNormal),ty=cross(tileNormal,qx);
              vec3 axisU=tx*sx.x+ty*sy.x,axisV=tx*sx.y+ty*sy.y;
              float basisScale=inversesqrt(max(1e-16,max(dot(axisU,axisU),dot(axisV,axisV))));
              mat3 tileBasis=mat3(axisU*basisScale,axisV*basisScale,tileNormal);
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
    hook.displayOpacity.value=displayOpacity;
    hook.opaqueFallback.value=opaqueFallback;
    hook.region.value=page?.region.value??null;
    hook.atlas.value=page?.atlas??null;
    hook.page=page;hook.inspection=inspection;
  };
}
