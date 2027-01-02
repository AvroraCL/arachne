// Consume only the same frozen inputs as the browser renderer. Keep unsupported
// features explicit so a successful job cannot silently drop part of a scene.
import {renderEnvironment} from './path-trace-inputs.mjs';
import {renderLimits} from './public/render-limits.mjs';
import {execFile} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';
import {sha256File} from './file-fingerprint.mjs';
import {displayParameters,renderAppearanceDefaults} from './public/render-appearance.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';
import {resolvedLightKind} from './public/render-lighting.mjs';

export function nativeLimitations(input){
  const {settings:s,appearance,lighting}=input;
  const unsupported=[];
  if(s.fileFormat==='PNG'?(![8,16].includes(s.bitDepth)||s.pngSpace&&s.pngSpace!=='srgb'):
    s.fileFormat!=='OPEN_EXR'||![16,32].includes(s.bitDepth)||s.multilayer)unsupported.push('输出格式或色彩空间');
  if([s.width,s.height].some(v=>v>renderLimits.maxDimension)||s.samples>renderLimits.maxSamples||s.maxBounces>32)
    unsupported.push('尺寸、采样或反弹次数超过工作台上限');
  if(s.device==='cpu')unsupported.push('CPU');
  if(lighting?.world)unsupported.push('世界环境');
  if(input.modeling?.steps?.length||Object.keys(input.objectShading??{}).length)unsupported.push('建模步骤或着色覆盖');
  if(input.deliveredAtlas||input.layerObjects||input.layerMaterial||input.holdout?.length)unsupported.push('UDIM 或视图层');
  if(Object.keys(input.glassSurfaces??{}).length||
    Object.values(input.sourceMaterials??{}).some(m=>m.mark||m.transmission))unsupported.push('玻璃或投射标识');
  if([input.visibility,input.defaultVisibility].some(v=>Object.values(v??{}).some(x=>x===false)))unsupported.push('物体可见性覆盖');
  if(!['AgX','Standard'].includes(appearance?.viewTransform??'AgX'))unsupported.push('显示变换');
  return unsupported;
}

export function nativeInput(input){
  const {settings:s,appearance,lighting}=input;
  const unsupported=nativeLimitations(input);
  if(unsupported.length)throw Error('原生路径暂不支持'+unsupported.join('、')+'，请去掉 --native 使用默认渲染器');
  const display=Array.from(displayParameters(appearance??renderAppearanceDefaults));
  const lights=lighting?.lights?.map(light=>({...light,kind:resolvedLightKind(light)}));
  return {...input,referenceMemoryMiB:capacity.memoryMiB,settings:{...s,maxBounces:Math.max(1,s.maxBounces)},display,lighting:lights?{...lighting,lights}:lighting};
}

export async function renderNativeFrame(input,files,{signal,pngFile,onSample}){
  signal?.throwIfAborted();
  const request=JSON.stringify({input:nativeInput(input),files});
  const report=await new Promise((resolve,reject)=>{
    const task=execFile(paintToolsExecutable(),['trace-frame',pngFile],{
      signal,env:renderEnvironment(paintToolsExecutable(),input.settings.oidn),timeout:30*60*1000,windowsHide:true,encoding:'utf8'
    },(error,stdout,stderr)=>{
      if(error)return reject(signal?.reason??Error((stderr.trim()||error.message)+'。可去掉 --native 使用默认渲染器'));
      try{resolve(JSON.parse(stdout));}catch(e){reject(e);}
    });
    task.stdin.on('error',()=>{});
    task.stdin.end(request);
  });
  const {backend,traversal,canvasMaps,atlasBytes,textureMs,renderMs,totalMs,maps:uploads,camera,samples}=report;
  const sha256=await sha256File(pngFile,{signal});
  onSample?.(samples);
  const exrSha256=input.settings.fileFormat==='OPEN_EXR'?await sha256File(pngFile.replace(/\.png$/i,'.exr'),{signal}):undefined;
  return {camera,samples,oidn:report.oidn,exrSha256,stagedPng:{sha256},
    textureSampling:{backend,traversal,canvasMaps,atlasBytes,textureMs,renderMs,totalMs,uploads,reduced:false}};
}
