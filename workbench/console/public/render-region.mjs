import {resolveRenderRegionPixels} from './uv-selection-geometry.mjs';
import {checkProjectRenderRegion as checkRenderRegion} from './paint-delivery-options.mjs';
export {checkRenderRegion};

export function renderRegionPixels(region,width,height){
  if(!region?.enabled)return null;
  const {x0,y0,x1,y1,crop}=checkRenderRegion(region);
  const {pixels,output}=resolveRenderRegionPixels([x0,y0,x1,y1],width,height,crop);
  return {frame:[width,height],pixels,crop,output};
}
