import {processRenderOptions} from './uv-selection-geometry.mjs';

export const cyclesRenderPasses=Object.freeze({
  depth:{label:'深度',layer:'Depth',channels:'V'},
  normal:{label:'法线',layer:'Normal',channels:'XYZ'},
  ao:{label:'环境遮蔽',layer:'AO',channels:'RGBA'},
  diffuse:{label:'漫反射颜色',layer:'Diffuse',channels:'RGBA'},
  specular:{label:'光泽颜色',layer:'Specular',channels:'RGBA'},
  emission:{label:'自发光',layer:'Emission',channels:'RGBA'},
  environment:{label:'环境光',layer:'Environment',channels:'RGBA'}
});
export const cyclesPassBudget=768*1024*1024;

export function checkCyclesRenderPasses(value,width,height){
  return processRenderOptions({operation:'passes',raw:value??null,width,height,fields:cyclesRenderPasses,budget:cyclesPassBudget});
}

export function renderPassChannels(selected){
  return [...'RGBA'].map(channel=>'Combined.'+channel).concat(selected.flatMap(key=>{
    const {layer,channels}=cyclesRenderPasses[key];return [...channels].map(channel=>layer+'.'+channel);
  }));
}
