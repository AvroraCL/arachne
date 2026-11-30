import {rasterLiveChannel} from './uv-selection-geometry.mjs';
import {channelDefaultPixel,channelSpecs,liveStride} from './paint-channels.mjs';

const palette=Uint8Array.of(0,0,0,255,232,92,72,255,235,169,60,255,63,215,182,255);
const edgeInk=[215,215,215,255],guideInk=[240,240,240,125];
const packed=([r,g,b,a])=>r|g<<8|b<<16|a<<24;

export function renderChannel(pixels,size,channel,target=new Uint8ClampedArray(size*size*4),startPixel=0,outline=false){
  return raster(pixels,size,channel,target,startPixel,outline?edgeInk:null);
}

export function renderUVGuide(pixels,size,target){
  return raster(pixels,size,null,target,0,guideInk);
}

function raster(pixels,size,channel,target,start,ink){
  const stride=liveStride(pixels,size),spec=channelSpecs[channel]??channelSpecs.color;
  const offset=spec.offset,components=channel===null?0:channel==='coverage'?4:spec.type==='color'?3:1;
  const count=Math.max(0,Math.min(size*size-start,Math.floor(target.length/4)));
  if(!count)return target;
  if(stride!==6&&stride!==15)throw Error('实时贴图尺寸无效');
  rasterLiveChannel(target,pixels,stride,start,count,offset,components,packed([...channelDefaultPixel(channel),255]),
    ink?size:0,ink?packed(ink):0,palette);
  return target;
}
