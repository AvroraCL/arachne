import {processRenderOutput} from './uv-selection-geometry.mjs';

// The renderer and the native denoiser must agree on the exact padded
// allocation. Place the final band using the same buffer as the first.
export function renderBands({width,height,oidn},region){
  const {left,span,y,rows,step,pad,size}=processRenderOutput({
    action:'traceWindow',frame:[width,height],region,oidn:!!oidn
  });
  const state={};
  return Array.from({length:Math.ceil(rows/step)},(_,i)=>{
    const start=y+i*step,end=Math.min(y+rows,start+step);
    const offset=Math.max(0,Math.min(height-size,start-pad));
    return {start,end,offset,size,height,y,width,left,span,state,last:end===y+rows};
  });
}

export function bandStrips(strips,band){
  if(!band||band.size===band.height&&band.span===band.width&&band.start===band.y&&band.last)return strips;
  const {height,size,start,end,offset,y,left,span}=band;
  const result=[];
  for(const strip of strips){
    const r=strip.read;
    if(!r){
      // For an uncropped file, stream the untouched margins once.
      if(strip.first<y?start===y:band.last)result.push(strip);
      continue;
    }
    const row=height-r[1]-r[3];
    if(row<start||row>=end)continue;
    const bottom=r[1]+offset+size-height,x=r[0]-left;
    if(x<0||x+r[2]>span||bottom<0||bottom+r[3]>size)throw Error('渲染分块超出范围');
    result.push({...strip,read:[x,bottom,r[2],r[3]]});
  }
  return result;
}
