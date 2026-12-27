import {readTile,tileMap,tileSize,textureLayout} from './texture-layout.mjs';
import {bitmapForTile,tilePng} from './texture-output.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {scalarBitmap} from './texture-scalar-bitmap.mjs';

export function pageCanvas(side){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=side;
  return canvas;
}
async function draw(ctx,blob,channel,source){
  // The immutable original may be colored RGBA while brush overlays
  // deliberately retain alpha for blending.
  const image=source&&channelSpecs[channel].type==='scalar'
    ?await scalarBitmap(blob,{resizeWidth:ctx.canvas.width,resizeHeight:ctx.canvas.height,signal:source.signal})
    :await bitmapForTile(blob,channel);
  try{ctx.drawImage(image,0,0,ctx.canvas.width,ctx.canvas.height);}
  finally{image.close();}
}
function add(files,blob,name){
  if(!blob)throw Error('无法编码瓦片');
  return files.push(new File([blob],name+'.png',{type:'image/png'}))-1;
}
async function save(files,canvas,name){
  return add(files,await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),name);
}

// Each channel keeps its immutable background once. The flattened PNG lets
// the viewport, path tracer and existing GLB exporter share the same result.
export async function appendStroke(doc,slot,channel,number,overlay,mode,files,signal){
  const layout=textureLayout(doc,slot),side=tileSize(layout,number);
  const tile=layout.tiles.find(t=>t.number===number),name=channel+'.'+number;
  const canvas=pageCanvas(side),ctx=canvas.getContext('2d');
  try{
    const base=await tilePng(doc,slot,number,channel,signal);
    const edit={number,channel,mode};
    if(!tileMap(tile,channel)?.asset)edit.source=add(files,base,'base.'+name);
    await draw(ctx,base,channel);
    edit.overlay=await save(files,overlay,'stroke.'+name);
    ctx.drawImage(overlay,0,0);
    edit.output=await save(files,canvas,name);
    return edit;
  }finally{canvas.width=overlay.width=1;}
}

// Grayscale masks multiply the stroke alpha. Convert in short bands.
async function maskPage(canvas,blob){
  const ctx=canvas.getContext('2d',{willReadFrequently:true}),size=canvas.width;
  await draw(ctx,blob);
  for(let y=0;y<size;y+=64){
    const row=ctx.getImageData(0,y,size,64),a=row.data;
    for(let i=0;i<a.length;i+=4)a[i+3]=a[i]*a[i+3]/255;
    ctx.putImageData(row,0,y);
  }
}
export async function updateStroke(doc,slot,channel,number,index,change,bridge,signal){
  const layout=textureLayout(doc,slot),side=tileSize(layout,number);
  const layers=layout.tiles.find(t=>t.number===number).layers.filter(l=>l.channel===channel);
  const files=[],edit={number,channel,index,...change};
  const canvas=pageCanvas(side),ctx=canvas.getContext('2d'),overlay=pageCanvas(side);
  const read=id=>readTile(doc.id,id,signal);
  try{
    await draw(ctx,await read(layers[0].source),channel,{signal});
    if(change.remove)layers.splice(index,1);
    else layers[index]={...layers[index],...change};
    if(change.mask){
      await draw(overlay.getContext('2d'),change.mask);
      edit.mask=await save(files,overlay,'mask.'+number);
      layers[index].mask=files[edit.mask];
    }
    for(const layer of layers){
      if(!layer.visible||!layer.opacity)continue;
      overlay.width=side;
      const ink=overlay.getContext('2d');
      await draw(ink,await read(layer.asset),channel);
      if(layer.mask){
        const mask=pageCanvas(side);
        try{
          await maskPage(mask,layer.mask instanceof Blob?layer.mask:await read(layer.mask));
          ink.globalCompositeOperation='destination-in';ink.drawImage(mask,0,0);
        }finally{mask.width=1;}
      }
      ctx.globalAlpha=layer.opacity/100;ctx.drawImage(overlay,0,0);
    }
    edit.output=await save(files,canvas,channel+'.'+number);
    signal.throwIfAborted();
    await bridge.importProjectMaps(files,{id:doc.id,revision:doc.revision},{slot,channel,edits:[edit]});
  }finally{canvas.width=overlay.width=1;}
}
