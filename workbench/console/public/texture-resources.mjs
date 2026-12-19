import {studio} from './studio-runtime.mjs';
const views=new Map();

let allocationVersion=0;
export function proxyBudget(){
  let version=-1,other=0;
  function available(current){
    if(version!==allocationVersion){
      version=allocationVersion;
      const local=new Set(Object.values(current??{}));
      other=textureUsage().gpu;
      for(const map of local)if(map?.image?.data)other-=map.image.data.byteLength*(map.generateMipmaps?4/3:1);
    }
    // Number of RGBA texels we can keep, including their mip chains.
    return (studio.gpuMiB*1024**2-other)*3/16;
  }
  function budget(side,current,nativeColor=0){
    const limit=available(current);
    // Zooming in should not evict a native color map just to grow scalar maps.
    if(nativeColor>=side&&nativeColor**2+4*512**2<=limit){
      while(side>512&&nativeColor**2+4*side**2>limit)side/=2;
      return side;
    }
    while(side>512&&side*side*5>limit)side/=2;
    return side;
  }
  // Replace only the color map. Reserve four proxy maps for other PBR channels.
  budget.fitsColor=(side,proxy,current)=>side*side+4*proxy*proxy<=available(current);
  return budget;
}
export function updateTextureUsage(owner,resources){
  if(resources)views.set(owner,resources);else views.delete(owner);
  allocationVersion++;
}
export function textureUsage(){
  const buffers=new Set(),maps=new Set();
  let decoded=0;
  for(const {sources,textures,images=0} of views.values()){
    decoded+=images;
    for(const source of sources){
      if(source?.pages){
        for(const page of source.pages)buffers.add(page.buffer);
        for(const edit of source.edits)if(edit)buffers.add(edit.buffer);
      }
      else if(source?.buffer)buffers.add(source.buffer);
    }
    for(const texture of textures)if(texture?.image)maps.add(texture);
  }
  let gpu=0,ram=decoded;
  for(const t of maps){
    const {width,height,data}=t.image;
    if(data?.buffer)buffers.add(data.buffer);
    else ram+=width*height*4;
    gpu+=(data?.byteLength??width*height*4)*(t.generateMipmaps?4/3:1);
  }
  for(const b of buffers)ram+=b.byteLength;
  return {gpu,ram};
}
export function monitorTextures(node){
  let tick=0,cache={disk:0,ram:0},pending=false;
  async function report(){
    if(document.hidden||node.hidden)return;
    if(!pending&&tick++%5===0){
      pending=true;
      try{
        const r=await fetch('/api/texture-cache',{cache:'no-store'});
        if(r.ok)cache=await r.json();
      }catch{}finally{pending=false;}
    }
    const {ram,gpu}=textureUsage();
    const mb=n=>Math.ceil(n/1048576);
    const value='贴图内存 '+mb(ram+cache.ram)+'　显存 ≈'+mb(gpu)+'　磁盘 '+mb(cache.disk)+' MiB';
    if(node.textContent!==value)node.textContent=value;
  }
  node.title='仅统计实时材质像素、已跟踪贴图和预览缓存。显存按贴图格式和 mip 层估算，不含场景与渲染器。实时材质预览按 '+studio.gpuMiB+' MiB 软预算调整清晰度。';
  window.addEventListener('texture-cache-change',()=>{tick=0;report();});
  report();setInterval(report,2000);
}
