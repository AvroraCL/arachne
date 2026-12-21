// War Thunder material packing adapted from HAREKAZE-467/Chromove, GPL-3.0-only.
import {checkSupplement} from './chromove-wt-plan.mjs';
import {readMaterialBands,pbrStride} from './material-frame.mjs';

async function exportPlan({id,revision,plan,size,flip,wtSource,bc3,alpha,protections=[],padding=false,checkOnly=false}){
  // Register onmessage synchronously. The archive module awaits WASM
  // compilation, so load it only after receiving the first export request.
  const {gameArchive,encoder}=await import('./chromove-wt-archive.mjs');
  const zip=gameArchive(plan);
  for(const {file} of plan.supplements){
    checkSupplement(new Uint8Array(await file.slice(0,148).arrayBuffer()),file.size);
  }
  let original,prepareOriginal,pad;
  if(protections.length||padding){
    postMessage({status:'核对原始模型和保护范围'});
    const {originalBuffer,originalRegions,rasterUV}=await import('./wt-glb-source.mjs');
    original=await originalBuffer(id,protections[0]?.model);
    const regions=originalRegions(original.buffer);
    if(protections.length)prepareOriginal=(await import('./wt-original-source.mjs')).prepareOriginal(regions);
    pad=(slot,size,material)=>{
      const {mask,check}=rasterUV(encoder,regions.padding(slot,material),size);
      check(checkOnly?mask.includes(1):encoder.pad_uv_edges(material),slot+' 的 UV 扩边失败，请核对模型和尺寸');
    };
  }
  for(const {slot,files,targets} of plan.groups){
    const dims=targets??files.map(()=>[size,size]);
    const side=[512,2048,4096].find(n=>n>=Math.max(...dims.flat()));
    if(!side)throw Error('无法确认贴图尺寸');
    const rule=protections.find(r=>r.slot===slot);
    if(rule&&original.model!==rule.model)throw Error('原图保护模型不匹配');
    const prepare=target=>prepareOriginal(encoder,slot,rule.objects,target,files.length===2);
    if(checkOnly){
      if(rule)for(const target of dims)prepare(target);
      if(padding)for(const i of files.keys())pad(slot,dims[i],i!==0);
      continue;
    }
    postMessage({status:'合成 '+slot+'  '+dims.slice(0,files.length).map(d=>d.join(' × ')).join(' / ')});
    const res=await fetch('/api/projects/'+id+'/paint/live',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision,textureSet:slot,tileBase:true,resolution:side,format:'pbr8'})});
    if(res.status===204)throw Error('工程已变化，请重新打开');
    if(!res.ok)throw Error((await res.json()).error||'读取贴图失败');
    const input=encoder.begin_skin(side,files.length===2,flip,wtSource,bc3,alpha);
    if(!input)throw Error('不支持此尺寸');
    await readMaterialBands(res.body,side,pbrStride,(bytes,top)=>{
      new Uint8Array(encoder.memory.buffer,input,bytes.length).set(bytes);
      if(!encoder.push(top))throw Error('DDS 通道校验失败');
    });
    let rgb,region;
    for(const i of files.keys()){
      const [width,height]=dims[i];
      const ptr=encoder.resize_plane(i,width,height);
      if(!ptr)throw Error('无法按原图比例生成 DDS');
      if(rule){
        if(!region||padding||width!==dims[0][0]||height!==dims[0][1])region=prepare(dims[i]);
        postMessage({status:'还原 '+rule.name+' · '+region.pixels+' 像素'});
        region.restore(i!==0);
      }
      if(padding){
        postMessage({status:'UV 边缘膨胀 3 px · '+files[i]});
        pad(slot,dims[i],i!==0);
      }
      if(!rule&&i===0&&bc3){
        const pixels=new Uint8Array(encoder.memory.buffer,ptr,width*height*4);
        rgb=new Uint8Array(width*height*3);
        for(let k=0,j=0;k<pixels.length;k+=4){
          rgb[j++]=pixels[k+2];rgb[j++]=pixels[k+1];rgb[j++]=pixels[k];
        }
      }
    }
    for(const [i,file] of files.entries()){
      postMessage({status:'校验并压缩 '+file});
      const ptr=encoder.finish(i);
      if(!ptr)throw Error('DDS 回读失败 '+file);
      const bytes=new Uint8Array(encoder.memory.buffer,ptr,encoder.byte_len());
      checkSupplement(bytes);
      const reference=i===0&&!!rgb;
      const [width,height]=dims[i];
      const query=new URLSearchParams({slot,revision,size:Math.max(width,height),width,height,bc3,color:i===0,reference});
      const check=await fetch('/api/projects/'+id+'/delivery/dds?'+query,{method:'POST',
        headers:{'Content-Type':'application/octet-stream','X-Arachne-Panel':'wt-skin'},
        body:new Blob(reference?[rgb,bytes]:[bytes])});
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
