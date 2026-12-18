import {checkedLighting,lightingFields,retainedSky} from './lighting-state.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';

export const renderLightingPresets={source:'源场景',studio:'摄影棚',soft:'柔光',daylight:'日光',custom:'自定义'};
export const renderLightKinds={point:'点光',sun:'日光',spot:'聚光',area:'面光'};
export const renderLightingDefaults=Object.freeze({
  preset:'source',lightStrength:1,environmentStrength:1,rotation:0,environmentColor:'#777777'
});
export const studioGroundDefaults=Object.freeze({enabled:false,color:'#626467'});
const limits=processRenderLighting({operation:'limits'});
export const renderLightingLimits=Object.freeze(limits.lighting);
export const renderLightLimit=limits.count;
export const renderLightRanges=Object.freeze(limits.light);
export const presetRenderLights=preset=>processRenderLighting({operation:'preset',preset});
export function checkRenderLighting(value){
  const hdr=retainedSky(value);
  const next=processRenderLighting({operation:'check',value:hdr?lightingFields(value,true):value,retainedPanorama:!!hdr});
  return checkedLighting(next,hdr);
}
// Only the light rig is consumed by Rust's Lighting. In particular, never
// serialize the environment panorama on every gizmo move or light keyframe.
const rig=({preset,lightStrength,rotation,lights})=>({preset,lightStrength,rotation,lights});
export const renderLightPlan=(lighting,center,radius)=>processRenderLighting({operation:'plan',lighting:rig(lighting),center,radius});
export const renderSceneLightPlan=(lighting,center,radius)=>processRenderLighting({operation:'sceneLights',lighting:rig(lighting),center,radius});
export function resolvedLightKind(light){
  if(light?.kind&&Object.hasOwn(renderLightKinds,light.kind))return light.kind;
  const name=light?.name||'';
  if(name.startsWith('点光'))return 'point';
  if(name.startsWith('日光'))return 'sun';
  if(name.startsWith('聚光'))return 'spot';
  return 'area';
}
