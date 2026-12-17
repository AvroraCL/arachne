import {installGlassOptics} from './path-trace-glass.mjs';
let backend;

export async function createPathTracingEngine(renderer){
  if(!renderer.extensions.has('EXT_color_buffer_float'))
    throw Error('当前图形设备不支持路径追踪所需的浮点颜色缓冲');
  backend??=import('three-gpu-pathtracer').catch(error=>{backend=null;throw error;});
  const library=await backend;
  if(!renderer.getContextAttributes())throw Error('路径追踪初始化时图形设备连接中断');
  const engine=new library.WebGLPathTracer(renderer);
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
