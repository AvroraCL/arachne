import {rasterLiveChannel} from './uv-selection-geometry.mjs';

// Material maps store R or RGB even under fully transparent PNG texels.
// Canvas draws premultiplied RGB, as does copyTo({format:'RGBA'}) on some
// browsers. Keep the decoder's native byte order until the Rust conversion.
function frameReader(source){
  if(typeof VideoFrame!=='function')return;
  const frame=new VideoFrame(source,{timestamp:0});
  if(!frame.copyTo||!['RGBA','RGBX','BGRA','BGRX'].includes(frame.format)){frame.close();return;}
  return {
    opaque:frame.format.endsWith('X'),
    offset:frame.format.startsWith('B')?2:0,
    read:(data,rect)=>frame.copyTo(data,{rect}),
    close:()=>frame.close()
  };
}

// Older webviews may not expose WebCodecs. Reuse a single small context
// only on this fallback path, releasing the upload after each conversion.
let fallback;
function glReader(source){
  if(!fallback||fallback.isContextLost()){
    const c=document.createElement('canvas');c.width=c.height=1;
    fallback=c.getContext('webgl2',{depth:false,antialias:false});
  }
  const gl=fallback;
  if(!gl)throw Error('当前环境不支持无损读取材质贴图');
  const texture=gl.createTexture(),frame=gl.createFramebuffer();
  const close=()=>{gl.deleteFramebuffer(frame);gl.deleteTexture(texture);};
  try{
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
    gl.bindFramebuffer(gl.FRAMEBUFFER,frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
    if(!texture||!frame||gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
      throw Error('无法读取材质贴图，请降低预览分辨率');
    return {offset:0,close,read(data,{y,width,height}){
      gl.bindFramebuffer(gl.FRAMEBUFFER,frame);
      gl.readPixels(0,y,width,height,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
      if(gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw Error('读取材质贴图失败');
    }};
  }catch(error){close();throw error;}
}

export const scalarBitmap=(blob,options)=>dataBitmap(blob,1,options);
export const rgbBitmap=(blob,options)=>dataBitmap(blob,3,options);

// Caller owns the returned opaque ImageBitmap. Crop and resize
// before readback; never duplicate a whole image in JS for a small preview.
async function dataBitmap(blob,components,{crop=[],resizeWidth,resizeHeight,resizeQuality='high',signal}={}){
  signal?.throwIfAborted();
  const source=await createImageBitmap(blob,...crop,{resizeWidth,resizeHeight,resizeQuality,
    premultiplyAlpha:'none',colorSpaceConversion:'none'});
  const {width,height}=source,canvas=document.createElement('canvas');
  let reader,transfer=false;
  try{
    signal?.throwIfAborted();
    try{reader=frameReader(source);}catch{}
    if(components===3&&reader?.opaque){transfer=true;return source;}
    canvas.width=width;canvas.height=height;
    const g=canvas.getContext('2d');
    if(!g)throw Error('无法分配材质贴图预览');
    const band=g.createImageData(width,Math.min(64,height));
    const webCodecs=!!reader;
    reader??=glReader(source);
    for(let y=0;y<height;y+=band.height){
      const rows=Math.min(band.height,height-y);
      const rect={x:0,y,width,height:rows};
      try{await reader.read(band.data,rect);}
      catch(error){
        // Some webviews expose VideoFrame but cannot read GPU-backed frames.
        if(!webCodecs||y!==0||signal?.aborted)throw error;
        reader.close();
        reader=glReader(source);
        await reader.read(band.data,rect);
      }
      signal?.throwIfAborted();
      rasterLiveChannel(band.data,band.data,4,0,width*rows,reader.offset,components,0,0,0);
      g.putImageData(band,0,y,0,0,width,rows);
    }
    const result=await createImageBitmap(canvas);
    if(signal?.aborted){result.close();signal.throwIfAborted();}
    return result;
  }finally{reader?.close();if(!transfer)source.close();canvas.width=canvas.height=1;}
}
