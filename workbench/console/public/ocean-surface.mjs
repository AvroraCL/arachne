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
vec2 sternWash(vec2 p,float eddy,float lace,float pixel,inout vec2 slope){
  if(any(lessThan(p,trailBounds.xy))||any(greaterThan(p,trailBounds.zw)))return vec2(0.);
  vec2 radial=vec2(0.);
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
      nearest=d;radial=offset;age=k.w;beam=k.z;
      speed=sqrt(span)/max(b.w-a.w,.0001);
      alongTrack=i==1?u*sqrt(span):beam;
    }
  }
  float tail=sternPath[trailCount-1].w;
  float power=smoothstep(.01,.38,speed/beam)*smoothstep(-.38,.18,alongTrack/beam);
  power*=(1.-smoothstep(max(0.,tail-3.),tail+.02,age))*exp(-age*.067);
  float radius=sqrt(nearest);
  float x=radius/beam;
  float spread=age*min(.84,speed/beam);
  float r=x/(.33+.061*spread);
  float churn=bell((r-.34-.23*eddy)*1.95)+.37*bell(r*2.);
  // Several broken edges, rather than a uniform stripe running the
  // full length of each Kelvin arm. Carry pale entrained water below it.
  float tangle=eddy+.085*lace;
  float arm=x-.40-.19*spread-.36*tangle;
  float outer=bell(arm/(.067+.024*spread))+.32*bell((arm+.24+.095*tangle)/(.066+.022*spread));
  // The outer waves retain a slope behind a slowing ship. Limit short
  // oscillations to a resolvable pixel footprint to prevent aerial shimmer.
  float ridges=sin((x-.19*spread)*34.+eddy*1.5);
  float relief=.108*bell(arm/(.14+.045*spread))+.043*bell((arm+.3)/.145);
  slope+=radial/max(.001,radius)*ridges*power*relief*(1.-smoothstep(.015,.069,pixel/beam));
  float scum=churn*(1.-.59*smoothstep(1.,8.,age))+outer*clamp(.48+.9*eddy,.14,.83);
  float aeration=power*(.94*bell(r*.81)+outer*.31);
  return vec2(aeration,power*scum*max(.02,.76+lace+eddy*.75));
}

vec3 breakingWake(vec2 p,float eddy,float lace,float pixel,inout vec2 slope){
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
    vec2 vortex=textureLod(ripples,stream*.43+eddy*.17,log2(1.+pixel*125./beam)).ba-.5;
    float churn=vortex.y;
    float d=x-.056*bow-.034*stern-(.038+.067*bow)*eddy-.044*churn;
    float rim=exp(-abs(d)/(.03+.058*bow+.046*stern));
    float fan=across-.326*aft/beam-.14*eddy;
    float wing=bell(fan/(.072+.14*max(0.,flow)));
    float outflow=(wing+.38*bell((fan+.29)/.1))*smoothstep(.025,.14,flow)
      *(1.-smoothstep(.17,.92,flow))*step(-.015,x);
    // Wide, translucent aerated water underneath a narrower, broken surface.
    // Foam is biased towards the crest's outboard lip and stretched aft.
    float crest=bell((d-.009)/(.025+.036*bow+.027*stern));
    float bubble=clamp(.70+lace*.91+1.68*churn+.74*eddy+.62*vortex.x,0.,1.57);
    float pressure=rim*(.40+.37*bow+.27*stern)+crest*(.16+.52*bow+.32*stern);
    // Capillary-scale variation in the edges of interacting foam bands.
    float thread=abs(vortex.x+.29*lace+.22*churn);
    float gaps=smoothstep(.045,.26,thread);
    float laceMix=mix(.60+.48*gaps,1.,smoothstep(.0025,.015,pixel/beam));
    float wash=(pressure+.47*outflow)*bubble*laceMix;
    float rill=bell((d-.122-.035*eddy)/(.03+.046*bow));
    wash+=rill*bow*max(.0,.20+eddy*.62+vortex.x);
    result=vec3((rim*.77+outflow*.21+rill*bow*.2)*live,wash*live,exp(-abs(x)*19.));
    slope+=hull.zw*(.10*rim*churn+.065*bow*rill)*live*(1.-smoothstep(.02,.08,pixel/beam));
  }
  if(trailCount<0&&flow>.87){
    float power=smoothstep(.94,1.06,flow)*(1.-smoothstep(1.,2.5,flow));
    float streak=power*bell((across-.13-.24*eddy)/(.29+.25*(flow-1.)));
    result.xy=max(result.xy,vec2(.7*streak,streak*max(0.,.74+lace+eddy)));
  }else if(trailCount>1){
    result.xy=max(result.xy,sternWash(p+vec2(eddy,lace*.12)*beam*.18,eddy,lace,pixel,slope));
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
  // Vary the direction and spacing of wave groups over a longer fetch.
  // Only the low frequencies deform the coordinates of the short ripples.
  vec4 fetchField=textureLod(ripples,(p-1.86*off)/807.4,max(3.,lod-9.66))-.5;
  p+=vec2(fetchField.w,fetchField.z)*18.4;
  vec4 patchNoise=textureLod(ripples,(p-off)/193.,lod-7.59)-.5;
  vec2 drift=vec2(patchNoise.a,fetchField.w)*2.38;
  mat2 tilt=mat2(.8,-.6,.6,.8);
  mat2 turn=mat2(.951057,.309017,-.309017,.951057);
  vec4 broad=textureLod(ripples,((p+drift)*turn-off*1.49)/127.3,lod-6.99)-.5;
  vec4 a=textureLod(ripples,(p-vec2(.1,1.01)*time+drift)/46.,lod-5.52)-.5;
  vec4 b=textureLod(ripples,((p+drift)*tilt+vec2(.11,-.52)*time)/17.3,lod-4.11)-.5;
  vec4 c=textureLod(ripples,(p*transpose(tilt)-vec2(.23,.27)*time)/6.37,lod-2.67)-.5;
  float gust=clamp(.83+.76*patchNoise.a+.41*broad.b+.52*fetchField.a,.31,1.53);
  float rough=detail*min(1.,amplitude)*min(1.22,.24+.052*wind)*gust;
  // Mix in longer wave groups at range. Short ripples are filtered out
  // before they can strobe on a moving camera.
  float wide=smoothstep(.09,.95,pixel);
  vec2 facets=a.xy*.56+tilt*b.xy*.38+transpose(tilt)*c.xy*.26;
  vec2 groups=patchNoise.xy*.57+turn*broad.xy*.54+fetchField.xy*.42;
  vec2 grad=slope.xy*(1.-wide*.29)+axis*(facets+groups*(.41+.75*wide))*rough;
  float eddy=.71*patchNoise.a+.62*a.a+.51*b.a+.49*broad.a+.20*fetchField.z;
  float lace=2.12*a.z+1.67*b.z+1.29*c.z;
  vec3 wash=vec3(0.);
  if(wake.z>0.)wash=breakingWake(surface.xz,eddy,lace,pixel,grad);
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
  float white=smoothstep(.485,.86,breaking)*foam*min(1.,amplitude)*smoothstep(1.,11.,wind);
  white=max(white,clamp(wash.y*wakeFoam,0.,1.));
  vec3 light=skyStrength*vec3(.86,.97,1.08)+sunColor*(sunlit*.28);
  vec3 deep=waterColor*(.84+.095*crest+.28*patchNoise.a+.18*a.a+.16*sunlit);
  deep+=vec3(.001,.015,.019)*(crest*max(0.,.27+eddy));
  deep=mix(deep,vec3(.073,.261,.298),min(.82,wash.x*wakeFoam));
  #ifdef ARACHNE_GUIDES
  waterAlbedo=mix(deep,vec3(.76,.85,.89),white);
  #endif
  sea=deep*light*(1.-fresnel)+sunColor*facet*visibility*(.5+1.8*fresnel);
  sea*=1.-.39*wash.z;
  fresnel*=1.-.78*wash.z;
  float bubbles=clamp(.85+.28*b.z+.22*eddy+.12*crest+.145*c.z,.62,1.);
  sea=mix(sea,vec3(.76,.85,.89)*light*bubbles,white);
  fresnel*=1.-white;
}`;
