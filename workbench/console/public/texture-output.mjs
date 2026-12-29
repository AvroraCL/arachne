import {bandRows,pbrStride,readMaterialBands} from './material-frame.mjs';
import {reduceMaterial} from './uv-selection-geometry.mjs';
import {textureLayout,readTile,tileMap,tileSize} from './texture-layout.mjs';
import {channelSpecs,textureInk} from './paint-channels.mjs';
import {rgbBitmap} from './texture-scalar-bitmap.mjs';

function toPng(canvas){
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('无法写入 PNG')),'image/png'));
}

// Consume the verified native frame in row bands. No full 4K PBR copy in the browser.
async function stackImage(doc,name,ctx,size,channel,signal,resolution=size<=512?512:4096){
  const response=await fetch('/api/projects/'+doc.id+'/paint/live',{signal,method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,
      textureSet:name===doc.source.material?undefined:name,tileBase:true,resolution,format:'pbr8'})});
  if(response.status===204)throw Error('工程已更新，请重新导出');
  if(!response.ok)throw Error((await response.json()).error||'材质合成失败');
  const image=ctx.createImageData(size,bandRows*size/resolution);
  const {offset,type}=channelSpecs[channel],rgb=type==='color';
  const alpha=channelSpecs.alpha.offset;
  await readMaterialBands(response.body,resolution,pbrStride,(band,top)=>{
    const pixels=reduceMaterial(band,resolution,size,bandRows);
    for(let at=0,k=0;k<pixels.length;k+=pbrStride){
      const p=k+offset;
      image.data[at++]=pixels[p];
      image.data[at++]=pixels[rgb?p+1:p];
      image.data[at++]=pixels[rgb?p+2:p];
      image.data[at++]=channel==='color'?pixels[k+alpha]:255;
    }
    ctx.putImageData(image,0,top*size/resolution);
  });
}

// The Rust template encoder accepts straight RGBA. Keep even fully
// transparent RGB samples instead of premultiplying them in Canvas.
export function encodeTexture(doc,set,side,lanes,overrides,mode,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/texture-recipe-worker.mjs',{type:'module'});
    const stop=()=>{worker.terminate();signal.removeEventListener('abort',abort);};
    const abort=()=>{stop();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    worker.onerror=e=>{stop();reject(Error(e.message||'导出编码器未启动'));};
    worker.onmessage=({data})=>{stop();if(data.error)reject(Error(data.error));else resolve(data.file);};
    worker.postMessage({id:doc.id,revision:doc.revision,textureSet:set===doc.source.material?undefined:set,side,lanes,overrides,mode});
  });
}

export function downloadTexture(blob,file){
  const a=document.createElement('a');
  a.download=file;a.href=URL.createObjectURL(blob);a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

// Exported scalar maps already contain opaque R samples. A linear PNG
// gamma tag must not convert those samples to display RGB on re-edit.
export function bitmapForTile(blob,channel,{crop=[],...options}={}){
  if(channel==='mask'||channelSpecs[channel]?.type==='scalar')options.colorSpaceConversion='none';
  return createImageBitmap(blob,...crop,options);
}

// The material's RGB page is independent of opacity. Only the background
// and clone donors use this path. Strokes and masks still use their alpha.
export function bitmapForBase(blob,channel,options){
  return channelSpecs[channel].type==='color'?rgbBitmap(blob,options):bitmapForTile(blob,channel,options);
}

export async function tilePng(doc,name,number,channel,signal,strokeBase){
  const layout=textureLayout(doc,name),{tiles}=layout,size=tileSize(layout,number);
  const tile=tiles.find(t=>t.number===number);
  const map=strokeBase?{asset:tile.layers.find(l=>l.channel===channel).source}:tileMap(tile,channel);
  const asset=map?.asset&&doc.paint.assets[map.asset];
  if(asset&&channelSpecs[channel].type!=='scalar'&&asset.width===size&&asset.height===size)
    return readTile(doc.id,map.asset,signal);
  if(map?.asset||!map&&size===8192){
    const r=await fetch('/api/projects/'+doc.id+'/paint/texture-export',{method:'POST',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,
        textureSet:name===doc.source.material?undefined:name,channel,tile:map?.asset?number:undefined,strokeBase})});
    if(!r.ok)throw Error((await r.json()).error||'贴图导出失败');
    return r.blob();
  }
  if(!map&&channel==='color'){
    const {offset}=channelSpecs.color;
    const lanes=offset|((offset+1)<<8)|((offset+2)<<16)|(channelSpecs.alpha.offset<<24);
    return encodeTexture(doc,name,size,lanes,[],1,signal);
  }
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
  const ctx=canvas.getContext('2d');
  try{
    if(map?.color){
      ctx.fillStyle=textureInk(channel,map.color);ctx.fillRect(0,0,size,size);
    }else await stackImage(doc,name,ctx,size,channel,signal);
    return await toPng(canvas);
  }finally{canvas.width=canvas.height=1;}
}

export async function exportTiles(doc,name,channel,signal,progress,target){
  const {size,tiles}=textureLayout(doc,name);
  const list=tiles.some(t=>t.number===1001)?tiles:[{number:1001},...tiles];
  const base=name.replace(/[^\p{L}\p{N}_-]/gu,'_')+'_'+channel;
  if(target&&!tiles.length){
    const [width,height]=target,side=Math.max(512,width,height);
    const resolution=side===1024?2048:side;
    progress('正在导出 '+width+' × '+height);
    const canvas=document.createElement('canvas'),output=document.createElement('canvas');
    canvas.width=canvas.height=side;
    try{
      await stackImage(doc,name,canvas.getContext('2d'),side,channel,signal,resolution);
      const resize=width!==side||height!==side;
      if(resize){
        output.width=width;output.height=height;
        const ctx=output.getContext('2d');
        ctx.imageSmoothingQuality='high';
        ctx.drawImage(canvas,0,0,width,height);
      }
      const png=await toPng(resize?output:canvas);
      signal.throwIfAborted();
      downloadTexture(png,base+'.1001.png');
      return;
    }finally{canvas.width=canvas.height=output.width=output.height=1;}
  }
  const parts=[];
  let archive,Entry,total=0,failure,shared;
  if(list.length>1){
    const {Zip,ZipPassThrough}=await import('three/addons/libs/fflate.module.js');
    Entry=ZipPassThrough;
    archive=new Zip((error,data)=>{if(error)failure=error;else{parts.push(data);total+=data.length;}});
  }
  for(const tile of list){
    signal.throwIfAborted();
    progress('正在导出 '+tile.number+' · '+(tile.size??size)+' px');
    const get=()=>tilePng(doc,name,tile.number,channel,signal);
    const png=await (tileMap(tile,channel)||tile.size?get():(shared??=get()));
    const file=base+'.'+tile.number+'.png';
    signal.throwIfAborted();
    if(!archive){downloadTexture(png,file);return;}
    if(total+png.size>512*1024**2)throw Error('瓦片压缩包超过 512 MiB');
    const entry=new Entry(file);archive.add(entry);entry.push(new Uint8Array(await png.arrayBuffer()),true);
    if(failure)throw failure;
  }
  archive.end();if(failure)throw failure;
  signal.throwIfAborted();downloadTexture(new Blob(parts,{type:'application/zip'}),base+'.zip');
}
