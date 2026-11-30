import {resolveRenderRegionPixels,validRenderRegionCoordinates} from './uv-selection-geometry.mjs';

const coordinates=['x0','y0','x1','y1'];
export function checkRenderRegion(region){
  if(!region||typeof region!=='object'||Array.isArray(region)||Object.keys(region).length!==6||
    typeof region.enabled!=='boolean'||typeof region.crop!=='boolean'||
    !coordinates.every(key=>Object.hasOwn(region,key))||
    !validRenderRegionCoordinates(coordinates.map(key=>region[key])))throw Error('渲染区域无效');
  return {enabled:region.enabled,crop:region.crop,...Object.fromEntries(coordinates.map(key=>[key,region[key]]))};
}

export function renderRegionPixels(region,width,height){
  if(!region?.enabled)return null;
  const {x0,y0,x1,y1,crop}=checkRenderRegion(region);
  const {pixels,output}=resolveRenderRegionPixels([x0,y0,x1,y1],width,height,crop);
  return {frame:[width,height],pixels,crop,output};
}
