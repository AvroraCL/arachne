import {dragWarpGeometry,imagePlacementGeometry,mapMaskWarpGeometry,sampleWarpGeometry,
  validateWarpGeometry,warpCssTransform} from './uv-selection-geometry.mjs';

export const warpModes=[
  ['skew','斜切'],['distort','四角扭曲'],['perspective','透视'],['mesh','网格变形'],['smooth','平滑网格变形']
];
export const quadPoints=[[0,0],[1,0],[1,1],[0,1]];
export const meshPoints=Array.from({length:9},(_,i)=>[(i%3)/2,Math.floor(i/3)/2]);
export const meshTriangles=[
  [0,1,4],[0,4,3],[1,2,5],[1,5,4],[3,4,7],[3,7,6],[4,5,8],[4,8,7]
];
export const warpBase=mode=>mode==='mesh'?meshPoints:quadPoints;
export const smoothMeshSteps=[2,3,4,5];
export const isMeshWarp=warp=>warp?.mode==='mesh'||warp?.mode==='smooth';

export function smoothMesh(u,v,source){
  return {mode:'smooth',u,v,points:warpPoints(source,v.flatMap(y=>u.map(x=>[x,y])))};
}
export function createSmoothMesh(cells,source){
  const knots=Array.from({length:cells+1},(_,i)=>i/cells);
  return smoothMesh(knots,knots,source);
}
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
  return warpPoints({mode:'distort',points},meshPoints);
}

export function dragWarpPoint(base,index,point){
  return {...base,points:dragWarpGeometry(base,index,point)};
}
