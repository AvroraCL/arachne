import {readFileSync} from 'node:fs';

let kernel;
const pointBytes=2*Float64Array.BYTES_PER_ELEMENT;
const anchorBytes=3*pointBytes;

export function encodePenPathVertices({anchors,closed}){
  if(!kernel){
    const module=new WebAssembly.Module(readFileSync(new URL('./public/image-move-kernel.wasm',import.meta.url)));
    kernel=new WebAssembly.Instance(module).exports;
  }
  // This instance serves only the Node worker bridge. The browser compositor
  // has its own memory arena for canvas pixels.
  const {memory,flatten_pen_path_v1:flatten}=kernel;
  const input=Math.ceil(Number(kernel.__heap_base.value)/8)*8;
  const output=input+anchors.length*anchorBytes;
  const ensure=capacity=>{
    const grow=Math.ceil((output+capacity*pointBytes-memory.buffer.byteLength)/65536);
    if(grow>0)memory.grow(grow);
  };
  const capacity=Math.max(128,anchors.length*16);
  ensure(capacity);
  const packed=new DataView(memory.buffer,input,anchors.length*anchorBytes);
  for(const [i,{point,incoming,outgoing}] of anchors.entries()){
    const start=i*anchorBytes;
    packed.setFloat64(start,point[0],true);
    packed.setFloat64(start+8,point[1],true);
    packed.setFloat64(start+16,incoming?.[0]??0,true);
    packed.setFloat64(start+24,incoming?.[1]??0,true);
    packed.setFloat64(start+32,outgoing?.[0]??0,true);
    packed.setFloat64(start+40,outgoing?.[1]??0,true);
  }
  const used=flatten(input,anchors.length,closed,output,capacity);
  if(used>capacity){
    ensure(used);
    flatten(input,anchors.length,closed,output,used);
  }
  return Buffer.from(memory.buffer,output,used*pointBytes).toString('base64');
}
