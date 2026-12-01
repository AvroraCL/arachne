import {liveChannelFormat,rasterLiveChannel} from './uv-selection-geometry.mjs';
import {liveStride} from './paint-channels.mjs';

export function renderChannel(pixels,size,channel,target=new Uint8ClampedArray(size*size*4),startPixel=0,outline=false){
  const format=liveChannelFormat(channel||'color',outline);
  if(channel===null)format[1]=0;
  return raster(pixels,size,target,startPixel,format);
}

export function renderUVGuide(pixels,size,target){
  return raster(pixels,size,target,0,liveChannelFormat(null));
}

function raster(pixels,size,target,start,[offset,components,fill,ink]){
  const stride=liveStride(pixels,size);
  const count=Math.max(0,Math.min(size*size-start,Math.floor(target.length/4)));
  if(!count)return target;
  if(stride!==6&&stride!==15)throw Error('实时贴图尺寸无效');
  rasterLiveChannel(target,pixels,stride,start,count,offset,components,fill,ink?size:0,ink);
  return target;
}
