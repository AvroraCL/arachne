import {documentFrame,editingSide} from './image-document-size.mjs';
import {shapePixelSize} from './uv-selection-geometry.mjs';

export const imageShapeKinds=[['rectangle','矩形'],['ellipse','椭圆']];

function pixelDensity(image){
  if(!image)return [1,1];
  const [,,w,h]=documentFrame(image);
  return [image.width/w,image.height/h];
}

export function imageShapeSize(layer,image){
  const {width,height}=layer.shape;
  const [w,h]=shapePixelSize(width,height,layer.scale,...layer.stretch);
  const [dx,dy]=pixelDensity(image);
  if(dx===dy)return [w*dx,h*dy];
  // An image resize can change the axes independently. Measure each
  // transformed side along its own direction, not the axis-aligned box.
  const angle=(layer.rotation??0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  return [w*Math.hypot(c*dx,s*dy),h*Math.hypot(s*dx,c*dy)];
}

// Area-equivalent diameter of the transformed circular pen tip.
export function pathStrokeUnit(layer,image){
  const {width,height}=layer.shape;
  const [sx,sy]=layer.stretch??[1,1],[dx,dy]=pixelDensity(image);
  return layer.scale*editingSide*Math.sqrt(Math.abs(sx*sy)*dx*dy)/Math.max(width,height);
}
