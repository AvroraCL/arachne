import {processRenderLighting} from './uv-selection-geometry.mjs';

// Cut the bound mesh in local space. Only send intersected edges to Rust.
// For horizontal travel and yaw the cut plane never changes, even when posed.
const sections=new WeakMap();
export function hullWaterline(hull,wake,level){
  const geometry=hull?.geometry,position=geometry?.attributes.position;
  if(!position||!Number.isFinite(level))return null;
  hull.updateWorldMatrix(true,false);
  const e=hull.matrixWorld.elements,index=geometry.index;
  const key=[position.version,index?.version,e[1],e[5],e[9],level-e[13],
    wake.x,wake.z,wake.heading,wake.length,wake.beam].join('/');
  const cached=sections.get(geometry);
  if(cached?.key===key&&cached.position===position&&cached.index===index)return cached.section;
  const edges=[],count=index?.count??position.count;
  const y=i=>e[1]*position.getX(i)+e[5]*position.getY(i)+e[9]*position.getZ(i)+e[13]-level;
  for(let i=0;i+2<count;i+=3){
    const a=index?index.getX(i):i,b=index?index.getX(i+1):i+1,c=index?index.getX(i+2):i+2;
    const ya=y(a),yb=y(b),yc=y(c);
    if((ya>0)===(yb>0)&&(ya>0)===(yc>0))continue;
    const edge=[];
    const intersect=(p,q,h,k)=>{
      if((h>0)===(k>0))return;
      const t=h/(h-k);
      edge.push(position.getX(p)*(1-t)+position.getX(q)*t,position.getZ(p)*(1-t)+position.getZ(q)*t);
    };
    intersect(a,b,ya,yb);intersect(b,c,yb,yc);intersect(c,a,yc,ya);
    edges.push(edge);
    if(edges.length>32768)break;
  }
  const section=edges.length>32768?null:processRenderLighting({operation:'waterline',wake,edges});
  sections.set(geometry,{position,index,key,section});
  return section;
}

// Longitudinal stations run from the bow towards the stern. Negative distance
// is inside the hull. Keep a tapered fallback for manually placed wakes.
export const contactShader=`
uniform vec2 heading;
uniform vec4 wake;
uniform vec2 hullSpans[33];
uniform bool fitted;
uniform float wakePower;
// Signed distance from the waterline, station, and the actual slope of that
// side of the hull. These derivatives also tilt the displaced bow wave.
vec4 hullDistance(vec2 p){
  vec2 lateral=vec2(heading.y,-heading.x);
  vec2 offset=p-wake.xy;
  float side=dot(offset,lateral);
  float aft=.5*wake.z-dot(offset,heading);
  float edge;
  vec2 grad;
  if(fitted){
    float station=clamp(32.*aft/wake.z,0.,32.);
    int i=min(int(station),31);
    vec2 lo=hullSpans[i],hi=hullSpans[i+1];
    vec2 limits=mix(lo,hi,station-float(i))*wake.w;
    vec2 slope=(hi-lo)*(32.*wake.w/wake.z);
    bool right=side-limits.y>limits.x-side;
    edge=right?side-limits.y:limits.x-side;
    grad=right?lateral+heading*slope.y:-lateral-heading*slope.x;
  }else{
    edge=abs(side)-min(.5*wake.w,max(0.,aft)*.27);
    grad=sign(side)*lateral+heading*(aft>0.&&aft*.27<.5*wake.w?.27:0.);
  }
  if(-aft>edge){edge=-aft;grad=heading;}
  if(aft-wake.z>edge){edge=aft-wake.z;grad=-heading;}
  return vec4(edge,aft,grad);
}

vec3 bowWave(vec2 p,float seconds){
  if(wake.z<=0.||wakePower<=0.)return vec3(0.);
  vec2 local=p-wake.xy;
  float aft=.5*wake.z-dot(local,heading);
  float b=wake.w;
  if(aft<-.26*b||aft>.33*wake.z||abs(dot(local,vec2(heading.y,-heading.x)))>1.25*b)return vec3(0.);
  vec4 hull=hullDistance(p);
  float inv=1./(.098*b);
  float d=(hull.x-.061*b)*inv;
  float q=clamp((aft+.26*b)/(.25*b),0.,1.);
  float f=clamp(aft/(.33*wake.z),0.,1.);
  float front=q*q*(3.-2.*q),fall=1.-f*f*(3.-2.*f);
  float longitudinal=6.*(q*(1.-q)*fall/(.25*b)-front*f*(1.-f)/(.33*wake.z));
  float crest=exp(-d*d);
  float trough=exp(-.62*(d-1.85)*(d-1.85));
  float lift=crest-.31*trough;
  float across=(-2.*d*crest+.3844*(d-1.85)*trough)*inv;
  // The crest breaks in packets which travel aft. Differentiate the same
  // envelope for the normal and cap it at one to preserve ray bounds.
  float a=19.*aft/b-3.8*seconds;
  float h=39.*aft/b-6.3*seconds+1.3;
  float wave=.84+.10*sin(a)+.06*sin(h);
  longitudinal=longitudinal*wave+front*fall*(1.9*cos(a)+2.34*cos(h))/b;
  float envelope=front*fall*wave;
  return min(.066*b,1.38)*wakePower*
    vec3(across*hull.zw*envelope-longitudinal*lift*heading,lift*envelope);
}`;

// The mesh and ray solver share displacement AND derivatives. The domain warp
// Jacobian matters on short waves, especially near the horizon at grazing angles.
export const swellShader=`
uniform vec4 waves[8];
uniform float time, amplitude;
${contactShader}
vec3 swellAt(vec2 p,float distanceToEye,float seconds){
  vec3 result=vec3(0.);
  float fade=1.-smoothstep(225.,1900.,distanceToEye);
  if(fade>0.&&amplitude>0.){
    mat2 k=mat2(.012,.009,-.007,.016),h=mat2(-.038,.018,.026,.049);
    vec2 a=p*k+vec2(.051,-.043)*seconds,b=p*h+vec2(.083,.067)*seconds;
    vec2 domain=p+sin(a)*22.+sin(b)*3.4;
    for(int i=0;i<8;i++){
      vec4 w=waves[i];
      float phase=dot(domain,w.xy)-seconds*w.z+float(i)*3.34;
      float v=sin(phase);
      result+=vec3(w.xy*cos(phase)*(1.+.28*v),v+.14*(v*v-.5))*w.w;
    }
    result.xy+=k*(cos(a)*22.*result.xy)+h*(cos(b)*3.4*result.xy);
    result*=fade*amplitude;
  }
  return result+bowWave(p,seconds);
}
vec3 swell(vec2 p,float distanceToEye){
  return swellAt(p,distanceToEye,time);
}`;
