import {brushImageMaxSize} from './material-graph.mjs';
import {modelAttributeFormat} from './model-attribute.mjs';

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
// The gesture's append-only input buffer identifies its snapshots in memory.
// Replacing the buffer during thinning invalidates the local raster cursor.
export const brushInputBuffer=Symbol('brushInputBuffer');

function copyTexturePatch(target,texture,x,y,width,height){
  // Copy at most one period on each axis, starting at the patch origin.
  const left=x%texture.w,first=Math.min(width,texture.w-left);
  for(let row=0;row<height;row++){
    const source=((y+row)%texture.h)*texture.w,at=row*width;
    target.set(texture.data.subarray(source+left,source+left+first),at);
    if(first<width)target.set(texture.data.subarray(source,source+width-first),at+first);
  }
}

export function bindMoveKernel({memory,__heap_base,blend_overlay_band,blend_move_stack,plan_move_strip,restore_move_backdrop,scan_move_alpha,move_strip_is_opaque,
  brush_tile_origin,record_uv_brush_input,sample_material_brush_segment,record_material_brush_stamp,simplify_uv_brush_history,
  plan_brush_tile,compose_brush_tile,rasterize_brush_coverage_v3,extend_brush_coverage,decode_brush_pixels,decode_brush_tip_u8,
  decode_brush_tile_rgba,write_exr_header,write_exr_scanlines,pack_render_png_window,
  query_model_marquee,build_viewport_polygons,
  transform_viewport_points,transform_viewport_vertices,viewport_vertex_span}){
  const linear=__heap_base.value,encoded=linear+256*4,spriteAt=encoded+65536;
  let previousTransfer;
  function scratch(end){
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    return new Uint8Array(memory.buffer);
  }
  function brushInput(points,smooth,last,lifted,smoothing,finish){
    const count=points.length,stateAt=spriteAt,pointsAt=stateAt+6*8,samplesAt=pointsAt+count*3*8;
    scratch(samplesAt+count*4*8);
    const state=new Float64Array(memory.buffer,stateAt,6);
    state.set([smooth?.[0]??NaN,smooth?.[1]??NaN,last?.[0]??NaN,last?.[1]??NaN,last?.[2]??1,Number(!!lifted)]);
    const input=new Float64Array(memory.buffer,pointsAt,count*3);
    for(let i=0;i<count;i++)input.set(points[i],i*3);
    const accepted=record_uv_brush_input(pointsAt,count,smoothing,finish,stateAt,samplesAt);
    const stamps=[],breaks=[];
    const values=new Float64Array(memory.buffer,samplesAt,accepted*4);
    for(let i=0;i<accepted;i++){
      const [x,y,pressure,lift]=values.subarray(i*4,i*4+4);
      if(lift)breaks.push(i);
      stamps.push(Number.isNaN(pressure)?[x,y]:[x,y,pressure]);
    }
    return {stamps,breaks,smooth:Number.isNaN(state[0])?null:[state[0],state[1]],lifted:state[5]!==0};
  }
  function materialBrushSegment(from,to,spacing,uv,finish=false){
    const inputAt=spriteAt,samplesAt=inputAt+6*8;
    scratch(samplesAt+1024*3*8);
    const segment=new Float64Array(memory.buffer,inputAt,6);
    segment.set(from);segment.set(to,3);
    const count=sample_material_brush_segment(inputAt,spacing,uv,samplesAt,finish);
    return new Float64Array(memory.buffer,samplesAt,count*3).slice();
  }
  function materialBrushStamp(position,normal,last,pressure,radius,finish=false){
    const positionAt=spriteAt,lastAt=positionAt+6*8,outputAt=lastAt+4*8;
    scratch(outputAt+7*8);
    const location=new Float64Array(memory.buffer,positionAt,6);
    location.set(position);
    if(normal)location.set(normal,3);
    new Float64Array(memory.buffer,lastAt,4).set([last?.[0]??NaN,last?.[1]??NaN,last?.[2]??NaN,last?.[6]??NaN]);
    if(!record_material_brush_stamp(positionAt,lastAt,pressure,radius,!normal,outputAt,finish))return null;
    const length=normal?6:2;
    return Array.from(new Float64Array(memory.buffer,outputAt,length+Number(!Number.isNaN(pressure))));
  }
  function thinBrushHistory(stamps,breaks){
    const count=stamps.length,pointsAt=spriteAt,ranksAt=pointsAt+count*24;
    const inputAt=ranksAt+count*16,indicesAt=inputAt+breaks.length*4,breaksAt=indicesAt+count*4;
    scratch(breaksAt+breaks.length*4);
    new Uint32Array(memory.buffer,inputAt,breaks.length).set(breaks);
    const points=new Float64Array(memory.buffer,pointsAt,count*3);
    for(let i=0;i<count;i++){
      const [u,v,pressure=1]=stamps[i];
      points.set([u,v,pressure],3*i);
    }
    const retained=simplify_uv_brush_history(count,pointsAt,ranksAt,inputAt,breaks.length,indicesAt,breaksAt);
    return {
      stamps:Array.from(new Uint32Array(memory.buffer,indicesAt,retained),index=>stamps[index]),
      breaks:Array.from(new Uint32Array(memory.buffer,breaksAt,breaks.length))
    };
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
  function vertexUpdate(from,format,vertices,matrix,bounds){
    const count=from.length/3,spanAt=spriteAt,matrixAt=spanAt+24,boundsAt=matrixAt+16*8,valuesAt=boundsAt+6*8;
    const indexAt=valuesAt+from.length*8;
    let mesh,meshAt=0,indicesAt=0;
    if(format&&count){
      const {array,normalized,stride,offset,bits}=format,width=array.BYTES_PER_ELEMENT;
      const tail=indexAt+(vertices?Math.ceil(count/2)*8:0);
      scratch(tail);
      if(vertices){
        indicesAt=indexAt;
        new Uint32Array(memory.buffer,indexAt,count).set(vertices);
      }
      if(viewport_vertex_span(indicesAt,count,spanAt)){
        const [start,rows]=new Uint32Array(memory.buffer,spanAt,2);
        const first=start*stride*width,length=rows*stride*width;
        if(first+length<=array.byteLength){
          mesh=new Uint8Array(array.buffer,array.byteOffset+first,length);
          meshAt=tail;
          scratch(meshAt+length).set(mesh,meshAt);
          new Int32Array(memory.buffer,spanAt,6).set([start,rows,stride,offset,bits,Number(normalized)]);
        }
      }
    }
    if(!matrix&&!mesh)return false;
    scratch(indexAt);
    if(matrix)new Float64Array(memory.buffer,matrixAt,16).set(matrix.elements);
    const geometry=new Float64Array(memory.buffer,boundsAt,6);
    if(bounds){bounds.min.toArray(geometry);bounds.max.toArray(geometry,3);}
    const values=new Float64Array(memory.buffer,valuesAt,from.length);
    values.set(from);
    if(mesh)transform_viewport_vertices(valuesAt,count,matrix?matrixAt:0,bounds?boundsAt:0,indicesAt,meshAt,spanAt);
    else transform_viewport_points(valuesAt,count,matrixAt,bounds?boundsAt:0);
    if(bounds){bounds.min.fromArray(geometry);bounds.max.fromArray(geometry,3);}
    if(mesh){mesh.set(new Uint8Array(memory.buffer,meshAt,mesh.length));return null;}
    return values;
  }
  function primitiveTopology(geometry,vertices,polygonIds){
    const topology={vertices};
    if(!polygonIds)return topology;
    const count=vertices.length,triangles=polygonIds.length,index=geometry.index;
    const sourceAt=spriteAt,polygonAt=sourceAt+count*4,indexAt=polygonAt+triangles*4;
    const arenaAt=indexAt+(index?triangles*3*4:0),recordsAt=arenaAt+(5+29*triangles)*4;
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
    const faceSpansAt=head+4+23*triangles;
    const faceOffsetsAt=head+4+28*triangles;
    topology.faceSpans=words.slice(faceSpansAt,faceSpansAt+faceCount*2);
    topology.faceTriangles=ordered;
    topology.faceBoundaries=boundaries;
    topology.faceOffsets=words.slice(faceOffsetsAt,faceOffsetsAt+faceCount+1);
    topology.faceCorners=corners;
    topology.edgeIndices=words.slice(wireAt,wireAt+wireCount);
    return topology;
  }
  function marquee(geometry,topology,operation,matrix,rect){
    const position=geometry.attributes.position,count=position.count,index=geometry.index;
    const edges=operation==='edge'?topology?.edgeIndices:null;
    const faceOffsets=operation==='face'?topology?.faceOffsets:null;
    const elements=edges??(faceOffsets?topology.faceCorners:operation==='vertex'?null:index?.array);
    const elementCount=elements?.length??0,offsetCount=faceOffsets?.length??0;
    const triangles=Math.floor((index?.count??count)/3);
    const hitCount=operation==='object'?1:operation==='vertex'?count:
      operation==='edge'?(edges?edges.length/2:triangles*3):faceOffsets?offsetCount-1:triangles;
    const format=modelAttributeFormat(position);
    const positionBytes=format?count*format.stride*format.array.BYTES_PER_ELEMENT:count*24;
    const matrixAt=spriteAt,rectAt=matrixAt+16*8,spanAt=rectAt+4*8,positionAt=spanAt+24;
    const projectedAt=positionAt+Math.ceil(positionBytes/4)*4,elementsAt=projectedAt+count*2*4;
    const offsetsAt=elementsAt+elementCount*4,hitsAt=offsetsAt+offsetCount*4;
    const path=rect.path??[],pathAt=Math.ceil((hitsAt+hitCount)/8)*8;
    const bytes=scratch(pathAt+path.length*8);
    new Float64Array(memory.buffer,matrixAt,16).set(matrix.elements);
    new Float64Array(memory.buffer,rectAt,4).set(rect.bounds??rect);
    if(path.length)new Float64Array(memory.buffer,pathAt,path.length).set(path);
    if(format){
      const {array,stride,offset,bits,normalized}=format;
      new Int32Array(memory.buffer,spanAt,6).set([0,count,stride,offset,bits,Number(normalized)]);
      bytes.set(new Uint8Array(array.buffer,array.byteOffset,positionBytes),positionAt);
    }else{
      const positions=new Float64Array(memory.buffer,positionAt,count*3);
      for(let i=0;i<count;i++){
        positions[i*3]=position.getX(i);
        positions[i*3+1]=position.getY(i);
        positions[i*3+2]=position.getZ(i);
      }
    }
    if(elements)new Uint32Array(memory.buffer,elementsAt,elementCount).set(elements);
    if(faceOffsets)new Uint32Array(memory.buffer,offsetsAt,offsetCount).set(faceOffsets);
    query_model_marquee(positionAt,count,format?spanAt:0,matrixAt,rectAt,marqueeMode[operation],Boolean(index),
      Boolean(edges||faceOffsets),elementsAt,elementCount,offsetsAt,offsetCount,projectedAt,hitsAt,hitCount,pathAt,path.length>>1,rect.rx??0,rect.ry??0);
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
      strip(first,rows,sourceWidth,sourceHeight,left,top){
        const pixelCount=sourceWidth*sourceHeight*4;
        const geometryAt=spriteAt+72,sourceAt=geometryAt+7*4,outputAt=sourceAt+pixelCount*4;
        const length=rows*(8+width*(half?8:16)),bytes=scratch(outputAt+length);
        return {
          pixels:new Float32Array(bytes.buffer,sourceAt,pixelCount),
          finish(){
            if(matrix)new Float64Array(bytes.buffer,spriteAt,9).set(matrix);
            new Uint32Array(bytes.buffer,geometryAt,7).set([width,first,rows,left,top,sourceWidth,sourceHeight]);
            write_exr_scanlines(sourceAt,geometryAt,matrix?spriteAt:0,half,transparent,outputAt);
            // Blob snapshots the strip before the shared WASM scratch is reused.
            return new Blob([bytes.subarray(outputAt,outputAt+length)]);
          },
        };
      }
    };
  }
  function pngStrip(width,rows,wide,left,count,opaque){
    const inputAt=spriteAt,length=count*rows*4;
    const lowAt=wide?inputAt+length:0,outputAt=inputAt+length*(wide?2:1);
    const end=outputAt+rows*(1+width*(wide?8:4)),bytes=scratch(end);
    return {
      high:bytes.subarray(inputAt,inputAt+length),
      low:wide?bytes.subarray(lowAt,lowAt+length):null,
      finish(){
        pack_render_png_window(inputAt,lowAt,width,rows,left,count,opaque,outputAt);
        // The compression stream may still reference the bytes after write resolves.
        return bytes.slice(outputAt,end);
      },
    };
  }
  function moveStrips(sprite,patch,x,y,left,top,sources,foreground,ordered,transfer,overlay=false,backdrop){
    const {width,height,data}=patch;
    if(!width||!height)return;
    // Keep browser pixels in their existing buffers. Only one strip and its
    // intersecting source samples are copied into the shared arena at a time.
    const stripRows=Math.min(64,height),capacity=width*stripRows*4;
    const patchAt=spriteAt+capacity,sourcesAt=patchAt+capacity;
    const blendCount=foreground.length+ordered.length,restorations=backdrop?.planes??[];
    const planes=[...sources,...restorations],orderAt=sourcesAt+planes.length*24;
    const recordCount=blendCount+restorations.length;
    const uniqueAt=orderAt+recordCount*4,planesAt=uniqueAt+planes.length*28;
    const restoreAt=planesAt+blendCount*28,arenaAt=planesAt+recordCount*28;
    scratch(arenaAt);
    const geometry=new Int32Array(memory.buffer,sourcesAt,planes.length*6);
    for(const [i,plane] of planes.entries())
      geometry.set([...plane.bounds,plane.clear?4:blendMode[plane.blend]??0,Number(Boolean(plane.underlay))],i*6);
    const indices=new Uint32Array(memory.buffer,orderAt,recordCount);
    let opaque=Boolean(backdrop?.checkOpaque);
    indices.set(foreground);indices.set(ordered,foreground.length);
    for(let i=0;i<restorations.length;i++)indices[blendCount+i]=sources.length+i;
    for(let row=0;row<height;row+=stripRows){
      const rows=Math.min(stripRows,height-row),line=top+row,first=row*width*4,length=rows*width*4;
      const pixels=plan_move_strip(sourcesAt,planes.length,orderAt,recordCount,uniqueAt,planesAt,left,line,width,rows);
      const bytes=buffer(arenaAt+pixels*4,transfer);
      const descriptors=new Uint32Array(memory.buffer,uniqueAt,planes.length*7);
      copyPixels(bytes,spriteAt,sprite.data,sprite.width,left-x,line-y,width,rows);
      if(backdrop){
        const {bytes:base,stride,origin:[baseX,baseY]}=backdrop;
        copyPixels(bytes,patchAt,base,stride,left-baseX,line-baseY,width,rows);
      }else bytes.set(data.subarray(first,first+length),patchAt);
      for(const [i,plane] of planes.entries()){
        const at=i*7,offset=descriptors[at],underlay=descriptors[at+1];
        const span=descriptors[at+4],sampleRows=descriptors[at+5];
        if(plane.clear||!span||!sampleRows)continue;
        const origin=plane.origin??plane.bounds;
        const sx=left+descriptors[at+2]-origin[0],sy=line+descriptors[at+3]-origin[1];
        copyPixels(bytes,arenaAt+offset*4,plane.bytes,plane.stride,sx,sy,span,sampleRows);
        if(plane.underlay)copyPixels(bytes,arenaAt+underlay*4,plane.underlay,plane.stride,sx,sy,span,sampleRows);
      }
      if(restorations.length)restore_move_backdrop(patchAt,width,rows,restoreAt,restorations.length,arenaAt,pixels);
      if(overlay){
        const [offset,underlay,bx,by,bw,bh]=descriptors;
        blend_overlay_band(spriteAt,patchAt,arenaAt+offset*4,arenaAt+underlay*4,width,rows,bx,by,bw,bh,linear,encoded);
      }else{
        blend_move_stack(spriteAt,patchAt,width,rows,planesAt,foreground.length,ordered.length,arenaAt,pixels,linear,encoded);
      }
      data.set(bytes.subarray(patchAt,patchAt+length),first);
      if(opaque)opaque=Boolean(move_strip_is_opaque(patchAt,width*rows));
    }
    return opaque;
  }
  function frontPlane({ink,window:[x,y,width,height=width],blend,underlay}){
    return {bytes:ink,bounds:[x,y,x+width,y+height],stride:width,blend,underlay};
  }
  function band(sprite,patch,x,y,left,top,plane,transfer,backdrop){
    return moveStrips(sprite,patch,x,y,left,top,[frontPlane(plane)],[0],[],transfer,true,backdrop);
  }
  function stack(sprite,patch,x,y,left,top,front,layers,transfer,backdrop){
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
    return moveStrips(sprite,patch,x,y,left,top,sources,foreground,ordered,transfer,false,backdrop);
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
  function brush(tile,edits,state,images,transfer,commit=false,clipToTile=false,progress){
    if(!compose_brush_tile||!rasterize_brush_coverage_v3||!edits.length)return;
    if(!extend_brush_coverage||edits.length!==1||commit)progress=null;
    const grid=4096,stride=tile.side??512,strokeBytes=88,specBytes=144;
    const settingsAt=spriteAt+32,filterAt=settingsAt+32,editsAt=filterAt+16;
    const strokesAt=editsAt+80*edits.length,specsAt=strokesAt+strokeBytes*edits.length;
    const samplesAt=specsAt+specBytes*edits.length;
    const prefix=progress?.previous;
    const first=prefix?prefix.count-1:0;
    const pointCount=edits.reduce((count,{stroke})=>count+stroke.stamps.length,0)-first;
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
      const count=stroke.stamps.length-first,pointsAt=samplesAt+32*sampleOffset;
      const flags=(stroke.erase?1:0)|(stroke.preserveAlpha?2:0)|(target==='mask'?4:0)|(shape?.tipAsset?8:0);
      const color=stroke.color?parseInt(stroke.color.slice(1),16):0xffffffff;
      new Uint32Array(memory.buffer,at+128,4).set([count,flags,color,0]);
      const points=new Float64Array(memory.buffer,pointsAt,4*count);
      let split=0;
      while(stroke.breaks?.[split]<first)split++;
      for(let j=first;j<stroke.stamps.length;j++){
        const [u,v,pressure=1]=stroke.stamps[j];
        const start=j===stroke.breaks?.[split];
        if(start)split++;
        const at=(j-first)*4;
        points[at]=u;points[at+1]=v;points[at+2]=pressure;points[at+3]=+start;
      }
      sampleOffset+=count;
      return pointsAt;
    });
    const maskEdit=edits.some(edit=>edit.target==='mask'),feather=maskEdit?state.layer.maskFeather??0:0;
    const status=plan_brush_tile(spriteAt,filterAt,specsAt,edits.length,samplesAt,pointCount,
      strokesAt,editsAt,linear,state.space?.startsWith('gray-'),Boolean(state.layer.alphaLocked),
      tile.x,tile.y,grid,stride,feather,commit,clipToTile,progress?.replay?.count??0);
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
    const cursorAt=reserve(32);
    const inputAt=reserve(Math.max(...sources.map(source=>source.bytes)));
    scratch(end);
    const offset=(y-tile.y)*stride+x-tile.x;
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
      const inputs=[spriteAt,strokesAt+strokeBytes*i,stampStarts[i],stroke.stamps.length-first,tipAt,tip?.w??0,tip?.h??0,packedTip,
        textureAt,textureWidth,textureHeight,cropped?x:0,cropped?y:0,amountsAt+i*area*4];
      if(!progress){rasterize_brush_coverage_v3(...inputs);continue;}
      const cursor=new Float64Array(memory.buffer,cursorAt,4);
      const amounts=new Float32Array(memory.buffer,amountsAt,area);
      cursor.set(prefix?.cursor??[0,0,0,0]);
      if(prefix)for(let row=0;row<h;row++){
        const start=offset+row*stride;
        amounts.set(prefix.coverage.subarray(start,start+w),row*w);
      }
      if(!extend_brush_coverage(...inputs,cursorAt)){
        progress.previous=null;
        return brush(tile,edits,state,images,transfer,commit,clipToTile,progress);
      }
      const coverage=prefix?.coverage??new Float32Array(stride*stride);
      for(let row=0;row<h;row++)coverage.set(amounts.subarray(row*w,(row+1)*w),offset+row*stride);
      // A change to spacing's safety floor also changes earlier stamps.
      progress.coversTail=status===3&&cursor[3]===progress.replay?.cursor[3];
      progress.next={coverage,cursor:cursor.slice(),count:stroke.stamps.length};
    }
    const packed=locations.map((at,i)=>at?new Float32Array(memory.buffer,at,area*lanes[i]):null);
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
  return {band,stack,paintedRegion,brush,brushInput,materialBrushSegment,materialBrushStamp,thinBrushHistory,
    brushTileOrigin,decodeBrushImage,decodeBrushTile,
    exr,pngStrip,marquee,primitiveTopology,vertexUpdate};
}

let loading,composite;
export function prepareMoveKernel(){
  return loading??=(async()=>{
    const url=new URL('./image-move-kernel.wasm',import.meta.url);
    const {instance}=url.protocol==='file:'
      ? await WebAssembly.instantiate(await (await import('node:fs/promises')).readFile(url))
      : await WebAssembly.instantiateStreaming(fetch(url));
    composite=bindMoveKernel(instance.exports);
  })().catch(error=>console.warn('无法加载移动预览内核',error));
}

export function blendOverlayBand(...inputs){
  return composite.band(...inputs);
}

export function blendMoveStack(...inputs){return composite.stack(...inputs);}
export function movePaintedBounds(source,stride,x,y,bounds){return composite.paintedRegion(source,stride,x,y,bounds);}
export function moveHasPaintedPixels(source,stride,x,y,bounds){return composite.paintedRegion(source,stride,x,y,bounds,true);}
export function moveKernelReady(){return Boolean(composite);}
export function compositeBrushTile(...inputs){return composite?.brush(...inputs);}
export function recordBrushInput(...inputs){
  if(!composite)throw Error('无法加载笔触采样内核');
  return composite.brushInput(...inputs);
}
export function sampleMaterialBrushSegment(...inputs){return composite.materialBrushSegment(...inputs);}
export function recordMaterialBrushStamp(...inputs){return composite.materialBrushStamp(...inputs);}
export function thinBrushHistory(...inputs){return composite.thinBrushHistory(...inputs);}
export function brushTileOrigin(...inputs){return composite.brushTileOrigin(...inputs);}
export function decodeBrushImage(...inputs){return composite?.decodeBrushImage(...inputs);}
export function decodeBrushTile(...inputs){return composite?.decodeBrushTile(...inputs);}
export function transformViewportVertices(...inputs){
  if(!composite)throw Error('无法加载顶点变换计算');
  return composite.vertexUpdate(...inputs);
}
export function writeViewportVertices(positions,format,vertices){
  return composite?.vertexUpdate(positions,format,vertices)===null;
}
export function buildPrimitiveTopology(...inputs){return composite?.primitiveTopology(...inputs);}
export function queryModelMarquee(...inputs){return composite.marquee(...inputs);}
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
