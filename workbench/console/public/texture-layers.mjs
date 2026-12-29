import {editStrokeStack,maxStrokePadding,readTile,tileMap,tileSize,textureLayout} from './texture-layout.mjs';
import {bitmapForBase,bitmapForTile,tilePng} from './texture-output.mjs';
import {paintStrokeMask,depthBrush} from './texture-scalar-brush.mjs';

export function pageCanvas(width,height=width){
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  return canvas;
}
export const fullStrokeSurface=side=>({surface:pageCanvas(side),left:0,top:0});
// Allocate once per gesture, shared by all touched channels and tiles.
// The service pads these rectangles to the full tile for durable storage.
export function strokeSurfaces(){
  let remaining=maxStrokePadding,regions=0;
  return (side,left,top,width,height)=>{
    // Keep room for ordinary edits in the same X-UDIM-Edits header.
    if(side>=1024&&remaining>=side**2&&regions<32&&width>0&&height>0&&width*height<=side**2/2){
      remaining-=side**2;
      regions++;
      return {surface:pageCanvas(width,height),left,top};
    }
    return fullStrokeSurface(side);
  };
}
async function draw(ctx,blob,channel,decode=bitmapForTile){
  const image=await decode(blob,channel);
  try{ctx.drawImage(image,0,0,ctx.canvas.width,ctx.canvas.height);}
  finally{image.close();}
}
function add(files,blob,name){
  if(!blob)throw Error('无法编码瓦片');
  return files.push(new File([blob],name+'.png',{type:'image/png'}))-1;
}
function png(canvas){
  return new Promise((resolve,reject)=>canvas.toBlob(file=>file?resolve(file):reject(Error('无法编码瓦片')),'image/png'));
}
async function save(files,canvas,name){
  return add(files,await png(canvas),name);
}

// An empty tile reads the same material stack as every other empty tile at
// this resolution. Scope the cache to ONE revision, slot, channel and stroke.
// Registered images stay tile-local (including high-depth scalar sources).
export function strokeSources(doc,slot,channel,files,signal){
  const layout=textureLayout(doc,slot),shared=new Map(),uploaded=new WeakMap();
  async function read(number){
    signal?.throwIfAborted();
    const map=tileMap(layout.tiles.find(t=>t.number===number),channel);
    if(map?.asset)return tilePng(doc,slot,number,channel,signal);
    const key=tileSize(layout,number)+'/'+(map?.color??'stack');
    if(!shared.has(key))shared.set(key,await tilePng(doc,slot,number,channel,signal));
    return shared.get(key);
  }
  function sourceIndex(blob,name){
    if(!uploaded.has(blob))uploaded.set(blob,add(files,blob,'base.'+name));
    return uploaded.get(blob);
  }
  return {read,sourceIndex};
}

// Each channel keeps its immutable background once. The flattened PNG lets
// the viewport, path tracer and existing GLB exporter share the same result.
export async function appendStroke(doc,slot,channel,number,overlay,mode,files,signal,
  sources=strokeSources(doc,slot,channel,files,signal)){
  const layout=textureLayout(doc,slot),side=tileSize(layout,number);
  const tile=layout.tiles.find(t=>t.number===number),name=channel+'.'+number;
  let canvas,brush;
  try{
    const base=await sources.read(number);
    const edit={number,channel,mode};
    if(!tileMap(tile,channel)?.asset)edit.source=sources.sourceIndex(base,name);
    brush=await depthBrush(base,channel,side,signal);
    // Sample only after the destination precision is known.
    if(typeof overlay==='function')overlay=await overlay(brush,base);
    if(overlay?.surface){
      const {surface,left,top}=overlay;
      if(surface.width!==side||surface.height!==side)edit.origin=[left,top];
      overlay=surface;
    }
    edit.overlay=overlay instanceof Blob?add(files,overlay,'stroke.'+name):await save(files,overlay,'stroke.'+name);
    if(brush){
      await brush.stroke(files[edit.overlay],100,undefined,edit.origin);
      edit.output=add(files,await brush.finish(),name);
    }else{
      canvas=pageCanvas(side);
      // This canvas is encoded once, never displayed. Avoid allocating a
      // second GPU page and reading it back just to produce the PNG.
      const ctx=canvas.getContext('2d',{willReadFrequently:side>=2048});
      await draw(ctx,base,channel,bitmapForBase);
      ctx.drawImage(overlay,...(edit.origin??[0,0]));
      edit.output=await save(files,canvas,name);
    }
    return edit;
  }finally{brush?.close();if(canvas)canvas.width=1;if(overlay?.getContext)overlay.width=1;}
}

// Grayscale masks multiply the stroke alpha. Convert in short bands.
async function maskPage(ink,blob,origin){
  const {width,height}=ink.canvas,mask=pageCanvas(width,height);
  try{
    const ctx=mask.getContext('2d',{willReadFrequently:true});
    const image=await bitmapForTile(blob,'mask',origin?{crop:[...origin,width,height]}:{});
    try{ctx.drawImage(image,0,0,width,height);}finally{image.close();}
    for(let y=0;y<height;y+=64){
      const row=ctx.getImageData(0,y,width,Math.min(64,height-y)),a=row.data;
      for(let i=0;i<a.length;i+=4)a[i+3]=a[i]*a[i+3]/255;
      ctx.putImageData(row,0,y);
    }
    ink.globalCompositeOperation='destination-in';ink.drawImage(mask,0,0);
  }finally{mask.width=1;}
}
// Use matching data layers directly. Canvas changes low bytes and premultiplies
// faint coverage. Only high-depth PNGs need the data-map resampler.
async function scalarLayer(blob,side,fit){
  const header=new DataView(await blob.slice(0,29).arrayBuffer());
  if(header.byteLength!==29||header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a||
      header.getUint32(12)!==0x49484452)return;
  if(header.getUint32(16)===side&&header.getUint32(20)===side&&header.getUint8(28)===0)return blob;
  if(header.getUint8(24)===16)return fit?.(blob);
}
export async function updateStroke(doc,slot,channel,number,index,change,bridge,signal,patches,maskStroke){
  const layout=textureLayout(doc,slot),side=tileSize(layout,number);
  const previous=layout.tiles.find(t=>t.number===number)?.layers?.filter(l=>l.channel===channel)??[];
  const read=id=>readTile(doc.id,id,signal);
  if(maskStroke){
    const target=previous[index];
    if(!target?.visible||!target.opacity||target.asset!==maskStroke.asset)throw Error('请重新选择可见笔触');
    const old=target.mask&&await read(target.mask);
    const mask=await paintStrokeMask(side,maskStroke.runs,old,maskStroke.reveal,signal);
    if(mask===false)return false;
    change={mask};
  }
  const layers=editStrokeStack(previous,index,change);
  const files=[],edit={number,channel,index,...change};
  const base=await tilePng(doc,slot,number,channel,signal,true);
  const brush=await depthBrush(base,channel,side,signal);
  // Keep the same compositing context on a cache hit and a miss. Switching
  // Canvas backends can round a partially transparent stroke differently.
  const canvas=brush?null:pageCanvas(side),ctx=canvas?.getContext('2d');
  let overlay;
  const raster=async(blob,key)=>{
    if(!overlay)overlay=pageCanvas(side);
    else overlay.width=side;
    const ink=overlay.getContext('2d');
    await draw(ink,blob,key);
    return ink;
  };
  const fittedMask=async blob=>{
    // A mask is always a data channel, even over an sRGB brush. Preserve a
    // matching PNG so a later mask edit can still use its original low bits.
    const fitted=await scalarLayer(blob,side,brush?.fitMask);
    if(fitted)return fitted;
    await raster(blob,'mask');
    return png(overlay);
  };
  try{
    const active=layers.some(layer=>layer.visible&&layer.opacity);
    if(active&&!brush)await draw(ctx,base,channel,bitmapForBase);
    if(change.mask){
      edit.mask=add(files,maskStroke?change.mask:await fittedMask(change.mask),'mask.'+number);
      layers[index].mask=files[edit.mask];
    }
    for(const layer of layers){
      if(!layer.visible||!layer.opacity)continue;
      signal?.throwIfAborted();
      // Outside the original stroke rectangle alpha is zero, even with a
      // mask. Crop only at 1:1 scale; retain the full resampler after resize.
      const patch=!brush&&patches?.find(doc.id,layer.asset,side);
      const maskFile=layer.mask&&(layer.mask instanceof Blob?layer.mask:await read(layer.mask));
      if(patch&&(!maskFile||await scalarLayer(maskFile,side))){
        const image=await bitmapForTile(patch.file,channel);
        let local;
        try{
          if(maskFile){
            local=pageCanvas(image.width,image.height);
            const ink=local.getContext('2d');
            ink.drawImage(image,0,0);
            await maskPage(ink,maskFile,patch.origin);
          }
          ctx.globalAlpha=layer.opacity/100;
          ctx.drawImage(local??image,...patch.origin);
        }finally{image.close();if(local)local.width=1;}
        continue;
      }
      const source=await read(layer.asset);
      if(brush){
        const mask=maskFile&&await fittedMask(maskFile);
        let stroke=await scalarLayer(source,side,brush.fitOverlay);
        if(!stroke){
          await raster(source,channel);
          stroke=await png(overlay);
        }
        await brush.stroke(stroke,layer.opacity,mask);
        continue;
      }
      const ink=await raster(source,channel);
      if(maskFile)await maskPage(ink,maskFile);
      ctx.globalAlpha=layer.opacity/100;
      ctx.drawImage(overlay,0,0);
    }
    edit.output=add(files,!active?base:brush?await brush.finish():await png(canvas),channel+'.'+number);
    signal.throwIfAborted();
    await bridge.importProjectMaps(files,{id:doc.id,revision:doc.revision},{slot,channel,edits:[edit]});
    return true;
  }finally{brush?.close();if(canvas)canvas.width=1;if(overlay)overlay.width=1;}
}
