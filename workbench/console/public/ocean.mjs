// Three's Reflector owns the clipped mirror camera and its half-float target.
// Only the surface displacement and optical response are specific to Arachne.
import {findHull,syncTrail} from './wake-history.mjs';
import * as T from 'three';
import {Reflector} from 'three/addons/objects/Reflector.js';
import {processRenderLighting} from './uv-selection-geometry.mjs';

const vertexShader=`
uniform vec4 waves[8];
uniform float time, amplitude;
uniform mat4 textureMatrix;
varying vec4 mirror;
varying vec3 surface, slope;
void main(){
  vec2 local=position.xy*vec2(1.,-1.);
  float r=max(abs(local.x),abs(local.y));
  // Concentrate geometry near the camera; sample phases in world space.
  vec2 p=cameraPosition.xz+local*(155.+26000.*pow(r,6.));
  float y=0.;
  vec2 grad=vec2(0.);
  for(int i=0;i<8;i++){
    vec4 wave=waves[i];
    float phase=dot(p,wave.xy)-time*wave.z+float(i)*3.34;
    float a=amplitude*wave.w*(1.-smoothstep(.25,.7,r));
    y+=a*sin(phase);
    grad+=a*wave.xy*cos(phase);
  }
  surface=vec3(p.x,modelMatrix[3].y+y,p.y);
  slope=vec3(grad,y);
  mirror=textureMatrix*vec4(p.x,-p.y,0.,1.);
  gl_Position=projectionMatrix*viewMatrix*vec4(surface,1.);
}`;

// Shared by the mirror pass and the path tracer. Whitecaps replace specular water.
export const waterSurface=`
uniform sampler2D ripples;
uniform float time,amplitude,wind,foam;
uniform vec2 along,heading;
uniform vec4 wake;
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
  float width=beam*(.29+age*.026);
  float r=sqrt(nearest)/width;
  float core=exp(-r*r*1.55);
  float side=exp(-pow(abs(r-1.05-noise*.36)*3.4,2.));
  return (core*.79+side*.58)*exp(-age*.069)*(1.-smoothstep(13.,18.,age));
}
uniform vec3 sunDir,sunColor;
void waterLight(vec3 surface,vec3 slope,vec3 v,float visibility,out vec3 n,out float fresnel,out vec3 sea){
  mat2 axis=mat2(along.y,-along.x,along.x,along.y);
  vec2 p=surface.xz*axis;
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
  vec3 body=mix(vec3(.003,.026,.059),vec3(.008,.155,.17),.24+crest*.42+light*.34);
  sea=body*(1.-fresnel)+sunColor*facet*2.3*visibility;
  float caps=smoothstep(.35,.77,crest*.75+a.z+b.z*.72+c.z*.58+length(grad)*.5-.32);
  float white=caps*foam*min(1.,amplitude);
  if(wake.z>0.){
    vec2 q=surface.xz-wake.xy;
    float aft=.5*wake.z-dot(q,heading);
    float across=abs(dot(q,vec2(heading.y,-heading.x)));
    float beam=wake.w*.5;
    float hull=min(beam,max(aft,0.)*.37);
    float spray=beam*(.075+.010*max(0.,aft/beam));
    float churn=(a.z+b.z*.5)*beam*.36;
    float wash=exp(-abs(across-hull-.034*aft+churn)/spray);
    float bow=exp(-abs(across-.325*aft+churn*2.)/spray);
    float stern=smoothstep(.89,1.1,aft/wake.z)*exp(-across/(beam*.95));
    float fade=smoothstep(0.,.4*beam,aft)*(1.-smoothstep(.86,2.65,aft/wake.z));
    float froth=texture2D(ripples,vec2(across,aft-time*6.)/(beam*4.)).b;
    float mask=(wash*1.35+bow*.42+stern)*fade*(.7+2.1*(froth-.5)+a.z);
    if(trailCount>0){
      mask*=1.-smoothstep(.94,1.06,aft/wake.z);
      if(trailCount>1){
        float noise=a.z+b.z*.7+c.z*.4;
        mask=max(mask,wakeTrail(surface.xz,noise)*max(.05,.91+noise*1.85));
      }
    }
    mask=clamp(mask,0.,1.);
    white=max(white,mask*foam);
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
  const u={trailCount:0,sternPath:Array.from({length:25},()=>new T.Vector4()),time:0,amplitude:height,wind,foam,along:new T.Vector2(Math.sin(theta),Math.cos(theta)),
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
export function resolveWake(wake,root){
  if(wake?.anchor==null)return wake;
  const hull=findHull(root,wake.anchor);
  if(!hull)return null;
  hull.updateWorldMatrix(true,false);
  return processRenderLighting({operation:'wake',wake,matrix:hull.matrixWorld.elements});
}

export function syncWake(u,wake){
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
  return {mesh,follow(root,trail){syncWake(u,resolveWake(settings.wake,root));syncTrail(u,trail);},
    setTime(seconds){u.time.value=seconds*Math.sqrt(settings.wind/10);},
    dispose(){mesh.removeFromParent();u.ripples.value.dispose();mesh.geometry.dispose();mesh.dispose();}};
}
