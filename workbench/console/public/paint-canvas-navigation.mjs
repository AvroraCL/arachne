import {uvCanvasZoomPercent,uvCanvasScale,uvCanvasResizeScale,zoomCanvasPose} from './uv-selection-geometry.mjs';

// The pose scale is relative to the fitted square; percentages use original UV pixels.
export function canvasZoomPercent(pose,viewport){
  return uvCanvasZoomPercent(pose.scale,viewport);
}
export const canvasScale=uvCanvasScale;
export function zoomCanvas(pose,viewport,factor,point){
  if(!Number.isFinite(factor)||factor<=0)return {...pose};
  const scale=canvasScale(canvasZoomPercent(pose,viewport)*factor,viewport);
  if(scale===null)return {...pose};
  const x=(point?.x??viewport.width/2)-viewport.width/2;
  const y=(point?.y??viewport.height/2)-viewport.height/2;
  const [next,[panX,panY]]=zoomCanvasPose(pose.scale,[pose.x,pose.y],scale,scale,scale,x,y);
  return {scale:next,x:panX,y:panY};
}
export function resizeCanvas(pose,previous,next){
  return {...pose,scale:uvCanvasResizeScale(pose.scale,previous,next)};
}
