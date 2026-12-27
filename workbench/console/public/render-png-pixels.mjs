import * as THREE from 'three';
import {completedPathTraceTarget,setPathTraceDisplay} from './path-trace-display.mjs';
import {linearSRGBToWorkingMatrix} from './image-display-rgb.mjs';
import {projectTone} from './path-trace-lighting.mjs';
import {pngScanlinePacker} from './image-move-kernel.mjs';
import {processRenderOutput} from './uv-selection-geometry.mjs';

// Encode the shared display look into the selected output primaries. Only
// sRGB and Display P3 share the sRGB display curve.
export function setPngOutputSpace(material,space){
  if(!space||space==='srgb')return;
  material.uniforms.arachneOutputMatrix={value:new THREE.Matrix3().set(...linearSRGBToWorkingMatrix(space))};
  material.fragmentShader=processRenderOutput({action:'pngProfile',fragment:material.fragmentShader,space});
  material.needsUpdate=true;
}

// Read straight, display-transformed samples directly from the final path-trace
// texture. Packing the high and low bytes separately avoids an 8-bit canvas copy.
import {bandStrips} from './render-bands.mjs';
export async function downloadPngScanlines(renderer,engine,settings,region,appearance,band){
  const state=band?.state??{};
  const {autoClear,toneMapping,toneMappingExposure}=renderer;
  const {width,height,bitDepth,transparent}=settings,wide=bitDepth===16;
  const {output,left,strips}=processRenderOutput({action:'pngStrips',frame:[width,height],region});
  const quad=engine._quad,material=quad.material;
  const pack=await pngScanlinePacker();
  setPathTraceDisplay(material,appearance);
  material.opacity=1;
  material.uniforms.map.value=completedPathTraceTarget(engine).texture;
  material.uniforms.arachneLowByte={value:false};
  if(!state.png)material.fragmentShader=processRenderOutput({action:'pngQuantize',fragment:material.fragmentShader,wide,transparent:!!transparent});
  material.blending=THREE.NoBlending;material.premultipliedAlpha=false;material.needsUpdate=true;
  Object.assign(renderer,projectTone(appearance));
  renderer.setRenderTarget(null);renderer.setScissorTest(true);renderer.autoClear=false;
  if(!state.png){
    const deflate=new CompressionStream('deflate');
    state.png={writer:deflate.writable.getWriter(),blob:new Response(deflate.readable).blob()};
  }
  const gl=renderer.getContext(),{writer,blob}=state.png;
  for(const {read,rows} of bandStrips(strips,band)){
    const strip=pack(output[0],rows,wide,left,read?.[2]??0,!transparent);
    if(read){
      renderer.setScissor(...read);
      const draw=(bytes,lowByte)=>{
        material.uniforms.arachneLowByte.value=lowByte;
        quad.render(renderer);
        gl.readPixels(...read,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      };
      draw(strip.high,false);
      if(wide)draw(strip.low,true);
      if(gl.isContextLost())throw Error('读取 PNG 时图形设备连接中断');
    }
    await writer.write(strip.finish());
  }
  renderer.setScissorTest(false);
  Object.assign(renderer,{autoClear,toneMapping,toneMappingExposure});
  if(band&&!band.last)return;
  await writer.close();
  const anchorElement=document.createElement('a');
  anchorElement.href=URL.createObjectURL(await blob);anchorElement.download='render-scanlines.zlib';anchorElement.click();
}
