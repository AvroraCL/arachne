import {wetShader} from './ocean-wetness.mjs';
import {swellShader} from './hull-waterline.mjs';
// Extension to the same three-gpu-pathtracer loop used by glass and the studio floor.
// The sea is an analytic surface, so advancing time never rebuilds the model BVH.
import {syncTrail} from './wake-history.mjs';
import * as T from 'three';
import {worldSun} from './world-texture.mjs';
import {waterSurface,waterUniforms,syncWake,resolveWake} from './ocean.mjs';
import {heightFog,createFogPalette} from './world-fog.mjs';

export const seaIntersection=`// Refine the intersection inside the vertical bounds of the wave field.
// Keep a bracket so a grazing ray cannot jump past the horizon.
float seaHit(Ray r,float limit,out vec3 gradient){
  if(r.direction.y>=-1e-6||r.origin.y<seaLevel-amplitude*1.5-min(.022*wake.w,.46))return -1.;
  float plane=(seaLevel-r.origin.y)/r.direction.y;
  float range=(amplitude*1.5+min(.066*wake.w,1.38))/-r.direction.y;
  float lo=max(.0001,plane-range),hi=min(limit,plane+range);
  if(hi<lo)return -1.;
  // Test the model hit itself. A submerged hull is a valid lower bracket,
  // never let a failed grazing Newton step reveal dry sky below the bow.
  bool bounded=limit<plane+range;
  bool below=!bounded;
  if(bounded){
    vec3 endPoint=r.origin+r.direction*limit;
    below=endPoint.y<seaLevel+swell(endPoint.xz,limit).z;
  }
  // A fraction of a pixel at range, but keep the close-up contact precise.
  float epsilon=bounded?.0005:clamp(plane*.000035,.0005,.025);
  float t=clamp(plane,lo,hi);
  if(bounded&&!below)t=lo;
  for(int j=0;j<9;j++){
    vec3 p=r.origin+r.direction*t;
    gradient=swell(p.xz,t);
    float f=p.y-seaLevel-gradient.z;
    if(abs(f)<epsilon)return t<limit?t:-1.;
    if(f>0.)lo=t;else{hi=t;below=true;}
    if(hi-lo<.0001)break;
    float d=r.direction.y-dot(gradient.xy,r.direction.xz);
    float next=t-f/min(-.00001,d);
    t=next>lo&&next<hi?next:(lo+hi)*.5;
  }
  if(!below)return -1.;
  t=(lo+hi)*.5;
  gradient=swell(r.origin.xz+t*r.direction.xz,t);
  return t;
}
`;

const functions=`
uniform float seaLevel,density;
uniform bool showSky;
uniform vec3 fogSun;
${heightFog}
#ifdef ARACHNE_WATER
${swellShader}
#ifdef ARACHNE_WET
${wetShader}
#endif
${waterSurface}
${seaIntersection}
#endif
`;

const segment=`
  float distanceToHit=hitType==NO_HIT?INFINITY:surfaceHit.dist;
  bool water=false;
  #ifdef ARACHNE_WATER
  vec3 waterSlope;
  float tSea=seaHit(ray,distanceToHit,waterSlope);
  water=tSea>0.;
  if(water)distanceToHit=tSea;
  #endif

  bool skyMiss=!water&&hitType==NO_HIT;
  if(density>0.&&(!skyMiss||(!state.firstRay||showSky&&backgroundAlpha>0.))){
    vec4 haze=worldFog(ray.origin,ray.direction,distanceToHit,skyMiss,fogSun);
    gl_FragColor.rgb+=state.throughputColor*haze.rgb*haze.a;
    state.throughputColor*=1.-haze.a;
  }
  #ifdef ARACHNE_WATER
  if(water){
    vec3 hit=ray.origin+tSea*ray.direction;
    SurfaceHit shadow;
    bool occluded=dot(sunColor,sunColor)>0.&&traceScene(Ray(hit+vec3(0.,.002,0.),sunDir),state.fogMaterial,shadow)!=NO_HIT;
    vec3 normal,sea;
    float reflection;
    #ifdef ARACHNE_FRAME_WINDOW
    float spread=abs(invProjectionMatrix[1][1])*2./arachneFrame.y;
    #else
    float spread=abs(invProjectionMatrix[1][1])*2./resolution.y;
    #endif
    #if CAMERA_TYPE != 1
    spread*=tSea;
    #endif
    float pixel=spread*inversesqrt(max(.01,-ray.direction.y));
    waterLight(hit,waterSlope,-ray.direction,occluded?0.:1.,pixel,normal,reflection,sea);
    #ifdef ARACHNE_GUIDES
    firstFeature(waterAlbedo,normal);
    #endif
    #ifdef ARACHNE_MOTION
    recordMotion(hit,hit,true);
    #endif
    gl_FragColor.rgb+=state.throughputColor*sea;
    state.throughputColor*=reflection;
    ray.direction=reflect(ray.direction,normal);
    ray.direction.y=abs(ray.direction.y);
    ray.origin=hit+normal*.002;
    // A specular continuation has no competing direct-light sample.
    if(i+1==bounces){
      gl_FragColor.rgb+=state.throughputColor*environmentIntensity*
        sampleEquirectColor(envMapInfo.map,envRotation3x3*ray.direction);
      break;
    }
    reflectedSea=true;
    state.transmissiveRay=false;
    state.isShadowRay=false;
    continue;
  }
  if(reflectedSea&&skyMiss){
    gl_FragColor.rgb+=state.throughputColor*environmentIntensity*
      sampleEquirectColor(envMapInfo.map,envRotation3x3*ray.direction);
    break;
  }
  reflectedSea=false;
  #endif
`;

function install(material){
  const trace='int hitType = traceScene( ray, state.fogMaterial, surfaceHit );';
  const start='void main() {',init='RenderState state = initRenderState();';
  // WebGL 2 only guarantees 16 fragment samplers. Reuse the lighting panorama
  // for the background and reserve the redundant slot for the ripple texture.
  const bg='return backgroundIntensity * sampleEquirectColor( backgroundMap, sampleDir );';
  let source=material.fragmentShader;
  if(!source.includes(bg))throw Error('环境采样接口不兼容');
  source=source.replace('uniform sampler2D backgroundMap;', 'uniform sampler2D backgroundMap; uniform vec3 seaBackdrop; uniform bool seaPanorama;')
    .replace(bg,`
      #ifdef ARACHNE_WATER
      return seaPanorama?backgroundIntensity*sampleEquirectColor(envMapInfo.map,sampleDir):seaBackdrop;
      #else
      ${bg}
      #endif
    `);
  const surface='scatterRec = bsdfSample( - ray.direction, surf );';
  const guide='firstFeature(surf.color,surf.normal);';
  const hit=source.includes(guide)?guide:surface;
  for(const token of [start,init,trace,hit])if(!source.includes(token))throw Error('路径追踪世界接口不兼容');
  material.fragmentShader=source.replace(start,functions+'\n'+start)
    .replace(init,init+' bool reflectedSea=false;').replace(trace,trace+segment)
    .replace(hit,`
      #ifdef ARACHNE_WET
      if(!surf.volumeParticle&&surf.transmission<.01){
        vec3 spot=ray.origin+surfaceHit.dist*ray.direction;
        float wet=waterFilm(spot,surfaceHit.dist);
        if(wet>0.){
          surf.color*=filmTint(wet);
          // Path tracing stores squared perceptual roughness.
          float rough=filmRoughness(sqrt(surf.roughness),wet);
          surf.roughness=rough*rough;
          surf.filteredRoughness=applyFilteredGlossy(surf.roughness,state.accumulatedRoughness);
        }
      }
      #endif
      ${hit}`);
  Object.assign(material.uniforms,{fogHorizon:{value:null},fogBasis:{value:null},seaBackdrop:{value:new T.Color()},seaPanorama:{value:false},density:{value:0},seaLevel:{value:0},showSky:{value:false},fogSun:{value:new T.Vector3()}});
}

export function createTraceWorld(engine){
  const material=engine._pathTracer.material,u=material.uniforms;
  let signature,settings,sea;
  const fog=createFogPalette();
  function releaseWater(){
    sea?.ripples.value.dispose();
    sea=null;
  }
  function pose(root,seconds=0,trail){
    if(!sea)return;
    syncTrail(sea,trail);
    sea.time.value=seconds*Math.sqrt(settings.wind/10);
    if(root)syncWake(sea,resolveWake(settings.wake,root,settings.level));
  }
  function sync(lighting,root,seconds,trail){
    const world=lighting?.world;
    if(!world?.fog&&!world?.ocean&&!signature)return;
    if(u.seaBackdrop&&lighting)u.seaBackdrop.value.set(lighting.environmentColor);
    const key=world&&JSON.stringify([world.ocean,world.fog,world.background,world.azimuth,
      world.elevation,world.haze,world.rotation,world.sky,world.strength,lighting.environmentStrength]);
    if(signature!==key){
      const installed=!!u.fogSun;
      if(!installed)install(material);
      settings=world?.ocean;
      u.seaPanorama.value=!!world?.background;
      if(lighting)u.seaBackdrop.value.set(lighting.environmentColor);
      u.seaLevel.value=settings?.level||0;
      u.density.value=world?.fog||0;
      u.showSky.value=!!world?.background;
      const sun=world&&worldSun(world,new T.Vector3(),1);
      if(sun)u.fogSun.value.copy(sun.position).normalize();
      if(settings){
        sea=waterUniforms(settings,sun,lighting.environmentStrength,sea?.ripples.value);
        Object.assign(u,sea);
      }else releaseWater();
      const water=!!settings,wet=water&&settings.wetness>0;
      if(!installed||!!material.defines.ARACHNE_WATER!==water||!!material.defines.ARACHNE_WET!==wet){
        if(water)material.defines.ARACHNE_WATER=1;
        else delete material.defines.ARACHNE_WATER;
        if(wet)material.defines.ARACHNE_WET=1;
        else delete material.defines.ARACHNE_WET;
        material.needsUpdate=true;
      }
      signature=key;
    }
    if(u.fogHorizon){
      const palette=fog(world,lighting?.environmentStrength);
      u.fogHorizon.value=palette.fogHorizon;
      u.fogBasis.value=palette.fogBasis;
    }
    pose(root,seconds,trail);
  }
  // Leaving the editor destroys the renderer. Only a live switch to land
  // should ask three-gpu-pathtracer to compile a replacement shader.
  return {sync,pose,dispose:releaseWater};
}
