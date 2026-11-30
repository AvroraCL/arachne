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

function warpBuffer(warp,count){
  const kind=warp.mode==='smooth'?2:warp.mode==='mesh'?1:0;
  const u=kind===2?warp.u:[],v=kind===2?warp.v:[];
  const points=kind===2?u.length*v.length:kind===1?9:4;
  if(warp.points.length!==points||(kind===2&&(u.length<2||v.length<2)))throw Error('变形控制点尺寸无效');
  const offset=u.length+v.length+points*2;
  const buffer=coordinates(offset+count*2);
  buffer.set(u);buffer.set(v,u.length);
  let at=u.length+v.length;
  for(const [x,y] of warp.points){buffer[at++]=x;buffer[at++]=y;}
  return {buffer,offset,kind,nu:u.length,nv:v.length};
}

export function validateWarpGeometry(warp){
  const {kind,nu,nv}=warpBuffer(warp,0);
  return !!kernel.validate_image_warp(coordinatePointer,kind,nu,nv);
}

export function sampleWarpGeometry(warp,points,inverse,allowOutside){
  const {buffer,offset,kind,nu,nv}=warpBuffer(warp,points.length);
  let at=offset;
  for(const [x,y] of points){buffer[at++]=x;buffer[at++]=y;}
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
