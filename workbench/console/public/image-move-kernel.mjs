function copyPixels(target, offset, source, stride, x, y, width, height){
  const start=(y*stride+x)*4,length=width*4;
  if(width===stride){
    target.set(source.subarray(start,start+length*height),offset);
    return;
  }
  for(let row=0;row<height;row++){
    const first=start+row*stride*4;
    target.set(source.subarray(first,first+length),offset+row*length);
  }
}

export function bindMoveKernel({memory,__heap_base,blend_overlay_band}){
  const linear=__heap_base.value,encoded=linear+256*4,spriteAt=encoded+65536;
  let previousTransfer;
  return function composite(sprite,patch,x,y,left,top,band,transfer){
    const {width,height,data}=patch;
    if(!width||!height)return;
    const [bandX,bandY,bandStride,bandRows=bandStride]=band.window;
    const bandLeft=Math.max(left,bandX);
    const bandWidth=Math.max(0,Math.min(left+width,bandX+bandStride)-bandLeft);
    // Scratch holds only a short strip, including the portion of the overlay
    // that intersects it. The persistent bitmaps stay in their JS buffers.
    const stripRows=Math.min(64,height),capacity=width*stripRows*4;
    const patchAt=spriteAt+capacity,bandAt=patchAt+capacity,underlayAt=bandAt+bandWidth*stripRows*4;
    const end=underlayAt+bandWidth*stripRows*4;
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    const bytes=new Uint8Array(memory.buffer);
    if(previousTransfer!==transfer){
      new Float32Array(memory.buffer,linear,256).set(transfer.linear);
      bytes.set(transfer.byte,encoded);
      previousTransfer=transfer;
    }
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row),first=row*width*4,length=rows*width*4;
      const bandTop=Math.max(top+row,bandY);
      const bandHeight=Math.max(0,Math.min(top+row+rows,bandY+bandRows)-bandTop);
      copyPixels(bytes,spriteAt,sprite.data,sprite.width,left-x,top+row-y,width,rows);
      bytes.set(data.subarray(first,first+length),patchAt);
      if(bandWidth&&bandHeight){
        copyPixels(bytes,bandAt,band.ink,bandStride,bandLeft-bandX,bandTop-bandY,bandWidth,bandHeight);
        copyPixels(bytes,underlayAt,band.underlay,bandStride,bandLeft-bandX,bandTop-bandY,bandWidth,bandHeight);
      }
      blend_overlay_band(spriteAt,patchAt,bandAt,underlayAt,width,rows,
        bandLeft-left,bandTop-top-row,bandWidth,bandHeight,linear,encoded);
      data.set(bytes.subarray(patchAt,patchAt+length),first);
    }
  };
}

let loading,composite;
export function prepareMoveKernel(){
  return loading??=(async()=>{
    const {instance}=await WebAssembly.instantiateStreaming(fetch(new URL('./image-move-kernel.wasm',import.meta.url)));
    composite=bindMoveKernel(instance.exports);
  })().catch(error=>console.warn('无法加载移动预览内核',error));
}

export function blendOverlayBand(...inputs){
  if(!composite)return false;
  composite(...inputs);
  return true;
}
