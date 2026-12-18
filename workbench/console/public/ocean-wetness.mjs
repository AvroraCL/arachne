import {swellShader} from './hull-waterline.mjs';

// Reconstruct a short drying trail from the wave phase, not a previous
// framebuffer. Seeking, out-of-order export and still renders must agree.
export const wetShader=`
uniform float seaWetness;
float waterFilm(vec3 p,float range){
  float h=p.y-seaLevel;
  float cap=min(.066*wake.w,1.38)*wakePower;
  float reach=.12+min(.95,amplitude*.46+cap*.16);
  if(h>amplitude*1.5+cap+reach)return 0.;
  float now=swell(p.xz,range).z;
  if(h<=now)return seaWetness;
  float previous=swellAt(p.xz,range,time-.72).z;
  float damp=max(now,mix(now,previous,.74));
  return seaWetness*max(1.-smoothstep(0.,reach*.58,h-now),
    .78*(1.-smoothstep(0.,reach,h-damp)));
}
vec3 filmTint(float wet){return mix(vec3(1.),vec3(.43,.52,.56),wet);}
float filmRoughness(float dry,float wet){return mix(dry,min(.17,dry),wet);}
`;

// UDIM paging may install its shader after the first render. Keep that hook
// underneath the optical finish so it cannot wrap itself on every repaint.
const finishes=new WeakMap();
export function baseShader(material){return finishes.get(material)??material;}

const fields=['time','waves','amplitude','heading','wake','fitted','hullSpans','wakePower','seaLevel','seaWetness'];
const finish=`
  vec3 spot=cameraPosition-vViewPosition*mat3(viewMatrix);
  float wet=waterFilm(spot,length(vViewPosition));
  diffuseColor.rgb*=filmTint(wet);
  roughnessFactor=filmRoughness(roughnessFactor,wet);
`;

export function createWaterFilm(uniforms){
  const active=new Map(),marker='#include <normal_fragment_begin>';
  let frame=0;
  function attach(material){
    if(!material?.isMeshStandardMaterial||material.transmission>=.01)return;
    if(active.has(material)){active.get(material).frame=frame;return;}
    const base={onBeforeCompile:material.onBeforeCompile,customProgramCacheKey:material.customProgramCacheKey,frame};
    const compile=function(shader,renderer){
      base.onBeforeCompile.call(this,shader,renderer);
      if(!shader.fragmentShader.includes(marker))return;
      for(const name of fields)shader.uniforms[name]=uniforms[name];
      shader.fragmentShader='uniform float seaLevel;\n'+swellShader+wetShader+shader.fragmentShader.replace(marker,finish+marker);
    };
    base.compile=material.onBeforeCompile=compile;
    base.key=material.customProgramCacheKey=()=>base.customProgramCacheKey.call(base)+'|water-film';
    finishes.set(material,base);active.set(material,base);
    material.needsUpdate=true;
  }
  function detach(material,base){
    if(material.onBeforeCompile===base.compile)material.onBeforeCompile=base.onBeforeCompile;
    if(material.customProgramCacheKey===base.key)material.customProgramCacheKey=base.customProgramCacheKey;
    finishes.delete(material);active.delete(material);
    // Three caches the last uniform table by material. Drop the old variants
    // before another ocean can share a program with stale time/level bindings.
    material.dispose();
    material.needsUpdate=true;
  }
  function bind(root){
    frame++;
    root?.traverseVisible(node=>{
      if(!node.isMesh)return;
      if(Array.isArray(node.material))node.material.forEach(attach);
      else attach(node.material);
    });
    for(const [m,base] of active)if(base.frame!==frame)detach(m,base);
  }
  return {bind,clear(){for(const [m,base] of active)detach(m,base);}};
}
