import {resourceBudget} from './resource-budget.mjs';
const views=new Map();
const primaryColors=new Map();

// A new viewport builds its color map asynchronously. Do not let background
// material uploads spend its share while that map is still being packed.
function pendingTexels(){
  let pending=0;
  for(const {side,current} of primaryColors.values()){
    const maps=Object.values(current()??{});
    const resident=maps.reduce((n,m)=>n+m.image.width*m.image.height,0);
    pending+=Math.max(0,side**2+4*512**2-resident);
  }
  return pending;
}
export function underPressure(){
  return pendingTexels()>(resourceBudget.gpuMiB*1024**2-textureUsage().gpu)*3/16;
}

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
    return (resourceBudget.gpuMiB*1024**2-other)*3/16;
  }
  function budget(side,current,nativeColor=0,reserve=0){
    const limit=available(current);
    // Zooming in should not evict a native color map just to grow scalar maps.
    if(nativeColor>=side&&nativeColor**2+4*512**2<=limit){
      while(side>512&&nativeColor**2+4*side**2+reserve>limit)side/=2;
      return side;
    }
    while(side>512&&side*side*5>limit)side/=2;
    return side;
  }
  // Replace only the color map. Reserve four proxy maps for other PBR channels.
  budget.fitsColor=(side,proxy,current)=>side*side+4*proxy*proxy<=available(current);
  budget.fitsSlot=(width,height,proxy,current,reserve=0)=>
    width*height+(Object.keys(current).length-1)*proxy*proxy+pendingTexels()+reserve<=available(current);
  budget.claimColor=(side,current,refresh)=>{
    const previous=primaryColors.get(budget)?.side??0;
    if(side===previous)return;
    if(side)primaryColors.set(budget,{side,current,refresh});
    else primaryColors.delete(budget);
    for(const view of primaryColors.values())view.refresh(underPressure,side<previous);
  };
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
export function textureSize(bytes){
  if(!Number.isFinite(bytes)||bytes<0)return '—';
  if(!bytes)return '0 MiB';
  if(bytes<1048576)return '<1 MiB';
  if(bytes>=1024**3)return (bytes/1024**3).toFixed(2)+' GiB';
  return Math.round(bytes/1048576)+' MiB';
}

export function viewportColorSizes(){
  const rows=[];
  for(const {slots} of views.values()){
    if(!slots)continue;
    for(const [name,slot] of slots){
      const image=slot.maps?.color?.image;
      if(image&&!slot.tiles.length)rows.push([name,image.width,image.height]);
    }
  }
  return rows;
}

export function monitorTextures(node){
  const button=document.createElement('button'),panel=document.createElement('div');
  button.className='texture-stats';button.type='button';button.title='查看贴图与预览缓存明细';
  panel.className='texture-stats-detail';panel.popover='auto';
  panel.setAttribute('role','region');panel.setAttribute('aria-label','贴图资源明细');
  button.popoverTargetElement=panel;
  node.append(button);document.body.append(panel);
  function row(label,detail){
    const item=document.createElement('span'),value=document.createElement('b');
    item.append(label,' ',value);(detail?panel:button).append(item);
    return text=>{if(value.textContent!==text)value.textContent=text;};
  }
  const memory=row('贴图内存'),video=row('贴图显存'),disk=row('磁盘缓存');
  const title=document.createElement('strong');title.textContent='贴图与预览缓存';panel.append(title);
  const pixels=row('贴图和画布数据',true),ramCache=row('预览缓存（内存）',true),
    gpuEstimate=row('贴图显存估算',true),allowance=row('视口贴图预算',true),files=row('预览缓存（磁盘）',true);
  const colors=document.createElement('div'),note=document.createElement('p');
  colors.className='texture-stats-colors';
  panel.append(colors,note);
  let lastColors='';
  let tick=0,cache=null,pending=false;
  function render(){
    const {ram,gpu}=textureUsage();
    memory(cache?textureSize(ram+cache.ram):'—');
    video(gpu?'≈ '+textureSize(gpu):'—');
    disk(textureSize(cache?.disk));
    pixels(textureSize(ram));ramCache(textureSize(cache?.ram));
    gpuEstimate(gpu?textureSize(gpu):'暂无数据');files(textureSize(cache?.disk));
    allowance(textureSize(resourceBudget.gpuMiB*1024**2));
    if(panel.matches(':popover-open')){
      const rows=viewportColorSizes(),key=JSON.stringify(rows);
      if(lastColors!==key){
        lastColors=key;colors.replaceChildren();
        if(rows.length){
          const heading=document.createElement('strong');
          heading.textContent='视口颜色贴图（像素）';colors.append(heading);
        }
        for(const [name,w,h] of rows){
          const item=document.createElement('span'),label=document.createElement('span'),size=document.createElement('b');
          label.textContent=label.title=name;size.textContent=w+' × '+h;
          item.append(label,size);colors.append(item);
        }
      }
    }
    const help='贴图内存为前两项之和。这里只统计贴图和预览缓存。'+
      (cache?'磁盘缓存可以清理，不影响工程。':'暂时无法读取预览缓存，稍后自动重试。');
    if(note.textContent!==help)note.textContent=help;
  }
  async function report(){
    if(document.hidden||node.hidden)return;
    if(!pending&&tick++%5===0){
      pending=true;
      try{
        const r=await fetch('/api/texture-cache',{cache:'no-store'});
        cache=r.ok?await r.json():null;
      }catch{cache=null;}finally{pending=false;}
    }
    render();
  }
  const refresh=()=>{tick=0;void report();};
  panel.ontoggle=()=>{if(panel.matches(':popover-open'))refresh();};
  window.addEventListener('texture-cache-change',refresh);
  render();report();setInterval(report,2000);
}
