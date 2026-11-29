const wasmURL=new URL('./uv-selection-kernel.wasm',import.meta.url);
let kernel,loadError;
try{
  const {instance}=wasmURL.protocol==='file:'
    ? await WebAssembly.instantiate(await (await import('node:fs/promises')).readFile(wasmURL))
    : await WebAssembly.instantiateStreaming(fetch(wasmURL));
  kernel=instance.exports;
}catch(error){loadError=error;}
const encoder=new TextEncoder(),decoder=new TextDecoder();

function editSelection(request){
  if(!kernel)throw Error('无法加载选区运算内核',{cause:loadError});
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
  let left=1,top=1,right=0,bottom=0;
  for(const [x,y] of points){
    left=Math.min(left,x);top=Math.min(top,y);
    right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return [left,top,right,bottom];
}

export function selectionContours(selection){
  return selection?.regions?.flat()||(selection?.polygon?[selection.polygon]:[]);
}

export function insideSelectionOutline({path,size},[u,v]){
  const x=u*size,y=v*size;
  let inside=false;
  for(const [,col,top,bottom] of path.matchAll(/M(\d+) (\d+)V(\d+)/g)){
    if(+col>x&&+top<=y&&y<+bottom)inside=!inside;
  }
  return inside;
}

export function combineUVSelections(previous,next,mode){
  if(mode==='replace'||!previous&&mode==='add')return next;
  if(!previous)return null;
  return editSelection({operation:mode,previous,next});
}

export function offsetUVSelection(selection,[dx,dy]){
  const translate=ring=>ring.map(([x,y])=>[Math.max(0,Math.min(1,x+dx)),Math.max(0,Math.min(1,y+dy))]);
  return {rect:selection.rect.map((n,i)=>Math.max(0,Math.min(1,n+(i%2?dy:dx)))),
    ...(selection.polygon?{polygon:translate(selection.polygon)}:{}),
    ...(selection.regions?{regions:selection.regions.map(polygon=>polygon.map(translate))}:{}),
    ...(selection.feather?{feather:selection.feather}:{})};
}

export function transformUVSelection(shape,transform){
  return editSelection({operation:'transform',shape,transform});
}
