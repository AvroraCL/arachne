import {installGlassOptics} from './path-trace-glass.mjs';
import {useFrameAttributes} from './trace-frame-attributes.mjs';
let backend;

// In 0.0.24 all discarded faces advance by 1e-4 * max(abs(world point)).
// A lateral translation of 120 m then skips even a centimetre of backing.
// Bound roundoff along the crossed normal, including ray travel. Keep the
// library's original bias on visible BSDF hits to avoid changing reflections.
function installThinSurfaceStep(shader){
  const skip='ray.origin = stepRayOrigin( ray.origin, ray.direction, - surfaceHit.faceNormal, surfaceHit.dist );';
  const source=shader.fragmentShader;
  if(!source.includes(skip))throw Error('路径追踪透明表面接口已变化');
  shader.fragmentShader=source.replaceAll(skip,`{
    vec3 offset = -surfaceHit.faceNormal;
    vec3 travel = ray.direction * surfaceHit.dist;
    vec3 point = ray.origin + travel;
    float precisionScale = dot(abs(offset), abs(point) + abs(travel));
    ray.origin = point + offset * max(4.e-5, 2.e-6 * (1. + precisionScale));
  }`);
}

export async function createPathTracingEngine(renderer){
  if(!renderer.extensions.has('EXT_color_buffer_float'))
    throw Error('当前图形设备不支持路径追踪所需的浮点颜色缓冲');
  backend??=import('three-gpu-pathtracer').catch(error=>{backend=null;throw error;});
  const library=await backend;
  if(!renderer.getContextAttributes())throw Error('路径追踪初始化时图形设备连接中断');
  // setScene in three-gpu-pathtracer 0.0.24 updates every GPU table, even
  // on BVH refits. Keep its geometry handling and skip unchanged tables only
  // during synchronous export. A reordered material index always invalidates.
  class SequenceTracer extends library.WebGLPathTracer{
    setFrame(scene,camera,materials,lights){
      this.frameReuse={materials:materials?this._materials:null,lights};
      try{return this.setScene(scene,camera);}
      finally{this.frameReuse=null;}
    }
    updateMaterials(){
      const old=this.frameReuse?.materials;
      if(!old||old.length!==this._materials.length||old.some((m,i)=>m!==this._materials[i]))super.updateMaterials();
    }
    updateEnvironment(){if(!this.frameReuse?.lights)super.updateEnvironment();}
    updateLights(){if(!this.frameReuse?.lights)super.updateLights();}
  }
  const engine=new SequenceTracer(renderer);
  useFrameAttributes(engine,renderer);
  installThinSurfaceStep(engine._pathTracer.material);
  installGlassOptics(engine._pathTracer.material);
  // In 0.0.24 a fresh gradient reports a white top but has empty pixels.
  // Seed both poles so the first white backdrop survives the cache check.
  const background=new library.GradientEquirectTexture(16);
  background.bottomColor.copy(background.topColor);
  background.update();
  engine._colorBackground=background;
  engine.renderDelay=0;
  engine.fadeDuration=0;
  engine.minSamples=1;
  engine.rasterizeScene=false;
  return {engine,library};
}
