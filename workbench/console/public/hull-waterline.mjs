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
// Long cross-swells modulate phase to break up regular interference bands.
vec2 waveDomain(vec2 p,float t){
  vec2 a=p*mat2(.021,.015,-.012,.027)+vec2(.063,-.042)*t;
  vec2 b=p*mat2(-.044,.025,.031,.059)+vec2(.12,.096)*t;
  return p+sin(a)*10.+sin(b)*2.7;
}
vec2 hullDistance(vec2 p){
  vec2 offset=p-wake.xy;
  float side=dot(offset,vec2(heading.y,-heading.x));
  float aft=.5*wake.z-dot(offset,heading);
  float edge;
  if(fitted){
    float station=clamp(32.*aft/wake.z,0.,32.);
    int i=min(int(station),31);
    vec2 limits=mix(hullSpans[i],hullSpans[i+1],station-float(i))*wake.w;
    edge=max(side-limits.y,limits.x-side);
  }else{
    edge=abs(side)-min(.5*wake.w,max(0.,aft)*.27);
  }
  return vec2(max(edge,max(-aft,aft-wake.z)),aft);
}
float bowLift(vec2 p){
  if(wake.z<=0.)return 0.;
  vec2 hull=hullDistance(p);
  float b=wake.w;
  float across=(hull.x-.045*b)/(.105*b);
  float strength=(1.-smoothstep(0.,wake.z*.27,hull.y))*smoothstep(-.18*b,0.,hull.y);
  return min(.055*b,.92)*exp(-across*across)*strength;
}`;
