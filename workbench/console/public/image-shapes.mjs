import {shapePixelSize} from './uv-selection-geometry.mjs';

export const imageShapeKinds=[['rectangle','矩形'],['ellipse','椭圆']];

export function imageShapeSize(layer){
  const {width,height}=layer.shape;
  return shapePixelSize(width,height,layer.scale,...layer.stretch);
}
