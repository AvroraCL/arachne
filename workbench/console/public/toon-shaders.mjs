// One shared vertex path. Extrude the back shell in physical pixels so a lens
// change does not change the requested line weight.
export const vertexShader=`
attribute vec2 _arachne_edge;
varying vec3 N, V;
varying vec2 tex;
varying float headWeight;
uniform mat3 mapTransform;
uniform vec2 pixel;
uniform float width, fade;
void main(){
  tex=(mapTransform*vec3(uv,1.)).xy;
  headWeight=_arachne_edge.y;
  vec4 view=modelViewMatrix*vec4(position,1.);
  V=-view.xyz;
  N=normalize(normalMatrix*normal);
  gl_Position=projectionMatrix*view;
  #ifdef SHELL
    vec2 n=(projectionMatrix*vec4(N,0.)).xy/pixel;
    float distanceScale=mix(1.,clamp(2./max(.1,V.z),.15,1.),fade);
    gl_Position.xy+=n/max(length(n),.001)*pixel*width*_arachne_edge.x*distanceScale*gl_Position.w;
    gl_Position.z+=.00001*gl_Position.w;
  #endif
}`;

export const fragmentShader=`
varying vec3 N,V;
varying vec2 tex;
varying float headWeight;
uniform vec4 ink;
uniform vec3 tint, lightDir, faceForward, faceRight, specular;
uniform sampler2D baseMap, ramp, sphere, faceMap;
uniform float opacity, cutoff, shadow, bands, face, hair, eye, rim, power;
uniform bool hasBase,hasRamp,hasFace,weighted;
uniform int mode,role;
float faceLight(vec3 n,vec3 l){
  float side=dot(faceRight,l);
  float cosAngle=dot(faceForward,l)/max(.0001,length(vec2(side,dot(faceForward,l))));
  float angle=acos(clamp(cosAngle,-1.,1.))/3.14159265;
  vec2 p=vec2(side<0.?1.-tex.x:tex.x,tex.y);
  // Red channel stores the terminator angle. With no artist map, evaluate a
  // signed circle distance on the head instead of shadowing each face triangle.
  vec2 q=vec2(dot(n,faceRight)*sign(side),dot(n,cross(faceForward,faceRight)));
  float sdf=hasFace?texture2D(faceMap,p).r:.95-length((q-vec2(.9,.1))*vec2(.43,.26));
  float w=max(.024,fwidth(sdf));
  return smoothstep(angle-w,angle+w,sdf);
}
void main(){
  vec4 albedo=hasBase?texture2D(baseMap,tex):vec4(1.);
  float a=albedo.a*opacity;
  if(a<max(cutoff,.001))discard;
  #ifdef SHELL
    gl_FragColor=vec4(ink.rgb,a*ink.a);
  #else
    vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
    vec3 l=normalize(lightDir),v=normalize(V);
    float d=clamp(dot(n,l)*.5+.5,0.,1.);
    float steps=bands-1.,x=d*steps+.5;
    float shade=(floor(x)-1.+smoothstep(0.,max(.015,fwidth(x)),fract(x)))/steps;
    shade=clamp(shade,0.,1.);
    if(role==1)shade=mix(shade,faceLight(n,l),face*(weighted?headWeight:1.));
    vec3 levels=hasRamp?texture2D(ramp,vec2(.5,1.-shade)).rgb:mix(vec3(.46,.38,.58),vec3(1.),shade);
    vec3 base=albedo.rgb*tint;
    vec3 color=base*mix(vec3(1.),levels,shadow);
    vec2 matcap=n.xy*vec2(.5,-.5)+.5;
    if(mode==1)color*=texture2D(sphere,matcap).rgb;
    if(mode==2)color+=texture2D(sphere,matcap).rgb;
    float h=max(0.,dot(n,normalize(v+l)));
    if(role==2){
      float band=abs(dot(n,normalize(cross(faceForward,faceRight)))-.33-.06*sin(32.*tex.x));
      color+=hair*smoothstep(.63,.96,h)*(1.-smoothstep(.045,.13,band))*vec3(.56,.49,.62);
    }else if(role==3){
      color=mix(color,base,.55)+vec3(eye*(smoothstep(.96,.994,h)+.22*pow(h,12.)));
    }else if(role==0){
      color+=clamp(specular,0.,1.)*.35*pow(h,clamp(power,8.,160.));
    }
    float edge=1.-max(dot(n,v),0.);
    color+=rim*vec3(.65,.82,1.)*smoothstep(.51,.93,edge)*(.4+.6*shade);
    gl_FragColor=vec4(color,a);
  #endif
  #include <colorspace_fragment>
}`;
