// One worker per high-depth edit. Only one compressed layer is staged in
// WASM at a time. The caller sequences messages and owns cancellation.
self.onmessage=async({data:{blob,side,opacity,mask}})=>{
  try{
    const {encoder:codec}=await import('./texture-codec.mjs');
    if(blob){
      const ptr=codec.paint16_file(blob.size+(mask?.size||0));
      if(!ptr)throw Error('16 位瓦片超出编码容量');
      new Uint8Array(codec.memory.buffer,ptr,blob.size).set(new Uint8Array(await blob.arrayBuffer()));
      if(mask)new Uint8Array(codec.memory.buffer,ptr+blob.size,mask.size).set(new Uint8Array(await mask.arrayBuffer()));
      if(side?!codec.paint16_load(side):!codec.paint16_stroke(opacity,mask?blob.size:0))
        throw Error(side?'无法读取 16 位瓦片底图':'无法合成瓦片笔触');
      self.postMessage({});
    }else{
      const ptr=codec.paint16_finish(),size=codec.paint16_size();
      if(!ptr||!size)throw Error('无法写入 16 位瓦片');
      self.postMessage({file:new Blob([new Uint8Array(codec.memory.buffer,ptr,size)],{type:'image/png'})});
    }
  }catch(error){self.postMessage({error:error.message});}
};
