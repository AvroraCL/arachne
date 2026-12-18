// Three's Reflector owns the clipped mirror camera and its half-float target.
// Only the surface displacement and optical response are specific to Arachne.
import {contactShader,hullWaterline} from './hull-waterline.mjs';
import {findHull,syncTrail} from './wake-history.mjs';
import * as T from 'three';
import {Reflector} from 'three/addons/objects/Reflector.js';
import {processRenderLighting} from './uv-selection-geometry.mjs';

const vertexShader=`
${contactShader}
uniform vec4 waves[8];
uniform float time, amplitude, wind;
uniform mat4 textureMatrix;
varying vec4 mirror;
varying vec3 surface, slope;
void main(){
  vec2 local=position.xy*vec2(1.,-1.);
  float r=max(abs(local.x),abs(local.y));
  // Concentrate geometry near the camera; sample phases in world space.
  vec2 p=cameraPosition.xz+local*(155.+26000.*pow(r,6.));
  vec2 domain=waveDomain(p,time);
  float y=0.;
  vec2 grad=vec2(0.);
  for(int i=0;i<8;i++){
    vec4 wave=waves[i];
    float phase=dot(domain,wave.xy)-time*wave.z+float(i)*3.34;
    float a=amplitude*wave.w*(1.-smoothstep(.25,.7,r));
    y+=a*sin(phase);
    grad+=a*wave.xy*cos(phase);
  }
  y+=bowLift(p)*min(1.,wind*.2);
  surface=vec3(p.x,modelMatrix[3].y+y,p.y);
  slope=vec3(grad,y);
  mirror=textureMatrix*vec4(p.x,-p.y,0.,1.);
  gl_Position=projectionMatrix*viewMatrix*vec4(surface,1.);
}`;

// Shared by the mirror pass and the path tracer. Whitecaps replace specular water.
export const waterSurface=`
uniform sampler2D ripples;
uniform float time,amplitude,wind,foam;
uniform vec2 along;
${contactShader}
uniform int trailCount;
uniform vec4 sternPath[25];
// Each knot stores world XZ, beam and time since the ship passed. Use the
// closest segment to avoid additive hot spots at bends or overlapping turns.
float wakeTrail(vec2 p,float noise){
  float nearest=1e20,age=0.,beam=1.;
  for(int i=1;i<25;i++){
    if(i>=trailCount)break;
    vec4 a=sternPath[i-1],b=sternPath[i];
    vec2 delta=b.xy-a.xy;
    float t=clamp(dot(p-a.xy,delta)/max(1e-8,dot(delta,delta)),0.,1.);
    vec4 k=mix(a,b,t);
    vec2 offset=p-k.xy;
    float d=dot(offset,offset);
    if(d<nearest){nearest=d;age=k.w;beam=k.z;}
  }
  float width=beam*(.27+age*.035);
  float r=sqrt(nearest)/width;
  float core=exp(-r*r*2.55)*(.95-.53*smoothstep(0.,6.,age));
  float side=exp(-pow(abs(r-.92-noise*.46)*4.3,2.));
  float streaks=.72+.28*cos(15.*r+3.*noise+age*.8);
  float fade=1.-smoothstep(7.,18.,age);
  // Soften the oldest sample even on timelines shorter than the trail lifetime.
  float tail=sternPath[trailCount-1].w;
  float birth=1.-smoothstep(max(0.,tail-3.),tail+.01,age);
  return (core*streaks+side*.79)*exp(-age*.058)*fade*birth;
}
uniform vec3 sunDir,sunColor;
void waterLight(vec3 surface,vec3 slope,vec3 v,float visibility,out vec3 n,out float fresnel,out vec3 sea){
  mat2 axis=mat2(along.y,-along.x,along.x,along.y);
  vec2 p=waveDomain(surface.xz,time)*axis;
  vec3 a=texture2D(ripples,(p-vec2(.07,.4)*time)/33.).rgb-.5;
  vec3 b=texture2D(ripples,(p+vec2(.16,-.17)*time)/13.).rgb-.5;
  vec3 c=texture2D(ripples,(p-vec2(.13,.21)*time)/5.).rgb-.5;
  vec2 grad=slope.xy+axis*(a.xy*.52+b.xy*.39+c.xy*.28)*min(1.,amplitude)*(.55+.045*wind);
  n=normalize(vec3(-grad.x,1.,-grad.y));
  float facing=max(dot(v,n),0.);
  fresnel=.0204+.9796*pow(1.-facing,5.);
  float light=max(dot(n,sunDir),0.);
  float facet=pow(max(dot(reflect(-v,n),sunDir),0.),360.);
  float crest=smoothstep(.0,.65,slope.z/max(amplitude,.001));
  vec3 body=mix(vec3(.003,.026,.059),vec3(.008,.155,.17),.31+crest*.21+light*.37+a.z*.09);
  sea=body*(1.-fresnel)+sunColor*facet*2.3*visibility;
  // Break up the repeated foam tile with swell-scale turbulence.
  vec3 drift=texture2D(ripples,(p+vec2(.21,.54)*time)/106.).rgb-.5;
  float caps=smoothstep(.34,.87,crest*.37+a.z+b.z*.61+c.z*.5+drift.x+.15*length(grad)-.28);
  float white=caps*foam*min(1.,amplitude);
  if(wake.z>0.){
    vec2 d=hullDistance(surface.xz);
    float aft=d.y;
    float beam=wake.w;
    float noise=a.z+b.z*.63+c.z*.47;
    float turbulent=noise+drift.z*.58;
    float bow=1.-smoothstep(0.,.28*wake.z,aft);
    float flow=clamp(aft/wake.z,0.,1.);
    float churn=texture2D(ripples,vec2(d.x+.5*drift.y,aft-time*7.)/max(beam,.001)).z-.5;
    float band=beam*(.045+.071*bow+.046*flow);
    float contact=exp(-abs(d.x)/band);
    float front=smoothstep(-.15*beam,0.,aft);
    float rim=abs(d.x-.027*beam-.11*beam*turbulent);
    float breaking=exp(-rim/band)*front;
    float spray=abs(d.x-.18*aft+.14*beam*drift.y);
    float diverging=exp(-spray/(band*1.25))*(1.-smoothstep(.04,.37,flow))*front;
    float mask=(breaking*(.87+.43*bow)+diverging*.56)*max(.1,.86+1.54*noise+1.23*churn);
    mask*=1.-smoothstep(.99,1.05,aft/wake.z);
    if(trailCount<0){
      float across=abs(dot(surface.xz-wake.xy,vec2(heading.y,-heading.x)));
      mask+=smoothstep(.93,1.08,aft/wake.z)*(1.-smoothstep(1.,2.5,aft/wake.z))*
        exp(-across/(beam*.45))*max(0.,.7+turbulent);
    }else if(trailCount>1){
      float trail=wakeTrail(surface.xz+drift.xy*beam*.31,turbulent);
      sea=mix(sea,vec3(.056,.32,.34),min(.67,trail*1.4)*foam);
      mask=max(mask,trail*max(.03,.76+noise*2.14+drift.y*1.35));
    }
    // Damp sky glints where the hull occludes the sky and entrains air.
    fresnel*=1.-.92*contact;
    sea*=1.-.38*contact;
    white=max(white,clamp(mask,0.,1.)*foam);
  }
  sea=mix(sea,vec3(.63,.81,.86)*(.54+.56*light*visibility),white);
  fresnel*=1.-white;
}`;

const fragmentShader=`
uniform sampler2D tDiffuse;
${waterSurface}
varying vec4 mirror;
varying vec3 surface,slope;
void main(){
  vec3 n,sea;
  float fresnel;
  waterLight(surface,slope,normalize(cameraPosition-surface),1.,n,fresnel,sea);
  vec2 uv=mirror.xy/max(.00001,mirror.w);
  vec2 warp=(viewMatrix*vec4(n-vec3(0.,1.,0.),0.)).xy;
  sea+=fresnel*texture2D(tDiffuse,clamp(uv+warp*.14,.002,.998)).rgb;
  gl_FragColor=vec4(sea,1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function waterUniforms(settings,sun){
  const {wind,direction,height,level,foam}=settings;
  const {waves,ripples}=processRenderLighting({operation:'waves',wind,direction});
  const map=new T.DataTexture(Uint8Array.from(atob(ripples),c=>c.charCodeAt(0)),256,256);
  map.wrapS=map.wrapT=T.RepeatWrapping;map.generateMipmaps=true;
  map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;
  const theta=T.MathUtils.degToRad(direction);
  const u={fitted:false,hullSpans:Array.from({length:33},()=>new T.Vector2()),trailCount:-1,sternPath:Array.from({length:25},()=>new T.Vector4()),time:0,amplitude:height,wind,foam,along:new T.Vector2(Math.sin(theta),Math.cos(theta)),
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

export function createOcean(settings,sun){
  const values=waterUniforms(settings,sun);
  const uniforms={...Reflector.ReflectorShader.uniforms};
  for(const key of Object.keys(values))uniforms[key]={value:null};
  const mesh=new Reflector(new T.PlaneGeometry(2,2,256,256),{textureWidth:768,textureHeight:512,
    multisample:0,shader:{name:'ArachneOcean',uniforms,vertexShader,fragmentShader}});
  const u=mesh.material.uniforms;
  Object.assign(u,values);
  syncWake(u,settings.wake);
  mesh.rotation.x=-Math.PI/2;mesh.position.y=settings.level;mesh.frustumCulled=false;
  mesh.name='Ocean';mesh.raycast=()=>{};
  return {mesh,follow(root,trail){syncWake(u,resolveWake(settings.wake,root,settings.level));syncTrail(u,trail);},
    setTime(seconds){u.time.value=seconds*Math.sqrt(settings.wind/10);},
    dispose(){mesh.removeFromParent();u.ripples.value.dispose();mesh.geometry.dispose();mesh.dispose();}};
}
