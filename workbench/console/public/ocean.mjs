// Three's Reflector owns the clipped mirror camera and its half-float target.
// Only the surface displacement and optical response are specific to Arachne.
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

const fragmentShader=`
uniform sampler2D tDiffuse,ripples;
uniform float time,amplitude,wind,foam;
uniform vec2 along,heading;
uniform vec4 wake;
uniform vec3 sunDir,sunColor;
varying vec4 mirror;
varying vec3 surface,slope;
void main(){
  vec3 v=cameraPosition-surface;
  float dist=length(v);
  v/=max(dist,.001);
  mat2 axis=mat2(along.y,-along.x,along.x,along.y);
  vec2 p=surface.xz*axis;
  vec3 a=texture2D(ripples,(p-vec2(.07,.4)*time)/33.).rgb-.5;
  vec3 b=texture2D(ripples,(p+vec2(.16,-.17)*time)/13.).rgb-.5;
  vec3 c=texture2D(ripples,(p-vec2(.13,.21)*time)/5.).rgb-.5;
  vec2 grad=slope.xy+axis*(a.xy*.52+b.xy*.39+c.xy*.28)*min(1.,amplitude)*(.55+.045*wind);
  vec3 n=normalize(vec3(-grad.x,1.,-grad.y));
  float facing=max(dot(v,n),0.);
  float fresnel=.0204+.9796*pow(1.-facing,5.);
  vec2 uv=mirror.xy/max(.00001,mirror.w);
  vec2 warp=(viewMatrix*vec4(n-vec3(0.,1.,0.),0.)).xy;
  vec3 reflected=texture2D(tDiffuse,clamp(uv+warp*.14,.002,.998)).rgb;
  float light=max(dot(n,sunDir),0.);
  float facet=pow(max(dot(reflect(-v,n),sunDir),0.),360.);
  float crest=smoothstep(.0,.65,slope.z/max(amplitude,.001));
  vec3 body=mix(vec3(.003,.026,.059),vec3(.008,.155,.17),.24+crest*.42+light*.34);
  vec3 sea=mix(body,reflected,fresnel)+sunColor*facet*2.3;
  float caps=smoothstep(.35,.77,crest*.75+a.z+b.z*.72+c.z*.58+length(grad)*.5-.32);
  sea=mix(sea,vec3(.63,.81,.86)*(.54+.56*light),caps*foam*min(1.,amplitude));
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
    float mask=clamp((wash*1.35+bow*.42+stern)*fade*(.7+2.1*(froth-.5)+a.z),0.,1.);
    sea=mix(sea,vec3(.66,.86,.89),mask*foam);
  }
  gl_FragColor=vec4(sea,1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createOcean(settings,sun){
  const {wind,direction,height,level,foam}=settings;
  const {waves,ripples}=processRenderLighting({operation:'waves',wind,direction});
  const map=new T.DataTexture(Uint8Array.from(atob(ripples),c=>c.charCodeAt(0)),256,256);
  map.wrapS=map.wrapT=T.RepeatWrapping;map.generateMipmaps=true;
  map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;
  const uniforms={...Reflector.ReflectorShader.uniforms};
  for(const key of ['time','amplitude','wind','foam','along','sunDir','sunColor','wake','heading','ripples','waves'])uniforms[key]={value:null};
  const mesh=new Reflector(new T.PlaneGeometry(2,2,256,256),{textureWidth:768,textureHeight:512,
    multisample:0,shader:{name:'ArachneOcean',uniforms,vertexShader,fragmentShader}});
  const u=mesh.material.uniforms;
  const wake=settings.wake,angle=T.MathUtils.degToRad(wake?.heading||0);
  u.heading.value=new T.Vector2(Math.sin(angle),Math.cos(angle));
  u.wake.value=wake?new T.Vector4(wake.x,wake.z,wake.length,wake.beam):new T.Vector4(0,0,0,0);
  u.time.value=0;u.ripples.value=map;u.amplitude.value=height;u.foam.value=foam;u.wind.value=wind;
  const theta=T.MathUtils.degToRad(direction);
  u.along.value=new T.Vector2(Math.sin(theta),Math.cos(theta));
  u.sunDir.value=sun.position.clone().sub(sun.target.position).normalize();
  u.sunColor.value=sun.color.clone().multiplyScalar(sun.intensity);
  u.waves.value=waves.map(w=>new T.Vector4(...w));
  mesh.rotation.x=-Math.PI/2;mesh.position.y=level;mesh.frustumCulled=false;
  mesh.name='Ocean';mesh.raycast=()=>{};
  return {mesh,setTime(seconds){u.time.value=seconds*Math.sqrt(wind/10);},
    dispose(){mesh.removeFromParent();map.dispose();mesh.geometry.dispose();mesh.dispose();}};
}
