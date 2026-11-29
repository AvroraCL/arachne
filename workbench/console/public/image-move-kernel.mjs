import {brushImageMaxSize} from './material-graph.mjs';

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
const marqueeMode={object:0,vertex:1,edge:2,face:3};
const noUnderlay=0xffffffff;
const pixelsPerStrip=32768;

function copyTexturePatch(target,texture,x,y,width,height){
  // Copy at most one period on each axis, starting at the patch origin.
  const left=x%texture.w,first=Math.min(width,texture.w-left);
  for(let row=0;row<height;row++){
    const source=((y+row)%texture.h)*texture.w,at=row*width;
    target.set(texture.data.subarray(source+left,source+left+first),at);
    if(first<width)target.set(texture.data.subarray(source,source+width-first),at+first);
  }
}

export function bindMoveKernel({memory,__heap_base,blend_overlay_band,blend_move_stack,pack_live_textures,
  compose_brush_tile,rasterize_brush_coverage_v3,decode_brush_pixels,decode_brush_tip_u8,selection_brush_mask,
  decode_brush_tile_rgba,convert_display_rgba,raster_live_channel,write_exr_header,write_exr_scanlines,pack_render_png_rows,
  link_model_vertices,smooth_model_vertices,query_model_marquee,group_viewport_aliases,build_viewport_polygons,
  transform_viewport_vertices}){
  const linear=__heap_base.value,encoded=linear+256*4,spriteAt=encoded+65536;
  let previousTransfer;
  function scratch(end){
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    return new Uint8Array(memory.buffer);
  }
  function vertexTransform(from,matrix,bounds,vertices,packed){
    const matrixAt=spriteAt,boundsAt=matrixAt+16*8,valuesAt=boundsAt+6*8;
    const indexAt=valuesAt+from.length*8,meshAt=indexAt+(packed?vertices.length*4:0);
    scratch(meshAt+(packed?.byteLength??0));
    new Float64Array(memory.buffer,matrixAt,16).set(matrix.elements);
    const geometry=new Float64Array(memory.buffer,boundsAt,6);
    if(bounds){bounds.min.toArray(geometry);bounds.max.toArray(geometry,3);}
    const values=new Float64Array(memory.buffer,valuesAt,from.length);
    values.set(from);
    const mesh=packed?new Float32Array(memory.buffer,meshAt,packed.length):null;
    if(mesh){
      new Uint32Array(memory.buffer,indexAt,vertices.length).set(vertices);
      mesh.set(packed);
    }
    transform_viewport_vertices(valuesAt,values.length/3,matrixAt,bounds?boundsAt:0,
      mesh?indexAt:0,mesh?meshAt:0,mesh?mesh.length/3:0);
    if(bounds){bounds.min.fromArray(geometry);bounds.max.fromArray(geometry,3);}
    if(mesh){packed.set(mesh);return null;}
    return values;
  }
  function primitiveTopology(geometry,vertices,polygonIds){
    const count=vertices.length,triangles=polygonIds?.length??0,index=geometry.index;
    const sourceAt=spriteAt,orderAt=sourceAt+count*4,spansAt=orderAt+count*4;
    const polygonAt=spansAt+count*8,indexAt=polygonAt+triangles*4,arenaAt=indexAt+(index&&polygonIds?triangles*3*4:0);
    const recordsAt=arenaAt+(polygonIds?(4+28*triangles)*4:0);
    const bytes=scratch(recordsAt+Math.max(count,triangles*3)*12);
    const words=new Uint32Array(bytes.buffer);
    new Int32Array(bytes.buffer,sourceAt,count).set(vertices);
    group_viewport_aliases(sourceAt,count,orderAt,spansAt,recordsAt);
    const spans=words.slice(spansAt/4,spansAt/4+count*2);
    const order=words.slice(orderAt/4,orderAt/4+count);
    let aliases;
    const topology={vertices,get aliases(){
      if(aliases)return aliases;
      aliases=new Map();
      for(let i=0;i<count;i++){
        const start=spans[i*2],length=spans[i*2+1];
        if(length)aliases.set(vertices[i],length===1?[order[start]]:Array.from(order.subarray(start,start+length)));
      }
      return aliases;
    }};
    if(!polygonIds)return topology;
    new Int32Array(bytes.buffer,polygonAt,triangles).set(polygonIds);
    if(index)words.set(index.array,indexAt/4);
    if(!build_viewport_polygons(sourceAt,count,polygonAt,triangles,indexAt,Boolean(index),arenaAt,recordsAt))
      return topology;
    const head=arenaAt/4;
    const [faceCount,cornerCount,boundaryCount,wireCount]=words.subarray(head,head+4);
    const facesAt=head+4,trianglesAt=facesAt+triangles*4,cornersAt=trianglesAt+triangles*3;
    const boundariesAt=cornersAt+triangles*3,wireAt=boundariesAt+triangles*6;
    const ordered=words.slice(trianglesAt,trianglesAt+triangles*3);
    const corners=words.slice(cornersAt,cornersAt+cornerCount);
    const boundaries=words.slice(boundariesAt,boundariesAt+boundaryCount);
    const faces=new Map();
    let start=0,corner=0,edge=0;
    for(let i=0;i<faceCount;i++){
      const row=facesAt+i*4;
      const first=words[row],next=words[row+1],nextCorner=words[row+2],nextEdge=words[row+3];
      faces.set(polygonIds[first],{triangles:ordered.subarray(start,next),
        vertices:corners.subarray(corner,nextCorner),edges:boundaries.subarray(edge,nextEdge)});
      start=next;corner=nextCorner;edge=nextEdge;
    }
    topology.polygonIds=polygonIds;
    topology.faces=faces;
    topology.edgeIndices=words.slice(wireAt,wireAt+wireCount);
    return topology;
  }
  function linkedVertices(parts){
    const vertices=parts.reduce((count,part)=>count+part.count,0);
    const indices=parts.reduce((count,part)=>count+(part.indices?.length??0),0);
    const keysAt=spriteAt,partsAt=keysAt+vertices*8,indexAt=partsAt+parts.length*8;
    const parentsAt=indexAt+indices*4,labelsAt=parentsAt+vertices*4;
    scratch(labelsAt+vertices*4);
    const keys=new Float64Array(memory.buffer,keysAt,vertices);
    const spans=new Uint32Array(memory.buffer,partsAt,parts.length*2);
    const local=new Uint32Array(memory.buffer,indexAt,indices);
    let start=0, element=0;
    for(const [i,{count,source,welds,indices}] of parts.entries()){
      spans[2*i]=count;
      spans[2*i+1]=indices?.length??0xffffffff;
      if(welds){
        for(let vertex=0;vertex<count;vertex++){
          const id=source?.[vertex];
          keys[start+vertex]=id>=0?id:-(start+welds[vertex]+1);
        }
      }else keys.set(source,start);
      if(indices){
        local.set(indices,element);
        element+=indices.length;
      }
      start+=count;
    }
    if(!link_model_vertices(keysAt,vertices,partsAt,parts.length,indexAt,indices,parentsAt,labelsAt))return null;
    return new Uint32Array(memory.buffer,labelsAt,vertices).slice();
  }
  function smoothVertices(positions,selected,edges,triangles,{factor,iterations,axes,keepBoundary}){
    const count=positions.length/3,edgeCount=edges.length/2;
    const pointsAt=spriteAt,firstAt=pointsAt+positions.length*8,secondAt=firstAt+positions.length*8;
    const edgesAt=secondAt+positions.length*8,trianglesAt=edgesAt+edges.length*4;
    const linksAt=trianglesAt+triangles.length*4,selectedAt=linksAt+edgeCount*2*16;
    const bytes=scratch(selectedAt+selected.length);
    new Float64Array(memory.buffer,pointsAt,positions.length).set(positions);
    new Uint32Array(memory.buffer,edgesAt,edges.length).set(edges);
    new Uint32Array(memory.buffer,trianglesAt,triangles.length).set(triangles);
    bytes.set(selected,selectedAt);
    const axisMask=axes.reduce((bits,enabled,axis)=>enabled?bits|(1<<axis):bits,0);
    if(!smooth_model_vertices(pointsAt,selectedAt,count,edgesAt,edgeCount,trianglesAt,triangles.length/3,
      linksAt,firstAt,secondAt,factor,iterations,axisMask,Boolean(keepBoundary)))
      throw Error('平滑会折叠部分面，请减小系数或重复次数');
    return new Float64Array(memory.buffer,iterations%2?secondAt:firstAt,positions.length).slice();
  }
  function marquee(geometry,topology,operation,matrix,rect){
    const position=geometry.attributes.position,count=position.count,index=geometry.index;
    const edges=operation==='edge'?topology?.edgeIndices:null;
    const faces=operation==='face'?topology?.faces:null;
    const elements=edges??(operation==='vertex'||faces?null:index?.array);
    let elementCount=elements?.length??0;
    if(faces)for(const face of faces.values())elementCount+=face.vertices.length;
    const offsetCount=faces?faces.size+1:0,triangles=Math.floor((index?.count??count)/3);
    const hitCount=operation==='object'?1:operation==='vertex'?count:
      operation==='edge'?(edges?edges.length/2:triangles*3):faces?.size??triangles;
    const matrixAt=spriteAt,rectAt=matrixAt+16*8,positionAt=rectAt+4*8;
    const projectedAt=positionAt+count*3*8,elementsAt=projectedAt+count*2*4;
    const offsetsAt=elementsAt+elementCount*4,hitsAt=offsetsAt+offsetCount*4;
    const bytes=scratch(hitsAt+hitCount);
    new Float64Array(memory.buffer,matrixAt,16).set(matrix.elements);
    new Float64Array(memory.buffer,rectAt,4).set(rect);
    const positions=new Float64Array(memory.buffer,positionAt,count*3);
    if(!position.isInterleavedBufferAttribute&&!position.normalized&&!position.isFloat16BufferAttribute&&position.itemSize===3)
      positions.set(position.array);
    else for(let i=0;i<count;i++){
      positions[i*3]=position.getX(i);
      positions[i*3+1]=position.getY(i);
      positions[i*3+2]=position.getZ(i);
    }
    const vertices=new Uint32Array(memory.buffer,elementsAt,elementCount);
    if(elements)vertices.set(elements);
    if(faces){
      const rows=new Uint32Array(memory.buffer,offsetsAt,offsetCount);
      rows[0]=0;
      let row=1,start=0;
      for(const face of faces.values()){
        vertices.set(face.vertices,start);
        start+=face.vertices.length;
        rows[row++]=start;
      }
    }
    query_model_marquee(positionAt,count,matrixAt,rectAt,marqueeMode[operation],Boolean(index),
      Boolean(edges||faces),elementsAt,elementCount,offsetsAt,offsetCount,projectedAt,hitsAt,hitCount);
    return operation==='object'?bytes[hitsAt]===1:bytes.slice(hitsAt,hitsAt+hitCount);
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
  function displayRGB(target,pixels,decoding,encoding,matrix,proof,warning){
    // Keep the original Float64 transfer and use one reusable strip for the 4K frame.
    const decodeAt=spriteAt, matrixAt=decodeAt+256*8, proofAt=matrixAt+9*8;
    const encodeAt=proofAt+9*8, pixelsAt=encodeAt+encoding.length;
    const capacity=Math.min(pixels.length,pixelsPerStrip*4);
    const bytes=scratch(pixelsAt+capacity);
    new Float64Array(memory.buffer,decodeAt,256).set(decoding);
    new Float64Array(memory.buffer,matrixAt,9).set(matrix);
    new Float64Array(memory.buffer,proofAt,9).set(proof);
    bytes.set(encoding,encodeAt);
    for(let offset=0;offset<pixels.length;offset+=capacity){
      const end=Math.min(offset+capacity,pixels.length);
      const strip=bytes.subarray(pixelsAt,pixelsAt+end-offset);
      strip.set(pixels.subarray(offset,end));
      convert_display_rgba(pixelsAt,strip.length/4,decodeAt,matrixAt,proofAt,encodeAt,warning);
      target.set(strip,offset);
    }
    return true;
  }
  function exr(width,height,half,primaries,space,matrix,transparent){
    const colorId=new TextEncoder().encode(space),idAt=spriteAt+32,headerAt=idAt+colorId.length;
    const bytes=scratch(headerAt+512+colorId.length+8*height);
    new Float32Array(memory.buffer,spriteAt,8).set(primaries);
    bytes.set(colorId,idAt);
    const length=write_exr_header(width,height,half,spriteAt,idAt,colorId.length,headerAt);
    const header=bytes.slice(headerAt,headerAt+length);
    return {
      header,
      strip(first,rows,pixels,left,top,sourceWidth){
        const sourceHeight=pixels.length/(4*sourceWidth);
        const geometryAt=spriteAt+72,sourceAt=geometryAt+7*4,outputAt=sourceAt+pixels.byteLength;
        const length=rows*(8+width*(half?8:16)),bytes=scratch(outputAt+length);
        if(matrix)new Float64Array(memory.buffer,spriteAt,9).set(matrix);
        new Uint32Array(memory.buffer,geometryAt,7).set([width,first,rows,left,top,sourceWidth,sourceHeight]);
        new Float32Array(memory.buffer,sourceAt,pixels.length).set(pixels);
        write_exr_scanlines(sourceAt,geometryAt,matrix?spriteAt:0,half,transparent,outputAt);
        // Blob snapshots the strip before the shared WASM scratch is reused.
        return new Blob([bytes.subarray(outputAt,outputAt+length)]);
      }
    };
  }
  function pngStrip(high,low,width,rows,bounds,opaque){
    const inputAt=spriteAt+4*4,length=width*rows*4;
    const lowAt=low?inputAt+length:0,outputAt=inputAt+length*(low?2:1);
    const end=outputAt+rows*(1+width*(low?8:4)),bytes=scratch(end);
    new Int32Array(memory.buffer,spriteAt,4).set(bounds);
    bytes.set(high.subarray(0,length),inputAt);
    if(low)bytes.set(low.subarray(0,length),lowAt);
    pack_render_png_rows(inputAt,lowAt,width,rows,spriteAt,opaque,outputAt);
    return bytes.slice(outputAt,end);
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
  function liveRaster(target,pixels,stride,start,count,offset,components,fill,width,ink,palette){
    if(!raster_live_channel)return false;
    const total=pixels.length/stride;
    const capacity=Math.min(count,width?Math.floor(pixelsPerStrip/width)*width:pixelsPerStrip);
    const sourceAt=spriteAt+palette.length;
    const outputAt=sourceAt+(capacity+width*2)*stride;
    const bytes=scratch(outputAt+capacity*4);
    bytes.set(palette,spriteAt);
    for(let first=start;first<start+count;first+=capacity){
      const length=Math.min(capacity,start+count-first);
      const left=Math.max(0,first-width),right=Math.min(total,first+length+width);
      bytes.set(pixels.subarray(left*stride,right*stride),sourceAt);
      raster_live_channel(sourceAt,right-left,length,stride,first-left,offset,components,fill,width,ink,
        spriteAt,outputAt);
      target.set(bytes.subarray(outputAt,outputAt+length*4),(first-start)*4);
    }
    return true;
  }
  function decodeBrushImage(rgba,isTip,packed=false){
    const compact=isTip&&packed;
    if(compact?!decode_brush_tip_u8:!decode_brush_pixels)return;
    const Samples=compact?Uint8Array:Float32Array;
    const count=rgba.length/4,output=new Samples(count);
    const strip=Math.min(pixelsPerStrip,count),outputAt=spriteAt+4*strip;
    const bytes=scratch(outputAt+Samples.BYTES_PER_ELEMENT*strip),decoded=new Samples(memory.buffer,outputAt,strip);
    let useAlpha=false;
    for(let first=0;first<count;first+=strip){
      const length=Math.min(strip,count-first);
      bytes.set(rgba.subarray(4*first,4*(first+length)),spriteAt);
      const hasAlpha=compact?decode_brush_tip_u8(spriteAt,outputAt,length,useAlpha):
        decode_brush_pixels(spriteAt,outputAt,length,isTip,useAlpha);
      // Earlier strips were opaque. Once any transparency is present the
      // entire tip uses its original alpha instead of inverted luminance.
      if(hasAlpha&&!useAlpha)output.fill(compact?255:1,0,first);
      useAlpha=Boolean(hasAlpha);
      output.set(decoded.subarray(0,length),first);
    }
    return output;
  }
  function selectionBrushMask(rgba){
    if(!selection_brush_mask)return;
    const strip=Math.min(pixelsPerStrip,rgba.length/4)*4;
    const scratchPixels=scratch(spriteAt+strip).subarray(spriteAt,spriteAt+strip);
    let visible=false;
    for(let offset=0;offset<rgba.length;offset+=strip){
      const pixels=rgba.subarray(offset,offset+strip);
      scratchPixels.set(pixels);
      const hasMask=selection_brush_mask(spriteAt,pixels.length/4);
      visible=visible||Boolean(hasMask);
      pixels.set(scratchPixels.subarray(0,pixels.length));
    }
    return visible;
  }
  function decodeBrushTile(pixels,stride,x,y,width,height,transfer){
    if(!decode_brush_tile_rgba)return;
    const output=new Float32Array(width*height*4);
    const rows=Math.min(32,height),count=width*rows,decodedAt=spriteAt+count*4;
    const bytes=buffer(decodedAt+count*16,transfer);
    const decoded=new Float32Array(memory.buffer,decodedAt,count*4);
    for(let row=0;row<height;row+=rows){
      const validRows=Math.min(rows,height-row),length=validRows*width;
      copyPixels(bytes,spriteAt,pixels,stride,x,y+row,width,validRows);
      decode_brush_tile_rgba(spriteAt,length,linear,decodedAt);
      output.set(decoded.subarray(0,length*4),row*width*4);
    }
    return output;
  }
  function brush(tile,edits,state,box,output,images,referenceWeights,inks,transfer,maskEdit,feather,half,edge,commit){
    if(!compose_brush_tile)return;
    const [x,y,w,h]=box,[left,top,right,bottom]=output;
    const stride=512,area=w*h;
    const settingsAt=spriteAt+32,editsAt=settingsAt+32,amountsAt=editsAt+80*edits.length;
    let end=amountsAt+area*4*edits.length;
    function reserve(length){
      const start=end;end+=length;return start;
    }
    const planes=[tile.active,commit?null:tile.below,commit?null:tile.above,tile.raw,tile.soft];
    const lanes=[4,4,4,1,1];
    const locations=planes.map((plane,i)=>plane?reserve(area*4*lanes[i]):0);
    const delta=maskEdit?reserve(area*4):0,temp=feather?reserve(area*4):0;
    const outputLength=(right-left)*(bottom-top)*4;
    const pixels=commit?0:reserve(outputLength);
    const sources=edits.map(({stroke})=>{
      if(!rasterize_brush_coverage_v3)return null;
      const tip=images.get('tip:'+stroke.tip?.tipAsset);
      const texture=stroke.tip?.grain?images.get('texture:'+stroke.tip.textureAsset):null;
      const tipBytes=tip?.data.byteLength??0,textureFloats=texture?.data.length??0;
      if(tipBytes>brushImageMaxSize**2)return null;
      const alignedTipBytes=Math.ceil(tipBytes/4)*4;
      const cropped=textureFloats>stride*stride;
      const textureWidth=cropped?Math.min(texture.w,w):texture?.w??0;
      const textureHeight=cropped?Math.min(texture.h,h):texture?.h??0;
      return {tip,texture,textureWidth,textureHeight,cropped,alignedTipBytes,
        bytes:88+32*stroke.stamps.length+alignedTipBytes+4*textureWidth*textureHeight};
    });
    end=Math.ceil(end/8)*8;
    const inputAt=reserve(Math.max(...sources.map(source=>source?.bytes??0)));
    buffer(end,transfer);
    new Uint32Array(memory.buffer,spriteAt,8).set([x,y,w,h,left-x,top-y,right-x,bottom-y]);
    new Float64Array(memory.buffer,settingsAt,4).set([
      state.layer.opacity,state.layer.maskEnabled?(state.layer.maskDensity??1):0,+Boolean(state.inspect),edge]);
    const descriptors=new Float64Array(memory.buffer,editsAt,10*edits.length);
    for(const [index,{target,stroke}] of edits.entries()){
      const clip=stroke.clip?.map(v=>v*4096)??[0,0,4096,4096];
      const kind=target==='mask'?4:(stroke.erase?1:0)+((state.layer.alphaLocked||stroke.preserveAlpha)?2:0);
      descriptors.set([...clip,stroke.opacity,stroke.value??0,...(inks[index]??[0,0,0]),kind],index*10);
    }
    const weights=new Float32Array(memory.buffer,amountsAt,area*edits.length);
    for(const [i,{stroke}] of edits.entries()){
      const source=sources[i];
      if(!source){
        weights.set(referenceWeights(stroke),i*area);
        continue;
      }
      const {tip,texture,textureWidth,textureHeight,cropped,alignedTipBytes}=source,shape=stroke.tip;
      const angle=(shape?.angle??0)*Math.PI/180;
      new Float64Array(memory.buffer,inputAt,11).set([
        stroke.radius*4096,stroke.spacing,stroke.flow,Math.max(.001,1-stroke.hardness),
        Math.cos(angle),Math.sin(angle),shape?.roundness??1,shape?.scatter??0,shape?.grain??0,
        shape?.seed??0,stroke.pressureMode==='size'?1:stroke.pressureMode==='both'?2:0]);
      const pointsAt=inputAt+88,count=stroke.stamps.length;
      const points=new Float64Array(memory.buffer,pointsAt,4*count);
      let split=0;
      for(const [j,[u,v,pressure=1]] of stroke.stamps.entries()){
        const start=j===stroke.breaks?.[split];
        if(start)split++;
        const at=j*4;
        points[at]=u*4096;points[at+1]=v*4096;points[at+2]=pressure;points[at+3]=+start;
      }
      const tipAt=pointsAt+32*count,textureAt=tipAt+alignedTipBytes;
      const packedTip=tip?.data.BYTES_PER_ELEMENT===1;
      if(packedTip)new Uint8Array(memory.buffer,tipAt,tip.data.length).set(tip.data);
      else if(tip)new Float32Array(memory.buffer,tipAt,tip.data.length).set(tip.data);
      if(texture){
        const target=new Float32Array(memory.buffer,textureAt,textureWidth*textureHeight);
        if(cropped)copyTexturePatch(target,texture,x,y,textureWidth,textureHeight);
        else target.set(texture.data);
      }
      rasterize_brush_coverage_v3(spriteAt,inputAt,pointsAt,count,tipAt,tip?.w??0,tip?.h??0,packedTip,
        textureAt,textureWidth,textureHeight,cropped?x:0,cropped?y:0,amountsAt+i*area*4);
    }
    const packed=locations.map((at,i)=>at?new Float32Array(memory.buffer,at,area*lanes[i]):null);
    const offset=(y-tile.y)*stride+x-tile.x;
    for(const [i,plane] of packed.entries()){
      if(!plane)continue;
      const step=w*lanes[i];
      for(let row=0;row<h;row++){
        const first=(offset+row*stride)*lanes[i];
        plane.set(planes[i].subarray(first,first+step),row*step);
      }
    }
    compose_brush_tile(spriteAt,settingsAt,...locations,amountsAt,editsAt,edits.length,delta,temp,half,encoded,pixels);
    if(!commit)return {pixels:new Uint8ClampedArray(memory.buffer,pixels,outputLength).slice(),
      box:[left,top,right-left,bottom-top]};
    for(const i of maskEdit?[0,3,4]:[0]){
      const plane=packed[i];
      if(!plane)continue;
      const step=w*lanes[i];
      for(let row=0;row<h;row++)planes[i].set(plane.subarray(row*step,(row+1)*step),(offset+row*stride)*lanes[i]);
    }
    return true;
  }
  return {band,stack,liveTextures,brush,decodeBrushImage,selectionBrushMask,decodeBrushTile,displayRGB,liveRaster,
    exr,pngStrip,linkedVertices,smoothVertices,marquee,primitiveTopology,vertexTransform};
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
export function compositeBrushTile(...inputs){return composite?.brush(...inputs);}
export function decodeBrushImage(...inputs){return composite?.decodeBrushImage(...inputs);}
export function selectionBrushMask(...inputs){return composite?.selectionBrushMask(...inputs);}
export function decodeBrushTile(...inputs){return composite?.decodeBrushTile(...inputs);}
export function convertDisplayRGB(...inputs){return composite?.displayRGB(...inputs);}
export function rasterLiveChannel(...inputs){return composite?.liveRaster(...inputs);}
export function linkModelVertices(parts){return composite?.linkedVertices(parts);}
export function transformViewportVertices(...inputs){
  if(!composite)throw Error('无法加载顶点变换计算');
  return composite.vertexTransform(...inputs);
}
export function buildPrimitiveTopology(...inputs){return composite?.primitiveTopology(...inputs);}
export function queryModelMarquee(...inputs){return composite.marquee(...inputs);}
export function smoothModelVertices(...inputs){
  if(!composite)throw Error('无法加载顶点平滑计算');
  return composite.smoothVertices(...inputs);
}
export async function createExrScanlines(...inputs){
  await prepareMoveKernel();
  if(!composite)throw Error('无法加载 OpenEXR 编码器');
  return composite.exr(...inputs);
}
export async function pngScanlinePacker(){
  await prepareMoveKernel();
  if(!composite)throw Error('无法加载 PNG 扫描线编码器');
  return composite.pngStrip;
}
