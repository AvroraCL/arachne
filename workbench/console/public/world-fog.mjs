import {panoramaWidth} from './world-texture.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';

// Read three narrow strips instead of decoding another entire panorama.
// Each ring is centred on a different elevation, never below the horizon.
function sampleSky(hdr){
  const width=panoramaWidth(hdr),height=width/2;
  const rows=[.48,1.53,2.96].map(degrees=>{
    const start=(height/2+Math.floor(degrees*height/180))*width*4;
    const offset=start%3;
    return atob(hdr.slice(Math.floor(start/3)*4,Math.ceil((start+width*4)/3)*4)).slice(offset,offset+width*4);
  });
  const samples=[];
  for(let i=0;i<256;i++){
    const x=4*Math.floor((i+.5)*width/256);
    for(const row of rows)samples.push([row.charCodeAt(x),row.charCodeAt(x+1),row.charCodeAt(x+2),row.charCodeAt(x+3)]);
  }
  return Float32Array.from(processRenderLighting({operation:'horizon',samples}).flat());
}

// The renderer owns this cache. Exposure and rotation only change uniforms.
export function createFogPalette(){
  let hdr,colors=new Float32Array(48);
  const basis=new Float32Array(2);
  return (world,strength=1)=>{
    const active=world?.sky==='hdr'&&world.fog>0;
    if(!active)hdr=undefined;
    else if(hdr!==world.hdr){colors=sampleSky(world.hdr);hdr=world.hdr;}
    basis[0]=(world?.rotation||0)/360;
    basis[1]=active?(world.background?2**(world.backgroundEv||0):strength):-1;
    return {fogHorizon:colors,fogBasis:basis};
  };
}

// Integrate exponential density along a finite segment or to the sky.
export const heightFog=`
uniform vec3 fogHorizon[16];
uniform vec2 fogBasis;
vec4 worldFog(vec3 origin,vec3 direction,float distanceToHit,bool sky,vec3 sun){
  float base=density*.0025*exp(clamp((seaLevel-origin.y)/65.,-14.,8.));
  float optical;
  if(sky){
    optical=base*65./max(.004,direction.y);
  }else{
    float dy=clamp(direction.y*distanceToHit/65.,-14.,14.);
    float mean=abs(dy)<.001?1.:(1.-exp(-dy))/dy;
    optical=base*distanceToHit*mean;
  }
  if(fogBasis.y>=0.){
    // The environment is already photographed through the atmosphere.
    // Directional airlight keeps both sides of the horizon continuous.
    float azimuth=dot(direction.xz,direction.xz)>1e-9?atan(direction.z,direction.x)*.159154943:0.;
    float sector=fract(azimuth+.5+fogBasis.x)*16.+15.5;
    int i=int(floor(sector))%16;
    vec3 tint=mix(fogHorizon[i],fogHorizon[(i+1)%16],fract(sector));
    return vec4(tint*fogBasis.y,1.-exp(-optical));
  }
  float phase=pow(max(dot(direction,sun),0.),6.);
  return vec4(mix(vec3(.49,.59,.72),vec3(1.38,.86,.46),phase),1.-exp(-optical));
}`;
