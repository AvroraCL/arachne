import * as T from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';

// A single linear-light pass. Sample one depth buffer for both the bloom and
// focus taps; near silhouettes reject background samples to avoid bright halos.
const fragmentShader=`
#include <packing>
uniform sampler2D image,depthMap;
uniform vec2 pixel;
uniform float nearZ,farZ,focus,aperture,fringe,bloom;
uniform bool ortho,physical,skyBackground;
uniform float density,seaLevel;
uniform mat4 invProjection,viewWorld;
uniform vec3 sunDir;
varying vec2 coord;
float distanceAt(vec2 uv){
  float z=texture2D(depthMap,uv).x;
  return -(ortho?orthographicDepthToViewZ(z,nearZ,farZ):perspectiveDepthToViewZ(z,nearZ,farZ));
}
vec4 sampleRGB(vec2 uv){
  vec4 c=texture2D(image,uv);
  if(fringe>0.){
    vec2 p=2.*(uv-.5),offset=p*dot(p,p)*fringe*pixel;
    c.r=texture2D(image,uv+offset).r;c.b=texture2D(image,uv-offset).b;
  }
  return c;
}
void main(){
  float z=distanceAt(coord);
  float radius=min(18.,abs(1.-focus/max(z,.001))*aperture*8.);
  vec4 sum=sampleRGB(coord);
  float weight=1.;
  vec3 glow=vec3(0.);
  for(int i=0;i<12;i++){
    float a=float(i)*2.39996323;
    vec2 tap=vec2(cos(a),sin(a))*sqrt((float(i)+.5)/12.)*pixel;
    if(radius>.3){
      vec2 pos=coord+tap*radius;
      float w=step(distanceAt(pos),z*1.12);
      sum+=sampleRGB(pos)*w;weight+=w;
    }
    if(bloom>0.){
      vec3 b=texture2D(image,coord+tap*9.).rgb;
      glow+=b*smoothstep(.58,1.1,dot(b,vec3(.213,.715,.072)));
    }
  }
  vec4 color=sum/weight;
  color.rgb+=glow*(bloom/12.);
  // Analytic optical depth through a vertically exponential participating medium.
  float depth=texture2D(depthMap,coord).x;
  if(density>0.&&(depth<1.||skyBackground)&&color.a>0.){
    vec4 p=invProjection*vec4(2.*coord-1.,2.*depth-1.,1.);
    vec3 ray=mat3(viewWorld)*(p.xyz/p.w);
    vec3 origin=viewWorld[3].xyz;
    if(ortho){origin+=ray+viewWorld[2].xyz*z;ray=-viewWorld[2].xyz*z;}
    float dy=clamp(ray.y/65.,-14.,14.);
    float mean=abs(dy)<.001?1.:(1.-exp(-dy))/dy;
    float optical=density*.0025*length(ray)*exp(clamp((seaLevel-origin.y)/65.,-14.,8.))*mean;
    // Continue the same haze across the horizon and fade it towards the zenith.
    if(depth>=1.)optical=density*.1625/max(.004,normalize(ray).y);
    float phase=pow(max(dot(normalize(ray),sunDir),0.),6.);
    vec3 fog=mix(vec3(.49,.59,.72),vec3(1.38,.86,.46),phase);
    color.rgb=mix(color.rgb,fog*color.a,1.-exp(-optical));
  }
  gl_FragColor=vec4(color.rgb/max(color.a,.0001),color.a);
  if(physical){
    #include <tonemapping_fragment>
  }
  #include <colorspace_fragment>
  gl_FragColor.rgb*=gl_FragColor.a;
}`;
export function createToonComposite(){
  let target,quad;
  function dispose(){
    target?.dispose();quad?.material.dispose();quad?.dispose();
    target=quad=null;
  }
  function draw(renderer,scene,camera,look,size){
    if(!look.world?.fog&&!look.aperture&&!look.bloom&&!look.fringe){renderer.render(scene,camera);return;}
    if(!target){
      const type=renderer.extensions.has('EXT_color_buffer_float')?T.HalfFloatType:T.UnsignedByteType;
      target=new T.WebGLRenderTarget(size.x,size.y,{type,depthTexture:new T.DepthTexture(size.x,size.y)});
      const uniforms={};
      for(const k of ['physical','skyBackground','density','seaLevel','invProjection','viewWorld','sunDir','image','depthMap','pixel','nearZ','farZ','focus','ortho','aperture','fringe','bloom'])uniforms[k]={value:null};
      quad=new FullScreenQuad(new T.ShaderMaterial({uniforms,depthTest:false,depthWrite:false,
        vertexShader:'varying vec2 coord; void main(){coord=uv; gl_Position=vec4(position.xy,0.,1.);}',fragmentShader}));
    }
    // Resolve multisampling before the post pass. Keep large exports within
    // the budget of a normal color/depth pair.
    const samples=size.x*size.y<=2100000?Math.min(4,renderer.capabilities.maxSamples):0;
    if(target.samples!==samples){target.dispose();target.samples=samples;}
    target.setSize(size.x,size.y);
    const original=renderer.getRenderTarget();
    try{renderer.setRenderTarget(target);renderer.render(scene,camera);}
    finally{renderer.setRenderTarget(original);}
    const az=T.MathUtils.degToRad((look.world?.azimuth||0)+(look.world?.sky==='hdr'?look.world.rotation||0:0)),elev=T.MathUtils.degToRad(look.world?.elevation||0);
    const params={skyBackground:!!look.world?.background,physical:!!look.world,density:look.world?.fog||0,seaLevel:look.world?.ocean?.level||0,
      invProjection:camera.projectionMatrixInverse,viewWorld:camera.matrixWorld,
      sunDir:new T.Vector3(Math.sin(az)*Math.cos(elev),Math.sin(elev),Math.cos(az)*Math.cos(elev)),image:target.texture,depthMap:target.depthTexture,pixel:new T.Vector2(1/size.x,1/size.y),
      nearZ:camera.near,farZ:camera.far,focus:look.focus,ortho:!!camera.isOrthographicCamera,
      aperture:look.aperture,fringe:look.fringe,bloom:look.bloom};
    for(const [key,value] of Object.entries(params))quad.material.uniforms[key].value=value;
    quad.render(renderer);
  }
  return {draw,dispose};
}
