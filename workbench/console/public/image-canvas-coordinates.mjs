import {imageCanvasRotation,mapImageCanvasPoint,imageCanvasDirection,imageCanvasMatrix,imageCanvasVisiblePixels} from './uv-selection-geometry.mjs';

// A rotated bounding box keeps the canvas center, but its edges no longer track the document axes.
const orientations=new WeakMap();

export function orientImageCanvas(canvas,edge,angle,mirror,height=edge,origin=[.5,.5]){
  const [cos,sin]=imageCanvasRotation(angle);
  orientations.set(canvas,{edge,height,origin,cos,sin,sign:mirror?-1:1});
}

export function canvasCoordinates(canvas){
  const box=canvas.getBoundingClientRect(),pose=orientations.get(canvas);
  const center=[box.left+box.width/2,box.top+box.height/2];
  const width=pose?.edge??box.width,height=pose?.height??box.height;
  const {cos,sin,sign}=pose??{cos:1,sin:0,sign:1};
  const [u0,v0]=pose?.origin??[.5,.5];
  const axes=[width,height,u0,v0,cos,sin,sign];
  const offset=([u,v])=>mapImageCanvasPoint(0,u,v,axes,center);
  const fromClient=(x,y)=>mapImageCanvasPoint(1,x,y,axes,center);
  const toLocal=host=>([u,v])=>mapImageCanvasPoint(2,u,v,axes,center,host.left,host.top);
  const direction=degrees=>imageCanvasDirection(degrees,cos,sin,sign);
  const visiblePixels=rect=>imageCanvasVisiblePixels(axes,center,rect);
  return {width,height,center,offset,fromClient,toLocal,direction,visiblePixels};
}

export function canvasPoint(canvas,event){
  return canvasCoordinates(canvas).fromClient(event.clientX,event.clientY);
}

export function canvasMatrix(project,size=1){
  return imageCanvasMatrix([project([0,0]),project([1,0]),project([0,1])],size);
}

export function svgCanvasMatrix(project,size){
  return 'matrix('+canvasMatrix(project,size).join(' ')+')';
}
