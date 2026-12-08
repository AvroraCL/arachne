import {processRenderCamera} from './uv-selection-geometry.mjs';

export const renderOpticsFields=Object.freeze(processRenderCamera({operation:'limits'}));
export const renderOpticsDefaults=Object.freeze({
  enabled:true,focusMode:'target',focusDistance:10,fStop:2.8,blades:0,rotation:0,ratio:1
});

export const checkRenderOptics=value=>processRenderCamera({
  operation:'check',value,keyCount:Object.keys(value??{}).length
});
export const matchesRenderOptics=(expected,actual)=>processRenderCamera({
  operation:'match',expected:expected||null,actual
});
export const focalLengthFromFov=(fov,aspect=16/9,sensorWidth=36)=>processRenderCamera({
  operation:'focalFromFov',fov,aspect,sensorWidth
});
export const fovFromFocalLength=(focalLength,aspect=16/9,sensorWidth=36)=>processRenderCamera({
  operation:'fovFromFocal',focalLength,aspect,sensorWidth
});
