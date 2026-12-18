// Three's Reflector owns the clipped mirror camera and its half-float target.
// Only the surface displacement and optical response are specific to Arachne.
import {swellShader,hullWaterline} from './hull-waterline.mjs';
import {createWaterFilm} from './ocean-wetness.mjs';
import {waterSurface} from './ocean-surface.mjs';
import {oceanOptics} from './world-texture.mjs';
import {findHull,syncTrail} from './wake-history.mjs';
import * as T from 'three';
import {Reflector} from 'three/addons/objects/Reflector.js';
import {processRenderLighting} from './uv-selection-geometry.mjs';

const vertexShader=`
#include <common>
#include <shadowmap_pars_vertex>
${swellShader}
uniform mat4 textureMatrix;
varying vec4 mirror;
varying vec3 surface;
void main(){
  vec2 local=position.xy*vec2(1.,-1.);
  float r=max(abs(local.x),abs(local.y));
  // Concentrate geometry near the camera; sample phases in world space.
  vec2 p=cameraPosition.xz+local*(155.+26000.*pow(r,6.));
  vec3 slope=swell(p,length(vec3(p.x,modelMatrix[3].y,p.y)-cameraPosition));
  surface=vec3(p.x,modelMatrix[3].y+slope.z,p.y);
  mirror=textureMatrix*vec4(p.x,-p.y,0.,1.);
  vec4 worldPosition=vec4(surface,1.);
  vec3 transformedNormal=mat3(viewMatrix)*normalize(vec3(-slope.x,1.,-slope.y));
  #include <shadowmap_vertex>
  gl_Position=projectionMatrix*viewMatrix*worldPosition;
}`;

export {waterSurface};

const fragmentShader=`
#include <common>
#include <packing>
#include <shadowmap_pars_fragment>
uniform bool receiveShadow;
#include <shadowmask_pars_fragment>
uniform sampler2D tDiffuse;
${swellShader}
${waterSurface}
varying vec4 mirror;
varying vec3 surface;
void main(){
  vec3 n,sea;
  float fresnel;
  // Mesh spacing expands at altitude. Evaluate the analytic normal per pixel
  // so that a wide shot does not stretch small waves into radial triangles.
  vec3 slope=swell(surface.xz,length(cameraPosition-surface));
  vec2 dx=dFdx(surface.xz),dy=dFdy(surface.xz);
  float pixel=sqrt(abs(dx.x*dy.y-dx.y*dy.x));
  waterLight(surface,slope,normalize(cameraPosition-surface),getShadowMask(),pixel,n,fresnel,sea);
  vec2 uv=mirror.xy/max(.00001,mirror.w);
  vec2 warp=(viewMatrix*vec4(n-vec3(0.,1.,0.),0.)).xy;
  sea+=fresnel*texture2D(tDiffuse,clamp(uv+warp*.075,.002,.998)).rgb;
  gl_FragColor=vec4(sea,1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// One immutable CPU tile per page. Each owner keeps a disposable GPU texture.
let tile;
export function waterUniforms(settings,sun,skyStrength=1,texture){
  const {wind,direction,height,foam,wakeFoam,swell,detail,waterColor,level,wetness}={...oceanOptics,...settings};
  const {waves,ripples}=processRenderLighting({operation:'waves',wind,direction,swell,spectrum:!tile});
  if(!tile)tile=Uint8Array.fromBase64?Uint8Array.fromBase64(ripples):Uint8Array.from(atob(ripples),c=>c.charCodeAt(0));
  const map=texture??new T.DataTexture(tile,256,256);
  if(!texture){
    map.wrapS=map.wrapT=T.RepeatWrapping;map.generateMipmaps=true;
    map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;
  }
  const theta=T.MathUtils.degToRad(direction);
  const u={seaWetness:wetness,seaLevel:level,wakePower:1,wakeFoam:wakeFoam??foam,detail,waterColor:new T.Color(waterColor),
    skyStrength,trailBounds:new T.Vector4(),fitted:false,hullSpans:Array.from({length:33},()=>new T.Vector2()),trailCount:-1,sternPath:Array.from({length:25},()=>new T.Vector4()),time:0,amplitude:height,wind,foam,along:new T.Vector2(Math.sin(theta),Math.cos(theta)),
    sunDir:sun.position.clone().sub(sun.target.position).normalize(),
    sunColor:sun.color.clone().multiplyScalar(sun.intensity),wake:new T.Vector4(0,0,0,0),
    heading:new T.Vector2(),ripples:map,waves:waves.map(w=>new T.Vector4(...w))};
  return Object.fromEntries(Object.entries(u).map(([key,value])=>[key,{value}]));
}

export function hullObjects(root){
  const entries=new Map();
  root?.traverseVisible(node=>{
    const data=(node.userData.original||node).userData,id=data.modelingObject;
    if(Number.isInteger(id))entries.set(id,data.modelingLabel||node.name||String(id));
  });
  return entries;
}

// Pose transforms are temporary. Resolve the hull while drawPose still owns the scene.
export function resolveWake(wake,root,level){
  if(wake?.anchor==null)return wake;
  const hull=findHull(root,wake.anchor);
  if(!hull)return null;
  hull.updateWorldMatrix(true,false);
  const result=processRenderLighting({operation:'wake',wake,matrix:hull.matrixWorld.elements});
  const section=hullWaterline(hull,wake,level);
  if(!section||!result)return result;
  const angle=T.MathUtils.degToRad(result.heading),scale=result.length/wake.length;
  const shift=(section.bow+section.stern)*.5*scale;
  return {...result,x:result.x+Math.sin(angle)*shift,z:result.z+Math.cos(angle)*shift,
    length:(section.bow-section.stern)*scale,profile:section.profile};
}

export function syncWake(u,wake){
  u.fitted.value=!!wake?.profile;
  if(wake?.profile)wake.profile.forEach((pair,i)=>u.hullSpans.value[i].fromArray(pair));
  if(!wake){u.wake.value.set(0,0,0,0);return;}
  const angle=T.MathUtils.degToRad(wake.heading);
  u.heading.value.set(Math.sin(angle),Math.cos(angle));
  u.wake.value.set(wake.x,wake.z,wake.length,wake.beam);
}

export function createOcean(settings,sun,skyStrength){
  const values=waterUniforms(settings,sun,skyStrength);
  const uniforms={...T.UniformsLib.lights,...Reflector.ReflectorShader.uniforms};
  for(const key of Object.keys(values))uniforms[key]={value:null};
  const mesh=new Reflector(new T.PlaneGeometry(2,2,256,256),{textureWidth:768,textureHeight:512,
    multisample:0,shader:{name:'ArachneOcean',uniforms,vertexShader,fragmentShader}});
  mesh.material.lights=true;
  mesh.receiveShadow=true;
  // The mirror samples scene radiance like a traced reflection. Exposure of
  // the visible backdrop is independent. Restore it even on a failed pass.
  const mirrorPass=mesh.onBeforeRender;
  mesh.onBeforeRender=function(renderer,scene,...args){
    const previous=scene.backgroundIntensity;
    if(scene.background?.isTexture&&scene.background===scene.environment)
      scene.backgroundIntensity=scene.environmentIntensity;
    try{return mirrorPass.call(this,renderer,scene,...args);}
    finally{scene.backgroundIntensity=previous;}
  };
  const u=mesh.material.uniforms;
  Object.assign(u,values);
  syncWake(u,settings.wake);
  mesh.rotation.x=-Math.PI/2;mesh.position.y=settings.level;mesh.frustumCulled=false;
  mesh.name='Ocean';mesh.raycast=()=>{};
  const film=createWaterFilm(u);
  return {mesh,
    update(next,light,strength){
      const fields=waterUniforms(next,light,strength,u.ripples.value);
      for(const key of Object.keys(fields))u[key].value=fields[key].value;
      settings=next;
      mesh.position.y=next.level;
      syncWake(u,next.wake);
      if(!next.wetness)film.clear();
    },
    follow(root,trail){
      syncWake(u,resolveWake(settings.wake,root,settings.level));
      syncTrail(u,trail);
      if(settings.wetness)film.bind(root);
    },
    setTime(seconds){u.time.value=seconds*Math.sqrt(settings.wind/10);},
    dispose(){film.clear();mesh.removeFromParent();u.ripples.value.dispose();mesh.geometry.dispose();mesh.dispose();}};
}
