// Reuse the primary path hit and the tracer's world-space vertex table. No
// second visibility pass. XY = previous minus current, in unjittered input
// pixels (WebGL Y up). Z stores two 12-bit log depths, negative for water.
// Alpha selects just the first sample in Three's per-attachment normal blend.
import * as T from 'three';

const motionCode=`
uniform sampler2D priorVertices;
uniform mat4 priorView,priorProjection,currentProjection;
uniform vec2 sampleOffset;
uniform bool sameVertices;
bool motionWritten=false;
float depthCode(float d){
  return clamp(round(log2(max(d,1.e-6))*96.)+2048.,1.,4095.);
}
void recordMotion(vec3 pos,vec3 oldPos,bool water){
  if(motionWritten||seed!=1)return;
  motionWritten=true;
  vec3 view=transpose(mat3(cameraWorldMatrix))*(pos-cameraWorldMatrix[3].xyz);
  vec4 now=currentProjection*vec4(view,1.);
  vec4 prevView=priorView*vec4(oldPos,1.);
  vec4 prev=priorProjection*prevView;
  if(now.w<=0.||prev.w<=0.||prevView.z>=0.)return;
  velocityDepth.xy=(prev.xy/prev.w-now.xy/now.w)*.5*resolution;
  velocityDepth.z=(water?-1.:1.)*(depthCode(-view.z)+4096.*depthCode(-prevView.z));
}
vec3 previousPoint(uvec3 ids,vec3 bary){
  return texelFetch1D(priorVertices,ids.x).xyz*bary.x+
         texelFetch1D(priorVertices,ids.y).xyz*bary.y+
         texelFetch1D(priorVertices,ids.z).xyz*bary.z;
}
`;
const surface='scatterRec = bsdfSample( - ray.direction, surf );';
const cameraRay='vec2 jitteredUv = vUv +';
const main='void main() {';
const ray='Ray getCameraRay()';

export function installMotion(engine,slot){
  const material=engine._pathTracer.material,u=material.uniforms;
  const src=material.fragmentShader;
  if(![main,surface,cameraRay,ray].every(token=>src.includes(token)))throw Error('路径追踪运动矢量接口不兼容');
  material.defines.ARACHNE_MOTION=1;
  material.fragmentShader=src.replace(cameraRay,cameraRay+' sampleOffset * ssd +')
    .replace(ray,`layout(location=${slot}) out highp vec4 velocityDepth;
    ${motionCode}
    Ray getCameraRay()`)
    .replace(main,main+' velocityDepth=vec4(0.,0.,0.,seed==1?1.:0.);')
    .replace(surface,`
      if(!motionWritten&&seed==1){
        vec3 pt=ray.origin+surfaceHit.dist*ray.direction;
        vec3 oldPt=sameVertices?pt:previousPoint(surfaceHit.faceIndices.xyz,surfaceHit.barycoord);
        recordMotion(pt,oldPt,false);
      }
      ${surface}`);
  Object.assign(u,{priorVertices:{value:null},priorView:{value:new T.Matrix4()},
    priorProjection:{value:new T.Matrix4()},currentProjection:{value:new T.Matrix4()},
    sampleOffset:{value:new T.Vector2()},sameVertices:{value:true}});
  let saved,version=-1,layout;
  return {
    begin(reset,offset){
      const camera=engine.camera,vertices=material.bvh.position;
      const key=engine.scene.children.filter(o=>o.isMesh).map(o=>
        [o.id,o.geometry.attributes.position.count,o.geometry.index?.count].join('/')).join(',');
      reset=reset||layout!==key||!saved||saved.image.width!==vertices.image.width;
      layout=key;
      u.currentProjection.value.copy(camera.projectionMatrix);
      if(reset){
        u.priorView.value.copy(camera.matrixWorldInverse);
        u.priorProjection.value.copy(camera.projectionMatrix);
      }
      u.sameVertices.value=reset||vertices.version===version;
      u.priorVertices.value=u.sameVertices.value?vertices:saved;
      u.sampleOffset.value.copy(offset);
      return reset;
    },
    save(){
      const vertices=material.bvh.position,{width,height,data}=vertices.image;
      u.priorView.value.copy(engine.camera.matrixWorldInverse);
      u.priorProjection.value.copy(engine.camera.projectionMatrix);
      if(version===vertices.version)return;
      if(!saved||saved.image.width!==width||saved.image.height!==height){
        saved?.dispose();
        saved=new T.DataTexture(new Float32Array(data.length),width,height,T.RGBAFormat,T.FloatType);
      }
      saved.image.data.set(data);
      saved.needsUpdate=true;
      version=vertices.version;
    },
    dispose(){saved?.dispose();}
  };
}
