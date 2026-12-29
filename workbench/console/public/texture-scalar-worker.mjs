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
function sendFile(codec,ptr){
  const size=codec.paint16_size();
  if(!ptr||!size)throw Error('无法写入 16 位瓦片');
  self.postMessage({file:new Blob([new Uint8Array(codec.memory.buffer,ptr,size)],{type:'image/png'})});
}
self.onmessage=async({data:{blob,side,rgb,srgb,opacity,mask,origin,maskSide,overlaySide,repairSide,smear,donor,donorSide,repairFinish,editMask,split,reveal}})=>{
  try{
    const {encoder:codec}=await import('./texture-codec.mjs');
    if(repairFinish)return sendFile(codec,codec.paint16_repair_finish());
    if(blob){
      const bytes=blob.size+(mask?.size||0);
      const ptr=bytes<2**31&&codec.paint16_file(bytes);
      if(!ptr)throw Error('16 位瓦片超出编码容量');
      await stage(codec.memory,ptr,blob);
      if(editMask){
        switch(codec.paint16_edit_mask(editMask,split,reveal)){
          case 1:return self.postMessage({file:false});
          case 2:return self.postMessage({file:null});
          case 3:return sendFile(codec,codec.paint16_mask_bytes());
          default:throw Error('无法修改笔触蒙版，请检查瓦片尺寸和原蒙版');
        }
      }
      if(repairSide||donor){
        const next=repairSide?codec.paint16_repair_begin(repairSide,smear,rgb):codec.paint16_repair_read(donor,donorSide);
        if(next<0)throw Error(donor?'无法读取取样瓦片 '+donor:'瓦片取样数据无效');
        self.postMessage({next});
        return;
      }
      if(maskSide||overlaySide){
        const image=maskSide?codec.paint16_fit_mask(maskSide):codec.paint16_fit_overlay(overlaySide,rgb);
        if(!image)throw Error('无法适配'+(maskSide?'蒙版':'笔触')+'，请使用不超过 8192 像素的单帧 16 位 PNG');
        return sendFile(codec,image);
      }
      if(origin){
        if(side||mask||opacity!==100||!codec.paint16_patch(...origin))throw Error('无法合成局部瓦片笔触');
        self.postMessage({});
        return;
      }
      if(mask)await stage(codec.memory,ptr+blob.size,mask);
      const ok=side?(rgb?codec.paint16_load_rgb(side,srgb):codec.paint16_load(side)):codec.paint16_stroke(opacity,mask?blob.size:0);
      if(!ok)
        throw Error(side?'无法读取 16 位瓦片底图':'无法合成瓦片笔触');
      self.postMessage({});
    }else sendFile(codec,codec.paint16_finish());
  }catch(error){self.postMessage({error:error.message});}
};
