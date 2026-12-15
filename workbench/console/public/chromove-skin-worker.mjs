// War Thunder material packing adapted from HAREKAZE-467/Chromove, GPL-3.0-only.
import {gameArchive} from './chromove-wt-archive.mjs';
import {readMaterialBands,pbrStride} from './material-frame.mjs';

async function exportPlan({id,revision,plan,size,flip}){
  const zip=gameArchive(plan);
  const binary=await fetch('/chromove-dds.wasm');
  if(!binary.ok)throw Error('无法载入 DDS 编码器');
  const {instance:{exports:encoder}}=await WebAssembly.instantiate(await binary.arrayBuffer());
  for(const {slot,files} of plan.groups){
    postMessage({status:'合成 '+slot+'  '+size+' px'});
    const res=await fetch('/api/projects/'+id+'/paint/live',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision,textureSet:slot,tileBase:true,resolution:size,format:'pbr8'})});
    if(res.status===204)throw Error('工程已变化，请重新打开');
    if(!res.ok)throw Error((await res.json()).error||'读取贴图失败');
    const input=encoder.begin(size,files.length===2,flip);
    if(!input)throw Error('不支持此尺寸');
    await readMaterialBands(res.body,size,pbrStride,(bytes,top)=>{
      new Uint8Array(encoder.memory.buffer,input,bytes.length).set(bytes);
      if(!encoder.push(top))throw Error('DDS 通道校验失败');
    });
    for(const [i,file] of files.entries()){
      postMessage({status:'校验并压缩 '+file});
      const ptr=encoder.finish(i);
      if(!ptr)throw Error('DDS 回读失败 '+file);
      await zip.add(file,new Uint8Array(encoder.memory.buffer,ptr,encoder.byte_len()));
    }
  }
  postMessage({status:'核对 BLK 引用和压缩包'});
  return zip.finish();
}
self.onmessage=async e=>{
  try{postMessage({file:await exportPlan(e.data)});}
  catch(error){postMessage({error:error.message});}
};
