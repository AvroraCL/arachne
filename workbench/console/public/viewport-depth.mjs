import {modelDepthGeometry} from './uv-selection-geometry.mjs';

export function packViewportPartBounds(parts,previous){
  const length=parts.length*6;
  const bounds=previous?.length===length?previous:new Float64Array(length);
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
