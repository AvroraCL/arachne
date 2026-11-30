import {processRenderLighting} from './uv-selection-geometry.mjs';

export const renderLightingPresets={source:'源场景',studio:'摄影棚',soft:'柔光',daylight:'日光',custom:'自定义'};
export const renderLightingDefaults=Object.freeze({
  preset:'source',lightStrength:1,environmentStrength:1,rotation:0,environmentColor:'#777777'
});
export const studioGroundDefaults=Object.freeze({enabled:false,color:'#626467'});
const limits=processRenderLighting({operation:'limits'});
export const renderLightingLimits=Object.freeze(limits.lighting);
export const renderLightLimit=limits.count;
export const renderLightRanges=Object.freeze(limits.light);
export const presetRenderLights=preset=>processRenderLighting({operation:'preset',preset});
export const checkRenderLighting=value=>processRenderLighting({operation:'check',value});
export const renderLightPlan=(lighting,center,radius)=>processRenderLighting({operation:'plan',lighting,center,radius});
