import {installSecondaryUv,updateSecondaryUv} from './trace-secondary-uv.mjs';
import {installTraceOcclusion} from './trace-occlusion.mjs';
import {installTraceUnlit} from './trace-unlit.mjs';
import {installGlassOptics} from './path-trace-glass.mjs';
import {installTraceMapUsage} from './trace-map-usage.mjs';
import {useFrameAttributes} from './trace-frame-attributes.mjs';
import {specializeTraceShader} from './uv-selection-geometry.mjs';
import {traceCompiler} from './trace-compiler.mjs';
import {stableTraceLights} from './trace-sampling-sequence.mjs';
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

// Live paint packs height in R and opacity in G. Match Three's alphaMap
// convention on both visible surfaces and the separate shadow-ray path.
function installPaintOpacity(shader){
  const sample='texture2D( textures, vec3( uvPrime.xy, material.alphaMap ) )';
  const source=shader.fragmentShader;
  const apply='albedo.a *= '+sample+'.x;';
  if(source.split(apply).length!==3)throw Error('路径追踪透明贴图接口已变化');
  shader.fragmentShader=source.replaceAll(apply,`
    vec4 maskSample = ${sample};
    #ifdef ARACHNE_UDIM_PAGES
      // Local coverage already replaces opacity and the original map alpha.
      if (maskSample.a < 0.) albedo.a = maskSample.g * (material.vertexColors ? vertexColor.a : 1.);
      else
    #endif
    albedo.a *= maskSample.g;
  `);
}

// three-gpu-pathtracer 0.0.24 releases the main render targets but retains
// the uniform textures and the low-res pass. These belong to the tracer.
// Scene materials, background maps and atlas pages have separate owners.
function releaseTraceResources(engine){
  const passes=[engine._pathTracer,engine._lowResPathTracer];
  for(const pass of passes){
    pass.material.removeEventListener('recompilation',pass._compileFunction);
    pass._blendQuad.material.dispose();
  }
  for(const material of new Set(passes.map(p=>p.material))){
    material.bvh.dispose();
    material.attributesArray.dispose();
    material.materialIndexAttribute.dispose();
    material.materials.dispose();
    material.lights.tex.dispose();
    material.envMapInfo.dispose();
    material.stratifiedTexture.dispose();
    material.stratifiedOffsetTexture.dispose();
    material.dispose();
  }
  engine._colorBackground?.dispose();
  engine._internalBackground?.dispose();
  engine._lowResPathTracer.dispose();
}

export async function createPathTracingEngine(renderer){
  if(!renderer.extensions.has('EXT_color_buffer_float'))
    throw Error('当前图形设备不支持路径追踪所需的浮点颜色缓冲');
  backend??=import('three-gpu-pathtracer').catch(error=>{backend=null;throw error;});
  const library=await backend;
  if(!renderer.getContextAttributes())throw Error('路径追踪初始化时图形设备连接中断');
  // setScene in three-gpu-pathtracer 0.0.24 updates every GPU table, even
  // on BVH refits. Keep its geometry handling and skip unchanged tables only
  // during synchronous refits. A reordered material index always invalidates.
  class SequenceTracer extends library.WebGLPathTracer{
    setScene(...args){
      // The upstream constructor already calls setScene on an empty scene.
      if(!this.compiler){
        this.compiler=traceCompiler(renderer,()=>this._pathTracer._primaryTarget);
        // Delay the constructor's empty scene and all initial patches until
        // we know the actual camera, textures, background and fog flags.
        for(const pass of [this._pathTracer,this._lowResPathTracer]){
          pass.compileMaterial=mesh=>this.compileReady?this.compiler.schedule(mesh):Promise.resolve();
        }
        return super.setScene(...args);
      }
      const result=super.setScene(...args);
      if(!this.compileReady)this.compileTrace();
      return result;
    }
    compileTrace(){
      this.compileReady=true;
      const shader=this._pathTracer.material;
      shader.onBeforeRender();
      shader.needsUpdate=true;
    }
    renderSample(){
      this.compiler.check();
      return super.renderSample();
    }
    dispose(){
      if(this.released)return;
      this.released=true;
      this.compiler.dispose();
      releaseTraceResources(this);
      super.dispose();
    }
    setFrame(scene,camera,materials,lights){
      this.frameReuse={materials:materials?this._materials:null,lights};
      try{return this.setScene(scene,camera);}
      finally{this.frameReuse=null;}
    }
    updateMaterials(){
      const old=this.frameReuse?.materials;
      if(!old||old.length!==this._materials.length||old.some((m,i)=>m!==this._materials[i]))super.updateMaterials();
      updateSecondaryUv(this);
    }
    updateEnvironment(){if(!this.frameReuse?.lights)super.updateEnvironment();}
    updateLights(){if(!this.frameReuse?.lights)super.updateLights();}
  }
  const engine=new SequenceTracer(renderer);
  stableTraceLights(engine);
  useFrameAttributes(engine,renderer);
  installThinSurfaceStep(engine._pathTracer.material);
  installPaintOpacity(engine._pathTracer.material);
  installGlassOptics(engine._pathTracer.material);
  installTraceUnlit(engine._pathTracer.material);
  installTraceMapUsage(engine._pathTracer.material);
  installSecondaryUv(engine._pathTracer.material);
  installTraceOcclusion(engine._pathTracer.material);
  // Three already keys programs by ARACHNE_MAPS. Only specialize a cache
  // miss, after all UV, atlas and motion patches, never the reusable source.
  engine._pathTracer.material.onBeforeCompile=program=>{
    program.fragmentShader=specializeTraceShader(program.fragmentShader,program.defines.ARACHNE_MAPS);
  };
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
