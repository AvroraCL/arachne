import * as THREE from 'three';
import {completedPathTraceTarget,setPathTraceDisplay} from './path-trace-display.mjs';
import {projectTone} from './path-trace-lighting.mjs';

// Use the same display transform as the final frame, before PNG quantization.
// Only the small display copy leaves WebGL. Never read back the float atlas.
export function createSamplePreview(renderer,engine,settings,region,appearance,bands){
  let pending=false,canvas;
  // Clone before PNG profiles and band-specific packing change the shader.
  const quad=engine._quad,material=quad.material.clone();
  const {width,height}=settings;
  const scale=Math.min(1,1600/Math.max(width,height));
  const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
  const [x,y,right,bottom]=region?.pixels??[0,0,width,height];
  const left=Math.floor(x*w/width),origin=Math.floor(y*h/height);
  const sw=Math.ceil(right*w/width)-left,rows=Math.ceil(bottom*h/height)-origin;
  function draw({start,end,offset,size,left:windowLeft,span}){
    const first=Math.max(start,y),last=Math.min(end,bottom);
    if(first>=last)return false;
    const top=Math.floor(first*h/height);
    const sh=(last===bottom?Math.ceil(last*h/height):Math.floor(last*h/height))-top;
    if(!sh)return false;
    canvas??=new OffscreenCanvas(region?.crop?sw:w,region?.crop?rows:h);
    const ctx=canvas.getContext('2d'),original=quad.material;
    const {toneMapping,toneMappingExposure,autoClear}=renderer;
    const target=renderer.getRenderTarget();
    const viewport=renderer.getViewport(new THREE.Vector4()),scissor=renderer.getScissorTest();
    try{
      setPathTraceDisplay(material,appearance);
      Object.assign(renderer,projectTone(appearance),{autoClear:false});
      renderer.setRenderTarget(null);
      // Read within the allocated window, excluding any denoising overlap.
      const scaledWidth=Math.ceil(span*w/width);
      const sourceX=Math.max(0,Math.min(scaledWidth-1,Math.round((x-windowLeft)*w/width)));
      const scaledSize=Math.ceil(size*h/height),skip=Math.round((first-offset)*h/height);
      renderer.setViewport(0,sh+skip-scaledSize,scaledWidth,scaledSize);
      renderer.setScissorTest(false);
      material.map=completedPathTraceTarget(engine).texture;
      quad.material=material;
      quad.render(renderer);
      const dx=region?.crop?0:left,dy=region?.crop?top-origin:top;
      ctx.clearRect(dx,dy,sw,sh);
      ctx.drawImage(renderer.domElement,sourceX,size-sh,Math.min(sw,scaledWidth-sourceX),sh,dx,dy,sw,sh);
      return true;
    }finally{
      quad.material=original;
      Object.assign(renderer,{toneMapping,toneMappingExposure,autoClear});
      renderer.setViewport(viewport);
      renderer.setScissorTest(scissor);
      renderer.setRenderTarget(target);
    }
  }
  async function publish(index,sample){
    const blob=await canvas.convertToBlob({type:'image/webp',quality:.91});
    const query=new URLSearchParams({sample,band:index+1,bands:bands.length});
    await fetch('/render-preview?'+query,{method:'POST',body:await blob.arrayBuffer()});
  }
  return (index,sample)=>{
    // Keep the last pixels of each band even if the encoder is still busy.
    if(pending&&sample!==settings.samples)return;
    try{
      if(!draw(bands[index])||pending)return;
      pending=true;
      publish(index,sample).catch(error=>console.warn('预览帧不可用',error)).finally(()=>{pending=false;});
    }catch(error){console.warn('预览帧不可用',error);}
  };
}
