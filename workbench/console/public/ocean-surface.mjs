// Shared linear radiance model for Reflector and the specular path continuation.
// No additional samplers: two independent foam scales occupy the slope tile's BA.
export const waterSurface=`
uniform sampler2D ripples;
uniform float wind,foam,detail,wakeFoam,skyStrength;
uniform vec2 along;
uniform int trailCount;
uniform vec4 sternPath[25],trailBounds;
uniform vec3 sunDir,sunColor,waterColor;

float bell(float v){return exp(-v*v);}

// Trace the ship's *past* stern positions. A conservative world-space box keeps
// open water out of the knot loop. Evaluate speed at the closest pass so churn
// survives braking and dies down behind an idling hull.
vec2 sternWash(vec2 p,float eddy,float lace){
  if(any(lessThan(p,trailBounds.xy))||any(greaterThan(p,trailBounds.zw)))return vec2(0.);
  float nearest=1e20,age=0.,beam=1.,speed=0.,alongTrack=0.;
  for(int i=1;i<25;i++){
    if(i>=trailCount)break;
    vec4 a=sternPath[i-1],b=sternPath[i];
    vec2 delta=b.xy-a.xy;
    float span=max(1e-8,dot(delta,delta));
    float u=dot(p-a.xy,delta)/span;
    vec4 k=mix(a,b,clamp(u,0.,1.));
    vec2 offset=p-k.xy;
    float d=dot(offset,offset);
    if(d<nearest){
      nearest=d;age=k.w;beam=k.z;
      speed=sqrt(span)/max(b.w-a.w,.0001);
      alongTrack=i==1?u*sqrt(span):beam;
    }
  }
  float tail=sternPath[trailCount-1].w;
  float power=smoothstep(.01,.38,speed/beam)*smoothstep(-.38,.18,alongTrack/beam);
  power*=(1.-smoothstep(max(0.,tail-3.),tail+.02,age))*exp(-age*.067);
  float x=sqrt(nearest)/beam;
  float spread=age*min(.84,speed/beam);
  float r=x/(.33+.061*spread);
  float churn=bell((r-.34-.23*eddy)*1.95)+.37*bell(r*2.);
  // Several broken edges, rather than a uniform stripe running the
  // full length of each Kelvin arm. Carry pale entrained water below it.
  float tangle=eddy+.085*lace;
  float arm=x-.40-.19*spread-.29*tangle;
  float outer=bell(arm/(.067+.024*spread))+.32*bell((arm+.24+.095*tangle)/(.066+.022*spread));
  float scum=churn*(1.-.59*smoothstep(1.,8.,age))+outer*clamp(.48+.9*eddy,.14,.83);
  float aeration=power*(.94*bell(r*.81)+outer*.31);
  return vec2(aeration,power*scum*max(.02,.76+lace+eddy*.75));
}

vec3 breakingWake(vec2 p,float eddy,float lace,float pixel){
  vec2 offset=p-wake.xy;
  float beam=wake.w;
  float across=abs(dot(offset,vec2(heading.y,-heading.x)))/beam;
  float aft=.5*wake.z-dot(offset,heading);
  float flow=aft/wake.z;
  vec3 result=vec3(0.);
  if(aft>-.5*beam&&flow<1.1&&across<1.6+.36*max(0.,aft/beam)){
    vec4 hull=hullDistance(p);
    float x=hull.x/beam;
    float bow=1.-smoothstep(.025,.31,flow);
    float stern=smoothstep(.69,1.,flow);
    float live=smoothstep(-.24,.015,aft/beam)*(1.-smoothstep(.98,1.045,flow))*wakePower;
    // A pressure wave, narrow broken ribbon at the plating and two
    // diverging crests. Advect the churn aft, not with the camera.
    vec2 stream=vec2(x*1.67,aft/beam-time*.39);
    float churn=textureLod(ripples,stream*.43+eddy*.21,log2(1.+pixel*125./beam)).a-.5;
    float d=x-.047*bow-.026*stern-(.041+.092*bow)*eddy;
    float rim=exp(-abs(d)/(.036+.078*bow+.055*stern));
    float fan=(across-.31*aft/beam-.16*eddy);
    float slope=bell(fan/(.078+.20*max(0.,flow)));
    float outflow=(slope+.35*bell((fan+.34)/.11))*smoothstep(.025,.14,flow)
      *(1.-smoothstep(.18,.93,flow))*step(-.015,x);
    float pressure=rim*(.60+.91*bow+.49*stern);
    float wash=(pressure+.53*outflow)*max(0.,.76+lace+1.24*churn+.72*eddy);
    result=vec3((rim*.58+outflow*.17)*live,wash*live,exp(-abs(x)*19.));
  }
  if(trailCount<0&&flow>.87){
    float power=smoothstep(.94,1.06,flow)*(1.-smoothstep(1.,2.5,flow));
    float streak=power*bell((across-.13-.24*eddy)/(.29+.25*(flow-1.)));
    result.xy=max(result.xy,vec2(.7*streak,streak*max(0.,.74+lace+eddy)));
  }else if(trailCount>1){
    result.xy=max(result.xy,sternWash(p+vec2(eddy,lace*.12)*beam*.18,eddy,lace));
  }
  return result;
}

// Bottomless water. Water colour controls diffuse scattering, never the
// specular reflection. Direct and sky contributions respond independently.
#ifdef ARACHNE_GUIDES
vec3 waterAlbedo;
#endif
void waterLight(vec3 surface,vec3 slope,vec3 v,float visibility,float pixel,out vec3 n,out float fresnel,out vec3 sea){
  mat2 axis=mat2(along.y,-along.x,along.x,along.y);
  vec2 p=surface.xz*axis;
  // Ray jitter and branches give undefined implicit screen derivatives.
  // Use a projected footprint in metres, shared by trace and mirror passes.
  float lod=log2(max(1.,pixel*float(textureSize(ripples,0).x)));
  vec2 off=vec2(.04,.70)*time;
  vec4 patchNoise=textureLod(ripples,(p-off)/193.,lod-7.59)-.5;
  vec2 drift=vec2(patchNoise.a,patchNoise.b)*2.17;
  mat2 tilt=mat2(.8,-.6,.6,.8);
  vec4 broad=textureLod(ripples,((p+drift)*transpose(tilt)-off*1.49)/122.3,lod-6.93)-.5;
  vec4 a=textureLod(ripples,(p-vec2(.1,1.01)*time+drift)/46.,lod-5.52)-.5;
  vec4 b=textureLod(ripples,((p+drift)*tilt+vec2(.11,-.52)*time)/17.3,lod-4.11)-.5;
  vec4 c=textureLod(ripples,(p*transpose(tilt)-vec2(.23,.27)*time)/6.37,lod-2.67)-.5;
  float gust=clamp(.81+.74*patchNoise.a+.41*broad.b,.31,1.43);
  float rough=detail*min(1.,amplitude)*min(1.22,.24+.052*wind)*gust;
  // Mix in longer wave groups at range. Short ripples are filtered out
  // before they can strobe on a moving camera.
  float wide=smoothstep(.09,.95,pixel);
  vec2 facets=a.xy*.56+tilt*b.xy*.38+transpose(tilt)*c.xy*.26;
  vec2 groups=patchNoise.xy*.64+transpose(tilt)*broad.xy*.58;
  vec2 grad=slope.xy*(1.-wide*.29)+axis*(facets+groups*(.41+.75*wide))*rough;
  n=normalize(vec3(-grad.x,1.,-grad.y));
  float facing=clamp(dot(v,n),0.,1.);
  fresnel=.0204+.9796*pow(1.-facing,5.);
  float sunlit=max(dot(n,sunDir),0.)*visibility;
  float facet=pow(clamp(dot(reflect(-v,n),sunDir),0.,1.),560.);
  float high=amplitude>.001?slope.z/amplitude:0.;
  float crest=smoothstep(.17,.73,high+.13*a.z);
  // Wind streaks and short crests break out irregularly along a swell.
  float breaking=crest*.25+a.z*.72+b.z*.52+c.z*.38+patchNoise.w*.54
    +length(grad)*.43+.19*patchNoise.z+.34*a.w;
  float white=smoothstep(.52,.93,breaking)*foam*min(1.,amplitude)*smoothstep(1.,11.,wind);
  float eddy=.84*patchNoise.a+.68*a.a+.46*b.a+.41*broad.a;
  float lace=2.12*a.z+1.67*b.z+1.29*c.z;
  vec3 wash=vec3(0.);
  if(wake.z>0.)wash=breakingWake(surface.xz,eddy,lace,pixel);
  white=max(white,clamp(wash.y*wakeFoam,0.,1.));
  vec3 light=skyStrength*vec3(.86,.97,1.08)+sunColor*(sunlit*.28);
  vec3 deep=waterColor*(.84+.095*crest+.28*patchNoise.a+.18*a.a+.16*sunlit);
  deep+=vec3(.001,.015,.019)*(crest*max(0.,.27+eddy));
  deep=mix(deep,vec3(.068,.255,.283),min(.75,wash.x*wakeFoam));
  #ifdef ARACHNE_GUIDES
  waterAlbedo=mix(deep,vec3(.76,.85,.89),white);
  #endif
  sea=deep*light*(1.-fresnel)+sunColor*facet*visibility*(.5+1.8*fresnel);
  sea*=1.-.39*wash.z;
  fresnel*=1.-.78*wash.z;
  sea=mix(sea,vec3(.76,.85,.89)*light,white);
  fresnel*=1.-white;
}`;
