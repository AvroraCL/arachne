import {brushGridScale,editingSide} from './image-document-size.mjs';
import {shapePixelSize} from './uv-selection-geometry.mjs';

export const imageShapeKinds=[['rectangle','矩形'],['ellipse','椭圆']];

export function imageShapeSize(layer){
  const {width,height}=layer.shape;
  return shapePixelSize(width,height,layer.scale,...layer.stretch);
}

// The document frame can cover only part of the editing grid. A transformed
// circular tip has area-equivalent diameter sqrt(|sx sy|) times the original.
export function pathStrokeUnit(layer,image){
  const {width,height}=layer.shape;
  const [sx,sy]=layer.stretch??[1,1];
  return layer.scale*editingSide*Math.sqrt(Math.abs(sx*sy))/(Math.max(width,height)*brushGridScale(image));
}
