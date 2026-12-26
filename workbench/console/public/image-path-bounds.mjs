import {planDrawingVector} from './uv-selection-geometry.mjs';

// Path layers have transparent editing margins. Project the same flattened
// Béziers that Rust rasterizes, accounting for rotated, stretched strokes.
export function pathInkBounds({width,height,geometry,contours=[],stroke,strokeWidth},corners){
  const bounds=[];
  for(const i of [0,1]){
    const x=(corners[1][i]-corners[0][i])/width,y=(corners[3][i]-corners[0][i])/height;
    const angle=Math.atan2(y,x)*180/Math.PI;
    const [low,high]=planDrawingVector({action:'project',paths:[geometry,...contours],size:[width,height],angle})
      .map(([u,v])=>corners[0][i]+u*x+v*y);
    const padding=stroke?Math.hypot(x,y)*strokeWidth/2:0;
    bounds[i]=low-padding;
    bounds[i+2]=high+padding;
  }
  return bounds;
}
