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

export function bindMoveKernel({memory,__heap_base,blend_overlay_band,blend_move_stack,plan_move_strip,scan_move_alpha,
  brush_tile_origin,plan_brush_tile,compose_brush_tile,rasterize_brush_coverage_v3,decode_brush_pixels,decode_brush_tip_u8,selection_brush_mask,
  decode_brush_tile_rgba,write_exr_header,write_exr_scanlines,pack_render_png_rows,
  link_model_vertices,smooth_model_vertices,query_model_marquee,build_viewport_polygons,
  transform_viewport_vertices}){
  const linear=__heap_base.value,encoded=linear+256*4,spriteAt=encoded+65536;
  let previousTransfer;
  function scratch(end){
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    return new Uint8Array(memory.buffer);
  }
  function paintedRegion(source,stride,ox,oy,[left,top,right,bottom],probe=false){
    const width=right-left,height=bottom-top;
    if(width<=0||height<=0)return probe?false:null;
    const stripRows=Math.min(height,Math.max(1,Math.floor(pixelsPerStrip/width)));
    const pixelsAt=spriteAt+16,bytes=scratch(pixelsAt+width*stripRows*4);
    const bounds=new Uint32Array(memory.buffer,spriteAt,4);
    bounds.set([width,height,0,0]);
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row);
      copyPixels(bytes,pixelsAt,source,stride,left-ox,top-oy+row,width,rows);
      if(scan_move_alpha(pixelsAt,width,rows,row,spriteAt,probe)&&probe)return true;
    }
    if(probe)return false;
    const [x,y,r,b]=bounds;
    return x<r?[left+x,top+y,left+r,top+b]:null;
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
    const topology={vertices};
    if(!polygonIds)return topology;
    const count=vertices.length,triangles=polygonIds.length,index=geometry.index;
    const sourceAt=spriteAt,polygonAt=sourceAt+count*4,indexAt=polygonAt+triangles*4;
    const arenaAt=indexAt+(index?triangles*3*4:0),recordsAt=arenaAt+(4+28*triangles)*4;
    const bytes=scratch(recordsAt+triangles*3*12);
    const words=new Uint32Array(bytes.buffer);
    new Int32Array(bytes.buffer,sourceAt,count).set(vertices);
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
  function moveStrips(sprite,patch,x,y,left,top,sources,foreground,ordered,transfer,overlay=false){
    const {width,height,data}=patch;
    if(!width||!height)return;
    // Keep browser pixels in their existing buffers. Only one strip and its
    // intersecting source samples are copied into the shared arena at a time.
    const stripRows=Math.min(64,height),capacity=width*stripRows*4;
    const patchAt=spriteAt+capacity,sourcesAt=patchAt+capacity;
    const orderAt=sourcesAt+sources.length*24,recordCount=foreground.length+ordered.length;
    const uniqueAt=orderAt+recordCount*4,planesAt=uniqueAt+sources.length*28,arenaAt=planesAt+recordCount*28;
    scratch(arenaAt);
    const geometry=new Int32Array(memory.buffer,sourcesAt,sources.length*6);
    for(const [i,plane] of sources.entries())geometry.set([...plane.bounds,blendMode[plane.blend],Number(Boolean(plane.underlay))],i*6);
    const indices=new Uint32Array(memory.buffer,orderAt,recordCount);
    indices.set(foreground);indices.set(ordered,foreground.length);
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row),line=top+row,first=row*width*4,length=rows*width*4;
      const pixels=plan_move_strip(sourcesAt,sources.length,orderAt,recordCount,uniqueAt,planesAt,left,line,width,rows);
      const bytes=buffer(arenaAt+pixels*4,transfer);
      const descriptors=new Uint32Array(memory.buffer,uniqueAt,sources.length*7);
      copyPixels(bytes,spriteAt,sprite.data,sprite.width,left-x,line-y,width,rows);
      bytes.set(data.subarray(first,first+length),patchAt);
      for(const [i,plane] of sources.entries()){
        const at=i*7,offset=descriptors[at],underlay=descriptors[at+1];
        const span=descriptors[at+4],sampleRows=descriptors[at+5];
        if(!span||!sampleRows)continue;
        const sx=left+descriptors[at+2]-plane.bounds[0],sy=line+descriptors[at+3]-plane.bounds[1];
        copyPixels(bytes,arenaAt+offset*4,plane.bytes,plane.stride,sx,sy,span,sampleRows);
        if(plane.underlay)copyPixels(bytes,arenaAt+underlay*4,plane.underlay,plane.stride,sx,sy,span,sampleRows);
      }
      if(overlay){
        const [offset,underlay,bx,by,bw,bh]=descriptors;
        blend_overlay_band(spriteAt,patchAt,arenaAt+offset*4,arenaAt+underlay*4,width,rows,bx,by,bw,bh,linear,encoded);
      }else{
        blend_move_stack(spriteAt,patchAt,width,rows,planesAt,foreground.length,ordered.length,arenaAt,pixels,linear,encoded);
      }
      data.set(bytes.subarray(patchAt,patchAt+length),first);
    }
  }
  function frontPlane({ink,window:[x,y,width,height=width],blend,underlay}){
    return {bytes:ink,bounds:[x,y,x+width,y+height],stride:width,blend,underlay};
  }
  function band(sprite,patch,x,y,left,top,plane,transfer){
    moveStrips(sprite,patch,x,y,left,top,[frontPlane(plane)],[0],[],transfer,true);
  }
  function stack(sprite,patch,x,y,left,top,front,layers,transfer){
    const sources=[],indices=new Map();
    function index(plane){
      if(indices.has(plane.bytes))return indices.get(plane.bytes);
      const entry=sources.length;
      indices.set(plane.bytes,entry);
      sources.push(plane);
      return entry;
    }
    const foreground=front.map(plane=>index(frontPlane(plane)));
    const ordered=layers?.map(index)??[];
    moveStrips(sprite,patch,x,y,left,top,sources,foreground,ordered,transfer);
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
  function brushTileOrigin([x,y],previous,grid,side){
    scratch(spriteAt+8);
    brush_tile_origin(spriteAt,x,y,previous?.[0]??x,previous?.[1]??y,grid,side);
    return new Uint32Array(memory.buffer,spriteAt,2);
  }
  function brush(tile,edits,state,images,transfer,commit=false,clipToTile=false){
    if(!compose_brush_tile||!rasterize_brush_coverage_v3||!edits.length)return;
    const grid=4096,stride=512,strokeBytes=88,specBytes=144;
    const settingsAt=spriteAt+32,filterAt=settingsAt+32,editsAt=filterAt+16;
    const strokesAt=editsAt+80*edits.length,specsAt=strokesAt+strokeBytes*edits.length;
    const samplesAt=specsAt+specBytes*edits.length;
    const pointCount=edits.reduce((count,{stroke})=>count+stroke.stamps.length,0);
    const amountsAt=samplesAt+32*pointCount;
    buffer(amountsAt,transfer);
    let sampleOffset=0;
    const stampStarts=edits.map(({stroke,target},i)=>{
      const shape=stroke.tip,at=specsAt+specBytes*i;
      new Float64Array(memory.buffer,at,16).set([
        stroke.radius,stroke.spacing,stroke.flow,stroke.hardness,shape?.angle??0,
        shape?.roundness??1,shape?.scatter??0,shape?.grain??0,shape?.seed??0,
        stroke.pressureMode==='size'?1:stroke.pressureMode==='both'?2:0,
        ...(stroke.clip??[0,0,1,1]),stroke.opacity,stroke.value??0]);
      const count=stroke.stamps.length,pointsAt=samplesAt+32*sampleOffset;
      const flags=(stroke.erase?1:0)|(stroke.preserveAlpha?2:0)|(target==='mask'?4:0)|(shape?.tipAsset?8:0);
      const color=stroke.color?parseInt(stroke.color.slice(1),16):0xffffffff;
      new Uint32Array(memory.buffer,at+128,4).set([count,flags,color,0]);
      const points=new Float64Array(memory.buffer,pointsAt,4*count);
      let split=0;
      for(const [j,[u,v,pressure=1]] of stroke.stamps.entries()){
        const start=j===stroke.breaks?.[split];
        if(start)split++;
        const at=j*4;
        points[at]=u;points[at+1]=v;points[at+2]=pressure;points[at+3]=+start;
      }
      sampleOffset+=count;
      return pointsAt;
    });
    const maskEdit=edits.some(edit=>edit.target==='mask'),feather=maskEdit?state.layer.maskFeather??0:0;
    const status=plan_brush_tile(spriteAt,filterAt,specsAt,edits.length,samplesAt,pointCount,
      strokesAt,editsAt,linear,state.space?.startsWith('gray-'),Boolean(state.layer.alphaLocked),
      tile.x,tile.y,grid,stride,feather,commit,clipToTile);
    if(!status)return;
    if(status===2)return commit?true:null;
    const [x,y,w,h,left,top,right,bottom]=new Uint32Array(memory.buffer,spriteAt,8);
    const [half,edge]=new Float64Array(memory.buffer,filterAt,2);
    const area=w*h;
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
      const tip=images.get('tip:'+stroke.tip?.tipAsset);
      const texture=stroke.tip?.grain?images.get('texture:'+stroke.tip.textureAsset):null;
      const tipBytes=tip?.data.byteLength??0,textureFloats=texture?.data.length??0;
      if(tipBytes>brushImageMaxSize**2)return null;
      const alignedTipBytes=Math.ceil(tipBytes/4)*4;
      const cropped=textureFloats>stride*stride;
      const textureWidth=cropped?Math.min(texture.w,w):texture?.w??0;
      const textureHeight=cropped?Math.min(texture.h,h):texture?.h??0;
      return {tip,texture,textureWidth,textureHeight,cropped,alignedTipBytes,
        bytes:alignedTipBytes+4*textureWidth*textureHeight};
    });
    end=Math.ceil(end/8)*8;
    if(sources.some(source=>!source))return;
    const inputAt=reserve(Math.max(...sources.map(source=>source.bytes)));
    scratch(end);
    new Float64Array(memory.buffer,settingsAt,4).set([
      state.layer.opacity,state.layer.maskEnabled?(state.layer.maskDensity??1):0,+Boolean(state.inspect),edge]);
    for(const [i,{stroke}] of edits.entries()){
      const source=sources[i];
      const {tip,texture,textureWidth,textureHeight,cropped,alignedTipBytes}=source;
      const tipAt=inputAt,textureAt=tipAt+alignedTipBytes;
      const packedTip=tip?.data.BYTES_PER_ELEMENT===1;
      if(packedTip)new Uint8Array(memory.buffer,tipAt,tip.data.length).set(tip.data);
      else if(tip)new Float32Array(memory.buffer,tipAt,tip.data.length).set(tip.data);
      if(texture){
        const target=new Float32Array(memory.buffer,textureAt,textureWidth*textureHeight);
        if(cropped)copyTexturePatch(target,texture,x,y,textureWidth,textureHeight);
        else target.set(texture.data);
      }
      rasterize_brush_coverage_v3(spriteAt,strokesAt+strokeBytes*i,stampStarts[i],stroke.stamps.length,tipAt,tip?.w??0,tip?.h??0,packedTip,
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
      box:[x+left,y+top,right-left,bottom-top]};
    for(const i of maskEdit?[0,3,4]:[0]){
      const plane=packed[i];
      if(!plane)continue;
      const step=w*lanes[i];
      for(let row=0;row<h;row++)planes[i].set(plane.subarray(row*step,(row+1)*step),(offset+row*stride)*lanes[i]);
    }
    return true;
  }
  return {band,stack,paintedRegion,brush,brushTileOrigin,decodeBrushImage,selectionBrushMask,decodeBrushTile,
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
export function movePaintedBounds(source,stride,x,y,bounds){return composite.paintedRegion(source,stride,x,y,bounds);}
export function moveHasPaintedPixels(source,stride,x,y,bounds){return composite.paintedRegion(source,stride,x,y,bounds,true);}
export function moveKernelReady(){return Boolean(composite);}
export function compositeBrushTile(...inputs){return composite?.brush(...inputs);}
export function brushTileOrigin(...inputs){return composite.brushTileOrigin(...inputs);}
export function decodeBrushImage(...inputs){return composite?.decodeBrushImage(...inputs);}
export function selectionBrushMask(...inputs){return composite?.selectionBrushMask(...inputs);}
export function decodeBrushTile(...inputs){return composite?.decodeBrushTile(...inputs);}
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
