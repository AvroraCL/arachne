import {modelDepthGeometry} from './uv-selection-geometry.mjs';

function packViewportPartBounds(parts){
  const bounds=new Float64Array(parts.length*6);
  let index=0;
  for(const {min,max} of parts){
    bounds[index++]=min.x;bounds[index++]=min.y;bounds[index++]=min.z;
    bounds[index++]=max.x;bounds[index++]=max.y;bounds[index++]=max.z;
  }
  return bounds;
}

export function depthRangeForBounds(bounds,eye,forward,orthographic=false,partBounds=[],cornerCosine=0){
  return modelDepthGeometry(bounds,eye,forward,orthographic,
    partBounds instanceof Float64Array?partBounds:packViewportPartBounds(partBounds),cornerCosine);
}
