import {readTile,tileMap,textureLayout} from './texture-layout.mjs';
import {scalarBitmap} from './texture-scalar-bitmap.mjs';
import {channelSpecs,textureInk} from './paint-channels.mjs';
import {updateTextureUsage} from './texture-resources.mjs';

// UV pages are disk-backed by the project's source PNGs. Keep only visible
// intersections and quantize requests to avoid re-decoding while panning.
export function uvTexturePages(signal,refresh){
  const images=new Map();
  let timer;
  const release=entry=>{entry.controller.abort();entry.bitmap?.close();};
  function report(){
    updateTextureUsage(images,images.size?{sources:[],textures:[],images:[...images.values()].reduce((n,e)=>n+(e.bitmap?e.bitmap.width*e.bitmap.height*4:0),0)}:null);
  }
  signal.addEventListener('abort',()=>{
    clearTimeout(timer);for(const entry of images.values())release(entry);
    images.clear();report();
  },{once:true});
  async function load(){
    timer=null;
    for(const [key,entry] of images){
      if(entry.bitmap||entry.loading||signal.aborted)continue;
      entry.loading=true;
      const {id,asset,x,y,w,h,side,controller}=entry;
      try{
        const blob=await readTile(id,asset,controller.signal);
        controller.signal.throwIfAborted();
        const resize={resizeWidth:Math.min(w,side),resizeHeight:Math.min(h,side),resizeQuality:'high'};
        const bitmap=entry.scalar?await scalarBitmap(blob,{...resize,crop:[x,y,w,h],signal:controller.signal}):
          await createImageBitmap(blob,x,y,w,h,resize);
        if(images.get(key)!==entry)bitmap.close();
        else{entry.bitmap=bitmap;report();refresh();}
      }catch(e){if(!controller.signal.aborted)console.warn(e.message);}
    }
  }
  return (g,doc,name,view,opacity,channel,shared)=>{
    const layout=textureLayout(doc,name);
    const {left,top,width,height,size,sizeY=size}=view;
    const keep=new Set(),visible=[];
    // The overlay's backing buffer can be denser than its CSS pixels.
    const ratio=layout.tiles.length?g.getTransform().a:1;
    const projected=2**Math.ceil(Math.log2(Math.max(64,size*ratio,sizeY*ratio)));
    let pending=false;
    g.save();g.globalAlpha=opacity;
    if(size>0&&sizeY>0)for(const tile of layout.tiles){
      const n=tile.number-1001,l=left+(n%10)*size,b=top-Math.floor(n/10)*sizeY;
      if(l>=width||b>=height||l+size<=0||b+sizeY<=0)continue;
      // Grid and page labels are independent of texture visibility or
      // channel availability. Never request an image just for a guide.
      visible.push({number:tile.number,x:l,y:b});
      if(!channel||opacity<=0)continue;
      const t=tileMap(tile,channel);
      if(!t){
        // A page can override roughness but still inherit color. Sample
        // the live shared stack, never another page's local replacement.
        if(n&&shared?.width>1&&shared.height>1)g.drawImage(shared,l,b,size,sizeY);
        continue;
      }
      if(t.color){g.fillStyle=textureInk(channel,t.color);g.fillRect(l,b,size,sizeY);}
      else{
        const source=doc.paint.assets[t.asset];if(!source)continue;
        const region=(pos,extent,pixels,span)=>{
          const start=Math.max(0,Math.floor(-pos/span*pixels/256)*256);
          const end=Math.min(pixels,Math.ceil((extent-pos)/span*pixels/256)*256);
          return [start,end-start];
        };
        const [x,w]=region(l,width,source.width,size),[y,h]=region(b,height,source.height,sizeY);
        // Respect the independent page resolution. Retain the decoder's
        // existing per-crop memory cap, even on a large or 2x display.
        const side=Math.min(2048,tile.size??layout.size,projected);
        const scalar=channelSpecs[channel].type==='scalar';
        const key=[doc.id,t.asset,x,y,w,h,side,scalar].join('/');
        keep.add(key);
        if(!images.has(key)){
          images.set(key,{id:doc.id,asset:t.asset,x,y,w,h,side,scalar,controller:new AbortController()});pending=true;
        }
        const bmp=images.get(key).bitmap;
        if(bmp)g.drawImage(bmp,l+x*size/source.width,b+y*sizeY/source.height,w*size/source.width,h*sizeY/source.height);
      }
    }
    g.restore();
    for(const [key,entry] of images)if(!keep.has(key)){release(entry);images.delete(key);report();}
    if(pending){clearTimeout(timer);timer=setTimeout(load,110);}
    return visible;
  };
}
