import {rasterLiveChannel} from './image-move-kernel.mjs';
import {channelPixel,channelSpecs,liveStride} from './paint-channels.mjs';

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
  const count=Math.max(0,Math.min(size*size-start,target.length/4));
  if(!count)return target;
  const fallback=[...channelPixel(pixels,0,channel,0),255];
  if(count>=1024&&(stride===6||stride===15)&&rasterLiveChannel(target,pixels,stride,start,count,offset,components,
    packed(fallback),ink?size:0,ink?packed(ink):0,palette))return target;

  if(!components)target.fill(0,0,count*4);
  for(let n=0;n<count;n++){
    const position=start+n,source=position*stride,at=n*4;
    if(ink&&(pixels[source+5]&4)){
      const column=position%size;
      if(!column||column===size-1||position<size||position>=size*(size-1)||
         !(pixels[source+5-stride]&4)||!(pixels[source+5+stride]&4)||
         !(pixels[source+5-size*stride]&4)||!(pixels[source+5+size*stride]&4)){
        target.set(ink,at);
        continue;
      }
    }
    if(!components)continue;
    if(components===4){
      const color=(pixels[source+5]&3)*4;
      target[at]=palette[color];target[at+1]=palette[color+1];target[at+2]=palette[color+2];target[at+3]=255;
    }else if(offset>=stride)target.set(fallback,at);
    else{
      const value=pixels[source+offset],rgb=components===3;
      target[at]=value;target[at+1]=rgb?pixels[source+offset+1]:value;
      target[at+2]=rgb?pixels[source+offset+2]:value;target[at+3]=255;
    }
  }
  return target;
}
