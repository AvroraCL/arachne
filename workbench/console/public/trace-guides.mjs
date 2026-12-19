// The engine accumulates opaque samples with NormalBlending. Use that same
// sample weight, jitter and visibility for the guides, including displaced
// water. There is no second camera pass or extra intersection per pixel.
import * as T from 'three';

const main='void main() {';
const surface='scatterRec = bsdfSample( - ray.direction, surf );';
const outputs=`
  layout(location=1) out highp vec4 paintAlbedo;
  layout(location=2) out highp vec4 paintNormal;
  bool wroteFeature=false;
  void firstFeature(vec3 albedo,vec3 normal){
    if(wroteFeature)return;
    paintAlbedo.rgb=clamp(albedo,0.,1.);
    paintNormal.rgb=normal*.5+.5;
    wroteFeature=true;
  }
`;

export function installTraceGuides(engine,renderer,guides=true,motion=false){
  const count=1+(guides?2:0)+(motion?1:0);
  const path=engine._pathTracer,old=path._primaryTarget,material=path.material;
  const source=material.fragmentShader;
  if(!source.includes(main)||!source.includes(surface))throw Error('路径追踪材质辅助通道接口不兼容');
  if(!renderer.extensions.has('EXT_float_blend')||renderer.getContext().getParameter(renderer.getContext().MAX_DRAW_BUFFERS)<count)
    throw Error('设备不支持多通道浮点混合，请使用原生尺寸和普通 OIDN，关闭跨帧降噪');
  const target=new T.WebGLRenderTarget(old.width,old.height,{
    count,depthBuffer:false,
    format:T.RGBAFormat,type:T.UnsignedByteType,
    magFilter:T.NearestFilter,minFilter:T.NearestFilter
  });
  target.texture.type=T.FloatType;
  if(motion)target.textures.at(-1).type=T.FloatType;
  old.dispose();
  path._primaryTarget=target;
  if(!guides)return;
  material.defines.ARACHNE_GUIDES=1;
  material.fragmentShader=source.replace(main,outputs+main+`
    paintAlbedo=vec4(0.,0.,0.,opacity);
    paintNormal=vec4(.5,.5,.5,opacity);
  `).replace(surface,'firstFeature(surf.color,surf.normal);\n'+surface);
  material.needsUpdate=true;
}

// One readback allocation per export size. Reuse both staging buffers and
// the Float32 colour texture after inference finishes.
export function captureSamples(renderer,{width,height},guided){
  const n=width*height*4;
  const color={data:new Float32Array(n),width,height};
  const inputs={color};
  if(guided){
    inputs.albedo=new ImageData(width,height);
    inputs.normal=new ImageData(width,height);
  }
  return {width,height,async read(target){
    if(guided&&target.textures.length<3)throw Error('保留细节需要不透明输出，请改用普通 OIDN');
    const read=(pixels,index)=>renderer.readRenderTargetPixelsAsync(target,0,0,width,height,pixels,undefined,index);
    const pending=[read(color.data,0)];
    if(guided){
      pending.push(read(new Uint8Array(inputs.albedo.data.buffer),1),read(new Uint8Array(inputs.normal.data.buffer),2));
    }
    await Promise.all(pending);
    return inputs;
  }};
}
