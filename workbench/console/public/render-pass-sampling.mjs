import * as T from 'three';
import {swellShader} from './hull-waterline.mjs';
import {seaIntersection} from './trace-world.mjs';
import {checkRenderedFrame} from './render-validation.mjs';

const fullscreen=`
out vec2 clip;
void main(){
  clip=position.xy;
  gl_Position=vec4(clip,0.,1.);
}`;

function quad(uniforms,fragmentShader,depth){
  const material=new T.ShaderMaterial({uniforms,vertexShader:fullscreen,fragmentShader,
    glslVersion:T.GLSL3,depthTest:depth,depthWrite:depth,blending:T.NoBlending});
  const mesh=new T.Mesh(new T.PlaneGeometry(2,2),material);
  mesh.frustumCulled=false;
  return mesh;
}

export function oceanPass(tracer,camera,ids,{lens,focus}){
  const uniforms={lens,focus,ids:{value:ids},farPlane:{value:camera.far},
    inverseProjection:{value:camera.projectionMatrixInverse},cameraWorld:{value:camera.matrixWorld}};
  for(const key of ['seaLevel','waves','time','amplitude','heading','wake','hullSpans','fitted','wakePower']){
    uniforms[key]=tracer.uniforms[key];
  }
  return quad(uniforms,`
    uniform mat4 inverseProjection,cameraWorld;
    uniform float seaLevel,focus,farPlane;
    uniform vec2 ids,lens;
    in vec2 clip;
    layout(location=0) out vec4 geometryData;
    layout(location=1) out vec4 maskData;
    struct Ray{vec3 origin;vec3 direction;};
    ${swellShader}
    ${seaIntersection}
    void main(){
      vec4 nearPoint=inverseProjection*vec4(clip,-1.,1.);
      vec3 p=(cameraWorld*vec4(nearPoint.xyz/nearPoint.w,1.)).xyz;
      vec3 dir=isOrthographic?-cameraWorld[2].xyz:normalize(p-cameraPosition);
      vec3 shift=mat3(cameraWorld)*vec3(lens,0.);
      Ray ray=Ray(p+shift,normalize(dir*focus-shift));
      vec3 gradient;
      float t=seaHit(ray,1e20,gradient);
      if(!(t>0.))discard;
      vec4 eye=viewMatrix*vec4(ray.origin+ray.direction*t,1.);
      gl_FragDepth=-eye.z/farPlane;
      geometryData=vec4(normalize(vec3(-gradient.x,1.,-gradient.y)),-eye.z);
      maskData=vec4(ids,0.,1.);
    }`,true);
}

// Opposite sample pairs prevent the matte from shifting at wide apertures.
export function apertureSamples(optics){
  if(!(optics?.bokehSize>0&&optics.focusDistance>0))return [new T.Vector2()];
  const {apertureBlades:blades,apertureRotation:rotation,anamorphicRatio:ratio}=optics;
  const samples=[];
  for(let i=0;i<4;i++){
    const a=i*Math.PI*(3-Math.sqrt(5));
    let r=optics.bokehSize*.0005*Math.sqrt((i+.5)/4);
    if(blades>=3){
      const h=Math.PI/blades;
      r*=Math.cos(h)/Math.cos(a%(2*h)-h);
    }
    const v=new T.Vector2(Math.cos(a+rotation)*Math.min(1,ratio),Math.sin(a+rotation)*Math.min(1,1/ratio)).multiplyScalar(r);
    samples.push(v,v.clone().negate());
  }
  return samples;
}

// Keep a single frontmost identity. Never average integer IDs or mix two
// surface normals. Only samples belonging to that identity add coverage.
const resolve=`
uniform sampler2D oldGeometry,oldMask,newGeometry,newMask;
uniform float weight;
uniform bool first;
layout(location=0) out vec4 geometryData;
layout(location=1) out vec4 maskData;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec4 g=texelFetch(newGeometry,p,0),m=texelFetch(newMask,p,0);
  m.w*=weight;
  if(!first){
    vec4 prev=texelFetch(oldGeometry,p,0),mask=texelFetch(oldMask,p,0);
    bool same=all(equal(mask.xy,m.xy));
    float sum=min(1.,mask.w+m.w);
    if(g.w<=0.||(prev.w>0.&&prev.w<=g.w)){g=prev;m=mask;}
    if(same)m.w=sum;
  }
  geometryData=g;
  maskData=m;
}`;

export function samplePasses(renderer,layer,camera,target,lens,samples){
  const buffers=[];
  let merge;
  function dispose(){
    merge?.material.dispose();
    merge?.geometry.dispose();
    for(const buffer of buffers)buffer.dispose();
  }
  try{
    if(samples.length>1){
      // Only allocate for DOF. All buffers are bounded by the render band.
      for(let i=0;i<2;i++)buffers.push(new T.WebGLRenderTarget(target.width,target.height,{
        count:2,depthBuffer:false,type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter}));
      merge=quad({newGeometry:{value:target.textures[0]},newMask:{value:target.textures[1]},
        oldGeometry:{value:null},oldMask:{value:null},first:{value:true},weight:{value:1/samples.length}},resolve,false);
    }
    let result=target;
    for(const [i,offset] of samples.entries()){
      lens.value.copy(offset);
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(layer,camera);
      if(merge){
        const u=merge.material.uniforms,prev=buffers[1-i%2];
        u.first.value=i===0;
        u.oldGeometry.value=prev.textures[0];
        u.oldMask.value=prev.textures[1];
        result=buffers[i%2];
        renderer.setRenderTarget(result);
        renderer.render(merge,camera);
      }
      checkRenderedFrame(renderer);
    }
    return {result,dispose};
  }catch(error){
    dispose();
    throw error;
  }
}
