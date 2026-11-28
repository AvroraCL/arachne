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

const blendMode={normal:0,multiply:1,screen:2,overlay:3};
const noUnderlay=0xffffffff;

export function bindMoveKernel({memory,__heap_base,blend_overlay_band,blend_move_stack,pack_live_textures}){
  const linear=__heap_base.value,encoded=linear+256*4,spriteAt=encoded+65536;
  let previousTransfer;
  function scratch(end){
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    return new Uint8Array(memory.buffer);
  }
  function buffer(end,transfer){
    const bytes=scratch(end);
    if(previousTransfer!==transfer){
      new Float32Array(memory.buffer,linear,256).set(transfer.linear);
      bytes.set(transfer.byte,encoded);
      previousTransfer=transfer;
    }
    return bytes;
  }
  function band(sprite,patch,x,y,left,top,plane,transfer){
    const {width,height,data}=patch;
    if(!width||!height)return;
    const [bandX,bandY,bandStride,bandRows=bandStride]=plane.window;
    const bandLeft=Math.max(left,bandX);
    const bandWidth=Math.max(0,Math.min(left+width,bandX+bandStride)-bandLeft);
    // Scratch holds only a short strip, including the portion of the overlay
    // that intersects it. The persistent bitmaps stay in their JS buffers.
    const stripRows=Math.min(64,height),capacity=width*stripRows*4;
    const patchAt=spriteAt+capacity,bandAt=patchAt+capacity,underlayAt=bandAt+bandWidth*stripRows*4;
    const end=underlayAt+bandWidth*stripRows*4;
    const bytes=buffer(end,transfer);
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row),first=row*width*4,length=rows*width*4;
      const bandTop=Math.max(top+row,bandY);
      const bandHeight=Math.max(0,Math.min(top+row+rows,bandY+bandRows)-bandTop);
      copyPixels(bytes,spriteAt,sprite.data,sprite.width,left-x,top+row-y,width,rows);
      bytes.set(data.subarray(first,first+length),patchAt);
      if(bandWidth&&bandHeight){
        copyPixels(bytes,bandAt,plane.ink,bandStride,bandLeft-bandX,bandTop-bandY,bandWidth,bandHeight);
        copyPixels(bytes,underlayAt,plane.underlay,bandStride,bandLeft-bandX,bandTop-bandY,bandWidth,bandHeight);
      }
      blend_overlay_band(spriteAt,patchAt,bandAt,underlayAt,width,rows,
        bandLeft-left,bandTop-top-row,bandWidth,bandHeight,linear,encoded);
      data.set(bytes.subarray(patchAt,patchAt+length),first);
    }
  }
  function stack(sprite,patch,x,y,left,top,front,layers,transfer){
    const {width,height,data}=patch;
    if(!width||!height)return;
    const planes=new Map();
    function plan(bytes,bounds,stride,mode,underlay){
      if(planes.has(bytes))return planes.get(bytes);
      const [x,y,right,bottom]=bounds;
      const start=Math.max(left,x),span=Math.max(0,Math.min(left+width,right)-start);
      const plane={bytes,underlay,x,y,bottom,stride,mode:blendMode[mode],start,span};
      planes.set(bytes,plane);
      return plane;
    }
    const foreground=front.map(({ink,window:[x,y,width,height=width],blend,underlay})=>
      plan(ink,[x,y,x+width,y+height],width,blend,underlay));
    const ordered=layers?.map(({bytes,bounds,stride,blend})=>plan(bytes,bounds,stride,blend))??[];
    const records=[...foreground,...ordered];
    const stripRows=Math.min(64,height),capacity=width*stripRows*4;
    const patchAt=spriteAt+capacity,planesAt=patchAt+capacity,arenaAt=planesAt+records.length*28;
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row),line=top+row,first=row*width*4,length=rows*width*4;
      let end=arenaAt;
      for(const plane of planes.values()){
        plane.top=Math.max(line,plane.y);
        plane.rows=Math.max(0,Math.min(line+rows,plane.bottom)-plane.top);
        plane.at=end;
        end+=plane.span*plane.rows*4;
        if(plane.underlay)end+=plane.span*plane.rows*4;
      }
      const bytes=buffer(end,transfer);
      copyPixels(bytes,spriteAt,sprite.data,sprite.width,left-x,line-y,width,rows);
      bytes.set(data.subarray(first,first+length),patchAt);
      for(const plane of planes.values()){
        if(!plane.span||!plane.rows)continue;
        const {at,stride,start,top:sourceTop,span,rows}=plane;
        copyPixels(bytes,at,plane.bytes,stride,start-plane.x,sourceTop-plane.y,span,rows);
        if(plane.underlay)
          copyPixels(bytes,at+span*rows*4,plane.underlay,stride,start-plane.x,sourceTop-plane.y,span,rows);
      }
      const descriptors=new Uint32Array(memory.buffer,planesAt,records.length*7);
      for(const [i,plane] of records.entries()){
        const offset=(plane.at-arenaAt)/4;
        descriptors.set([offset,plane.underlay?offset+plane.span*plane.rows:noUnderlay,
          plane.start-left,plane.top-line,plane.span,plane.rows,plane.mode],i*7);
      }
      blend_move_stack(spriteAt,patchAt,width,rows,planesAt,foreground.length,ordered.length,
        arenaAt,(end-arenaAt)/4,linear,encoded);
      data.set(bytes.subarray(patchAt,patchAt+length),first);
    }
  }
  function liveTextures(pixels,stride,color,scalar,detail,normal,emission,solo){
    if(!pack_live_textures||![6,15].includes(stride))return false;
    const count=pixels.length/stride,capacity=Math.min(count,65536),mapBytes=capacity*4;
    let end=spriteAt+capacity*stride;
    const outputs=[color,scalar,detail,normal,emission];
    const locations=outputs.map(map=>{
      if(!map)return 0;
      const offset=end;end+=mapBytes;return offset;
    });
    const soloAt=solo?end:0;
    const bytes=scratch(end+(solo?mapBytes:0));
    for(let first=0;first<count;first+=capacity){
      const length=Math.min(capacity,count-first),input=first*stride,output=first*4,limit=output+length*4;
      bytes.set(pixels.subarray(input,input+length*stride),spriteAt);
      if(detail)bytes.set(detail.subarray(output,limit),locations[2]);
      if(solo)bytes.set(solo.subarray(output,limit),soloAt);
      pack_live_textures(spriteAt,length,stride,...locations,soloAt);
      for(const [index,map] of outputs.entries()){
        const offset=locations[index];
        if(map)map.set(bytes.subarray(offset,offset+length*4),output);
      }
    }
    return true;
  }
  return {band,stack,liveTextures};
}

let loading,composite;
export function prepareMoveKernel(){
  return loading??=(async()=>{
    const {instance}=await WebAssembly.instantiateStreaming(fetch(new URL('./image-move-kernel.wasm',import.meta.url)));
    composite=bindMoveKernel(instance.exports);
  })().catch(error=>console.warn('无法加载移动预览内核',error));
}

export function blendOverlayBand(...inputs){
  composite.band(...inputs);
}

export function blendMoveStack(...inputs){composite.stack(...inputs);}
export function moveKernelReady(){return Boolean(composite);}
export function packLiveTextures(...inputs){return composite?.liveTextures(...inputs)??false;}
