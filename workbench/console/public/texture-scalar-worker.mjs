// One worker per high-depth edit. Only one compressed layer is staged in
// WASM at a time. The caller sequences messages and owns cancellation.
async function stage(memory,ptr,blob){
  const target=new Uint8Array(memory.buffer,ptr,blob.size);
  // A second full RGBA16 mask copy can cost another 512 MiB at 8K.
  const reader=blob.stream().getReader();
  let offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      target.set(value,offset);
      offset+=value.length;
    }
  }finally{reader.releaseLock();}
  if(offset!==blob.size)throw Error('瓦片数据不完整');
}
self.onmessage=async({data:{blob,side,opacity,mask}})=>{
  try{
    const {encoder:codec}=await import('./texture-codec.mjs');
    if(blob){
      const bytes=blob.size+(mask?.size||0);
      const ptr=bytes<2**31&&codec.paint16_file(bytes);
      if(!ptr)throw Error('16 位瓦片超出编码容量');
      await stage(codec.memory,ptr,blob);
      if(mask)await stage(codec.memory,ptr+blob.size,mask);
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
