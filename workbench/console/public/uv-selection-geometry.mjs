const wasmURL=new URL('./uv-selection-kernel.wasm',import.meta.url);
let kernel,loadError;
try{
  const {instance}=wasmURL.protocol==='file:'
    ? await WebAssembly.instantiate(await (await import('node:fs/promises')).readFile(wasmURL))
    : await WebAssembly.instantiateStreaming(fetch(wasmURL));
  kernel=instance.exports;
}catch(error){loadError=error;}
const encoder=new TextEncoder(),decoder=new TextDecoder();

function requireKernel(){
  if(!kernel)throw Error('无法加载选区运算内核',{cause:loadError});
}

let coordinatePointer=0,coordinateCapacity=0;
function coordinates(length){
  requireKernel();
  if(length>coordinateCapacity){
    if(coordinatePointer)kernel.release_coordinates(coordinatePointer,coordinateCapacity);
    coordinateCapacity=Math.max(length,coordinateCapacity*2);
    coordinatePointer=kernel.allocate_coordinates(coordinateCapacity);
  }
  return new Float64Array(kernel.memory.buffer,coordinatePointer,length);
}

function writePairs(data,offset,points){
  for(const [x,y] of points){data[offset++]=x;data[offset++]=y;}
  return offset;
}

function readPairs(data,offset,count){
  return Array.from({length:count},(_,i)=>[data[offset+2*i],data[offset+2*i+1]]);
}

function warpDescriptor(warp){
  if(!warp)return {kind:3,u:[],v:[],points:[],length:0};
  const kind=warp.mode==='smooth'?2:warp.mode==='mesh'?1:0;
  const u=kind===2?warp.u:[],v=kind===2?warp.v:[];
  const points=kind===2?u.length*v.length:kind===1?9:4;
  if(warp.points.length!==points||(kind===2&&(u.length<2||v.length<2)))throw Error('变形控制点尺寸无效');
  return {kind,u,v,points:warp.points,length:u.length+v.length+points*2};
}

function writeWarp(buffer,offset,{u,v,points}){
  buffer.set(u,offset);buffer.set(v,offset+u.length);
  return writePairs(buffer,offset+u.length+v.length,points);
}

function warpBuffer(warp,count){
  const geometry=warpDescriptor(warp),offset=geometry.length;
  const buffer=coordinates(offset+count*2);
  writeWarp(buffer,0,geometry);
  return {buffer,offset,kind:geometry.kind,nu:geometry.u.length,nv:geometry.v.length};
}

export function validateWarpGeometry(warp){
  const {kind,nu,nv}=warpBuffer(warp,0);
  return !!kernel.validate_image_warp(coordinatePointer,kind,nu,nv);
}

export function sampleWarpGeometry(warp,points,inverse,allowOutside){
  const {buffer,offset,kind,nu,nv}=warpBuffer(warp,points.length);
  writePairs(buffer,offset,points);
  kernel.sample_image_warp(coordinatePointer,kind,nu,nv,points.length,inverse,allowOutside);
  return points.map(([x,y],i)=>{
    const at=offset+2*i, u=buffer[at],v=buffer[at+1];
    if(!Number.isNaN(u)||!Number.isNaN(v))return [u,v];
    if(inverse&&!allowOutside||kind===2||!inverse&&!allowOutside&&
       (x< -1e-9||x>1+1e-9||y< -1e-9||y>1+1e-9))return null;
    return undefined;
  });
}

export function warpCssTransform(corners,width,height){
  const data=coordinates(16);
  for(let i=0;i<corners.length;i++)data.set(corners[i],i*2);
  kernel.image_quad_css_transform(coordinatePointer,width,height);
  return Array.from(data);
}

export function imagePlacementGeometry({width,height},{x,y,scale,stretch,rotation}){
  const data=coordinates(12);
  kernel.prepare_image_placement(coordinatePointer,width,height,scale,stretch[0],stretch[1],rotation,x,y);
  const placement=data.slice(0,6),matrix=Array.from(data.subarray(6));
  const map=(points,inverse)=>{
    const buffer=coordinates(6+points.length*2);
    buffer.set(placement);
    writePairs(buffer,6,points);
    kernel.place_image_points(coordinatePointer,points.length,inverse);
    return readPairs(buffer,6,points.length);
  };
  return {matrix,toCanvas:point=>map([point],false)[0],toLayer:point=>map([point],true)[0],
    toCanvasPoints:points=>map(points,false)};
}

export function transformImageSpaceGeometry(space,{pivot,offset,scale,angle}){
  const [sx,sy]=Array.isArray(scale)?scale:[scale,scale];
  const data=coordinates(6);
  data.set(space);
  kernel.transform_image_space(coordinatePointer,pivot[0],pivot[1],offset[0],offset[1],sx,sy,angle);
  return Array.from(data);
}

export function mapImageSpaceGeometry(points,from,to){
  const data=coordinates(12+2*points.length);
  data.set(from);data.set(to,6);
  writePairs(data,12,points);
  kernel.map_image_space_points(coordinatePointer,points.length);
  return readPairs(data,12,points.length);
}

export function mapMaskWarpGeometry(points,current,authored,steps,inverse){
  if(!steps.length)return mapImageSpaceGeometry(points,inverse?current:authored,inverse?authored:current);
  const history=steps.map(({space,placement,from,to})=>
    ({space,placement,warps:[warpDescriptor(from),warpDescriptor(to)]}));
  if(inverse)history.reverse();
  const length=12+history.reduce((n,{warps})=>n+18+warps[0].length+warps[1].length,0);
  const data=coordinates(length+2*points.length);
  data.set(current);data.set(authored,6);
  let offset=12;
  for(const {space,placement,warps} of history){
    data.set(space,offset);data.set(placement,offset+6);
    offset+=12;
    for(const warp of warps){
      data[offset++]=warp.kind;data[offset++]=warp.u.length;data[offset++]=warp.v.length;
      offset=writeWarp(data,offset,warp);
    }
  }
  writePairs(data,length,points);
  kernel.map_image_mask_points(coordinatePointer,length,history.length,points.length,inverse);
  return readPairs(data,length,points.length);
}

export function dragWarpGeometry(warp,index,[x,y]){
  const points=warp.points,mode=warp.mode==='skew'?1:warp.mode==='perspective'?2:0;
  const data=coordinates(2*points.length);
  writePairs(data,0,points);
  if(!kernel.drag_image_warp_control(coordinatePointer,points.length,mode,index,x,y))throw Error('变形控制点无效');
  return readPairs(data,0,points.length);
}

export function unionLayoutBounds(entries,pairs=false){
  if(!entries.length)return null;
  const stride=pairs?2:4;
  const data=coordinates(4+stride*entries.length);
  for(let i=0;i<entries.length;i++)data.set(entries[i],4+stride*i);
  kernel.union_image_layout_bounds(coordinatePointer,entries.length,pairs);
  return Array.from(data.subarray(0,4));
}

export function layoutBoundsCenter(bounds){
  const data=coordinates(4);
  data.set(bounds);
  kernel.center_image_layout_bounds(coordinatePointer);
  return [data[0],data[1]];
}

export function mapLayoutPoints(points,{pivot,offset,scale,angle}){
  if(!points.length)return [];
  const data=coordinates(2*points.length);
  writePairs(data,0,points);
  kernel.transform_image_layout_points(coordinatePointer,points.length,...pivot,...offset,scale,angle);
  return readPairs(data,0,points.length);
}

export function mapLayoutLayers(layers,{pivot,offset,scale,angle}){
  if(!layers.length)return [];
  const data=coordinates(4*layers.length);
  for(let i=0;i<layers.length;i++){
    const {x,y,scale,rotation}=layers[i];
    data.set([x,y,scale,rotation],i*4);
  }
  kernel.transform_image_layout_layers(coordinatePointer,layers.length,...pivot,...offset,scale,angle);
  return Array.from({length:layers.length},(_,i)=>Array.from(data.subarray(i*4,i*4+4)));
}

export function mapLayoutBounds(bounds,{pivot,offset,scale,angle}){
  const data=coordinates(4);
  data.set(bounds);
  kernel.transform_image_layout_bounds(coordinatePointer,...pivot,...offset,scale,angle);
  return Array.from(data);
}

export function mapLayoutClip(bounds,space){
  const data=coordinates(10);
  data.set(bounds);data.set(space,4);
  kernel.map_image_layout_clip(coordinatePointer);
  return Array.from(data.subarray(0,4));
}

export function arrangeLayoutBounds(items,axis,mode){
  const count=items.length;
  if(!count||mode===3&&count<2)return [];
  const length=5*count,data=coordinates(length);
  for(let i=0;i<count;i++)data.set(items[i].bounds,count+4*i);
  kernel.arrange_image_layout(coordinatePointer,count,axis,mode);
  // Sorting can grow WASM memory, so reacquire the view before reading offsets.
  return Array.from(coordinates(length).subarray(0,count));
}

export function snapLayoutAxis(bounds,guides,nearby,axis,limit){
  const data=coordinates(7+guides.length+4*nearby.length);
  data.set(bounds,2);data[6]=limit;data.set(guides,7);
  for(let i=0;i<nearby.length;i++)data.set(nearby[i],7+guides.length+4*i);
  kernel.snap_image_layout_axis(coordinatePointer,guides.length,nearby.length,axis);
  return Number.isNaN(data[0])?null:[data[0],data[1]];
}

function editSelection(request){
  requireKernel();
  const input=encoder.encode(JSON.stringify(request));
  const pointer=kernel.allocate(input.length);
  let output=0,length=0;
  try{
    new Uint8Array(kernel.memory.buffer,pointer,input.length).set(input);
    const packed=kernel.edit_selection(pointer,input.length);
    output=Number(packed&0xffffffffn);
    length=Number(packed>>32n);
    const result=JSON.parse(decoder.decode(new Uint8Array(kernel.memory.buffer,output,length)));
    if(result?.error)throw Error(result.error);
    return result;
  }finally{
    if(output)kernel.release(output,length);
    kernel.release(pointer,input.length);
  }
}

export const uvSelectionModes=Object.freeze(['replace','add','subtract','intersect']);
export const canvasUVRect=Object.freeze([0,0,1,1]);
export const uvCorners=([left,top,right,bottom])=>[[left,top],[right,top],[right,bottom],[left,bottom]];

export function uvBounds(points){
  const data=coordinates(4+2*points.length);
  let index=4;
  for(const [x,y] of points){data[index++]=x;data[index++]=y;}
  kernel.selection_bounds(coordinatePointer,points.length);
  return [data[0],data[1],data[2],data[3]];
}

export function selectionDragDelta(rect,dx,dy,snapPixels){
  const data=coordinates(4);
  data.set(rect);
  kernel.selection_drag_delta(coordinatePointer,dx,dy,snapPixels);
  return [data[0],data[1]];
}

export function marqueeGeometry(start,cursor,offset,centered,square){
  const data=coordinates(6);
  data.set(start);data.set(offset,2);
  kernel.selection_marquee(coordinatePointer,cursor[0],cursor[1],centered,square);
  return {end:[data[0],data[1]],rect:[data[2],data[3],data[4],data[5]]};
}

export function selectionContours(selection){
  return selection?.regions?.flat()||(selection?.polygon?[selection.polygon]:[]);
}

export function insideSelectionOutline({path,size},[u,v]){
  requireKernel();
  const pointer=kernel.allocate(path.length);
  try{
    // Server-generated marching ants use ASCII commands and decimal coordinates.
    const data=new Uint8Array(kernel.memory.buffer,pointer,path.length);
    const {written}=encoder.encodeInto(path,data);
    return !!kernel.hit_selection_outline(pointer,written,u*size,v*size);
  }finally{kernel.release(pointer,path.length);}
}

export function combineUVSelections(previous,next,mode){
  if(mode==='replace'||!previous&&mode==='add')return next;
  if(!previous)return null;
  return editSelection({operation:mode,previous,next});
}

export function offsetUVSelection(selection,[dx,dy]){
  const {rect,polygon,regions,feather}=selection;
  const rings=regions?.flat()??[];
  if(polygon)rings.push(polygon);
  const count=2+rings.reduce((sum,ring)=>sum+ring.length,0);
  const data=coordinates(count*2);
  data.set(rect);
  let index=4;
  for(const ring of rings)for(const [x,y] of ring){data[index++]=x;data[index++]=y;}
  kernel.translate_selection(coordinatePointer,count,dx,dy);
  index=4;
  const unpack=ring=>ring.map(()=>[data[index++],data[index++]]);
  return {rect:[data[0],data[1],data[2],data[3]],
    ...(regions?{regions:regions.map(region=>region.map(unpack))}:{}),
    ...(polygon?{polygon:unpack(polygon)}:{}),...(feather?{feather}:{})};
}

export function transformUVSelection(shape,transform){
  return editSelection({operation:'transform',shape,transform});
}
