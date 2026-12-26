import {materialStackSchema} from './uv-selection-geometry.mjs';

const {maskDefaults,maskGenerators,maskLabels,maskBlends,maskLimit}=materialStackSchema();
export const maskGeneratorFields=maskGenerators,maskEffectLabels=maskLabels,
  maskEffectBlends=maskBlends,maskEffectLimit=maskLimit;
export const maskEffectBlendLabel=mode=>maskEffectBlends.find(([key])=>key===mode)?.[1];

export function maskEffectName(effect,assets){
  if(effect.kind==='texture'&&effect.pattern==='image'&&assets?.[effect.asset]?.name?.startsWith('连通块保护 · '))return '连通块保护';
  return maskEffectLabels[effect.kind]||effect.kind;
}

export function newMaskEffect(kind){
  const effect={kind,enabled:true,opacity:1};
  const fields=Object.hasOwn(maskGenerators,kind)?maskGenerators[kind]:null;
  if(fields)return {...effect,blend:['microRelief','hsl','directionalBlur','blur','sharpen','dilate','erode','outline'].includes(kind)?'replace':'multiply',...Object.fromEntries(fields.map(({key,value})=>[key,value]))};
  return Object.hasOwn(maskDefaults,kind)?{...effect,...maskDefaults[kind]}:effect;
}
