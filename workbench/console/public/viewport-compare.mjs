import {Vector4} from 'three';

// Keep the full projection on both sides, including camera frames and ortho.
// Never send the renderer to the adapter. This call runs only on the live canvas.
export function drawComparedPreview(renderer,fraction,material,preview,fullReference=false){
  if(!Number.isFinite(fraction))return preview();
  // A progressive tracer accumulates across the full render target. Scissoring
  // it would leave a stale band whenever the user moved the divider.
  if(fullReference)material();
  if(fraction<=0)return preview();
  if(fraction>=1){if(!fullReference)material();return true;}
  const {width,height}=renderer.domElement;
  const pixel=1/renderer.getPixelRatio(),split=Math.round(width*fraction);
  const saved=renderer.getScissor(new Vector4()),enabled=renderer.getScissorTest();
  try{
    renderer.setScissorTest(true);
    // Three rounds the direct scissor but floors it after render-target changes.
    // A quarter-pixel bias keeps both in the same integer column at fractional DPI.
    if(!fullReference){
      renderer.setScissor(0,0,(split+.25)*pixel,(height+.25)*pixel);
      material();
    }
    renderer.setScissor((split+.25)*pixel,0,(width-split+.25)*pixel,(height+.25)*pixel);
    return preview();
  }finally{
    renderer.setScissor(saved);
    renderer.setScissorTest(enabled);
  }
}
