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
