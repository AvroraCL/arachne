// War Thunder material packing adapted from HAREKAZE-467/Chromove, GPL-3.0-only.
import {gameArchive} from './chromove-wt-archive.mjs';
import {checkSupplement} from './chromove-wt-plan.mjs';
import {readMaterialBands,pbrStride} from './material-frame.mjs';

async function exportPlan({id,revision,plan,size,flip,wtSource,bc3,alpha,protections=[],checkOnly=false}){
  const zip=gameArchive(plan);
  for(const {file} of plan.supplements){
    checkSupplement(new Uint8Array(await file.slice(0,148).arrayBuffer()),file.size);
  }
  const binary=await fetch('/chromove-dds.wasm');
  if(!binary.ok)throw Error('无法载入 DDS 编码器');
  const {instance:{exports:encoder}}=await WebAssembly.instantiate(await binary.arrayBuffer());
  let original;
  if(protections.length){
    postMessage({status:'核对原始模型和保护范围'});
    const {loadOriginalModel}=await import('./wt-original-source.mjs');
    original=await loadOriginalModel(id,protections[0].model);
  }
  for(const {slot,files} of plan.groups){
    const rule=protections.find(r=>r.slot===slot);
    if(rule&&original.model!==rule.model)throw Error('原图保护模型不匹配');
    const region=rule&&original.prepare(encoder,slot,rule.objects,size,files.length===2);
    if(checkOnly)continue;
    postMessage({status:'合成 '+slot+'  '+size+' px'});
    const res=await fetch('/api/projects/'+id+'/paint/live',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision,textureSet:slot,tileBase:true,resolution:size,format:'pbr8'})});
    if(res.status===204)throw Error('工程已变化，请重新打开');
    if(!res.ok)throw Error((await res.json()).error||'读取贴图失败');
    const input=encoder.begin_skin(size,files.length===2,flip,wtSource,bc3,alpha);
    if(!input)throw Error('不支持此尺寸');
    const rgb=bc3&&!region?new Uint8Array(size*size*3):null;
    await readMaterialBands(res.body,size,pbrStride,(bytes,top)=>{
      if(rgb)for(let i=0,j=top*size*3;i<bytes.length;i+=pbrStride){
        rgb[j++]=bytes[i];rgb[j++]=bytes[i+1];rgb[j++]=bytes[i+2];
      }
      new Uint8Array(encoder.memory.buffer,input,bytes.length).set(bytes);
      if(!encoder.push(top))throw Error('DDS 通道校验失败');
    });
    if(region){
      postMessage({status:'还原 '+rule.name+' · '+region.pixels+' 像素'});
      region.restore();
    }
    for(const [i,file] of files.entries()){
      postMessage({status:'校验并压缩 '+file});
      const ptr=encoder.finish(i);
      if(!ptr)throw Error('DDS 回读失败 '+file);
      const bytes=new Uint8Array(encoder.memory.buffer,ptr,encoder.byte_len());
      checkSupplement(bytes);
      const reference=i===0&&!!rgb;
      const query=new URLSearchParams({slot,revision,size,bc3,color:i===0,reference});
      const check=await fetch('/api/projects/'+id+'/delivery/dds?'+query,{method:'POST',
        headers:{'Content-Type':'application/octet-stream','X-Arachne-Panel':'wt-skin'},
        body:reference?new Blob([rgb,bytes]):bytes});
      if(!check.ok)throw Error((await check.json()).error||'DDS 回读失败');
      postMessage({inspection:{file,...await check.json()}});
      await zip.add(file,bytes);
    }
  }
  for(const {file,to} of plan.supplements){
    await zip.add(to,new Uint8Array(await file.arrayBuffer()));
  }
  if(checkOnly)return null;
  postMessage({status:'核对 BLK 引用和压缩包'});
  return zip.finish();
}
self.onmessage=async e=>{
  try{postMessage({file:await exportPlan(e.data)});}
  catch(error){postMessage({error:error.message});}
};
