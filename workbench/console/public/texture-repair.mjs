import {tileSize,textureLayout} from './texture-layout.mjs';
import {bitmapForBase} from './texture-output.mjs';
import {fullStrokeSurface,pageCanvas} from './texture-layers.mjs';

// Defer reading donors until appendStroke knows the precision of the base.
// A same-tile clone must use the immutable pixels from before this stroke.
export function repairOverlay(doc,slot,channel,tile,mode,signal,sources,allocate=fullStrokeSurface){
  const layout=textureLayout(doc,slot);
  return (brush,base)=>{
    const read=id=>id===tile.number?base:sources.read(id);
    if(brush?.repair)return brush.repair(tile.runs,mode,async id=>({blob:await read(id),donorSide:tileSize(layout,id)}));
    return repairCanvas(layout,channel,tile,mode,signal,read,allocate);
  };
}

// The Rust projector returns 11 bytes per visible texel. Read only the
// bounding region on each source page and release it before opening the next.
async function repairCanvas(layout,channel,{number,runs},mode,signal,read,allocate){
  const side=tileSize(layout,number);
  const pages=new Map();
  let left=side,top=side,right=0,bottom=0;
  const word=i=>runs.getUint16(i,true);
  for(let i=0;i<runs.byteLength;i+=11){
    const y=word(i),x=word(i+2),id=word(i+4);
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    if(!pages.has(id)){
      const n=tileSize(layout,id);
      pages.set(id,{n,x0:n,y0:n,x1:0,y1:0});
    }
    const page=pages.get(id),u=word(i+6)*page.n>>>16,v=word(i+8)*page.n>>>16;
    page.x0=Math.min(page.x0,u);page.x1=Math.max(page.x1,u);
    page.y0=Math.min(page.y0,v);page.y1=Math.max(page.y1,v);
  }
  const layer=allocate(side,left,top,right-left+1,bottom-top+1);
  const ctx=layer.surface.getContext('2d',{willReadFrequently:side>=2048});
  const image=ctx.createImageData(right-left+1,bottom-top+1),out=image.data;
  for(const [id,{x0,y0,x1,y1,n}] of pages){
    signal.throwIfAborted();
    const src=await bitmapForBase(await read(id),channel,{crop:[x0,y0,x1-x0+1,y1-y0+1],signal});
    const crop=pageCanvas(src.width,src.height);
    try{
      const c=crop.getContext('2d',{willReadFrequently:true});
      c.drawImage(src,0,0);
      const pixels=c.getImageData(0,0,crop.width,crop.height).data;
      for(let i=0;i<runs.byteLength;i+=11){
        if(word(i+4)!==id)continue;
        const u=(word(i+6)*n>>>16)-x0,v=(word(i+8)*n>>>16)-y0;
        const a=(v*crop.width+u)*4,b=((word(i)-top)*image.width+word(i+2)-left)*4;
        out[b]=pixels[a];out[b+1]=pixels[a+1];out[b+2]=pixels[a+2];
        out[b+3]=runs.getUint8(i+10)*pixels[a+3]/255*(mode==='smear' ? .58 : 1);
      }
    }finally{src.close();crop.width=1;}
  }
  ctx.putImageData(image,left-layer.left,top-layer.top);
  return layer;
}
