import {dragWarpGeometry,editWarpMesh,imagePlacementGeometry,mapMaskWarpGeometry,sampleWarpGeometry,
  validateWarpGeometry,warpCssTransform} from './uv-selection-geometry.mjs';

export const warpModes=[
  ['skew','斜切'],['distort','四角扭曲'],['perspective','透视'],['mesh','网格变形'],['smooth','平滑网格变形']
];
export const quadPoints=[[0,0],[1,0],[1,1],[0,1]];
export const smoothMeshSteps=editWarpMesh({action:'densities'});
export const isMeshWarp=warp=>warp?.mode==='mesh'||warp?.mode==='smooth';

export const smoothMesh=(u,v,source)=>editWarpMesh({action:'resample',u,v,source});
export const createSmoothMesh=(cells,source)=>editWarpMesh({action:'resize',cells,source});
export const switchWarpMode=(mode,source)=>editWarpMesh({action:'switch',mode,source});
export const insertWarpLine=(source,axis,index)=>editWarpMesh({action:'insert',source,axis,index});
export const validImageWarp=validateWarpGeometry;

export function imagePlacementDimensions(layer,assets){
  return layer.kind==='shape'?layer.shape:layer.embedded??assets[layer.asset];
}

export function imagePlacement(layer,assets){
  const dimensions=imagePlacementDimensions(layer,assets);
  return dimensions?imagePlacementGeometry(dimensions,layer):null;
}

export function warpPoints(warp,points,inverse=false,allowOutside=false){
  return warp?sampleWarpGeometry(warp,points,inverse,allowOutside):points;
}

export function warpPoint(warp,point,inverse=false,allowOutside=false){
  return warpPoints(warp,[point],inverse,allowOutside)[0];
}

export function imageQuadTransform(project,width,height){
  return warpCssTransform(quadPoints.map(project),width,height);
}

export const identityImageSpace=Object.freeze([1,0,0,1,0,0]);

// A mask edit uses the canvas coordinates at the time it was made.
export function mapImageMaskPoints(layer,edit,points,inverse=false){
  const current=layer.maskTransform??identityImageSpace,authored=edit.maskSpace??identityImageSpace;
  const steps=layer.maskWarpSteps?.slice(edit.maskWarpIndex??0)??[];
  return mapMaskWarpGeometry(points,current,authored,steps,inverse);
}

export function mapImageMaskPoint(layer,edit,point,inverse=false){
  return mapImageMaskPoints(layer,edit,[point],inverse)[0];
}

export function warpMesh(points){
  return switchWarpMode('mesh',{mode:'distort',points}).points;
}

export function dragWarpPoint(base,index,point,start,shift){
  return {...base,points:dragWarpGeometry(base,index,point,start,shift)};
}
