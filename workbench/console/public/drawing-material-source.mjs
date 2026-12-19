import {assetPath} from './texture-layout.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {requestMaterial} from './material-preview-requests.mjs';
import {renderChannel} from './paint-live-raster.mjs';

// A tab switch is navigation only. A baked layer can be inspected, but only
// existing source files are offered for editing at their original resolution.
export function drawingMaterialSource({project,signal,openPhoto,run}){
  const panel=document.createElement('div'),title=document.createElement('span');
  const image=document.createElement('img'),canvas=document.createElement('canvas');
  const copy=document.createElement('button');copy.type='button';
  panel.className='drawing-material-source';panel.hidden=true;
  copy.textContent='编辑副本';copy.title='按原始尺寸打开图像，不替换材质或蒙版';
  const close=document.createElement('button');close.type='button';close.textContent='×';
  close.setAttribute('aria-label','关闭材质参考');close.onclick=clear;
  panel.append(image,canvas,title,copy,close);
  let controller,origin;
  function clear(){
    controller?.abort();controller=null;origin=null;
    image.removeAttribute('src');canvas.width=canvas.height=0;panel.hidden=true;
  }
  signal.addEventListener('abort',clear,{once:true});
  async function show(source,compact){
    clear();
    if(!source)return;
    const doc=origin=project.document;
    const request=controller=new AbortController();
    const asset=doc.paint.assets?.[source.id];
    const label=source.kind==='mask'?'蒙版原图':channelSpecs[source.channel].name+(asset?'原图':'预览');
    title.textContent=[source.material,source.name,label].join(' / ');
    close.hidden=!compact;panel.hidden=false;panel.classList.toggle('compact',compact);
    image.hidden=!asset;canvas.hidden=!!asset;copy.hidden=!asset;
    if(asset){
      const url=assetPath(doc.id,source.id);
      image.alt=label;image.src=compact?url+'/preview':url;
      image.onerror=()=>{if(!request.signal.aborted&&image.getAttribute('src')!==url)image.src=url;};
      copy.onclick=()=>run(async()=>{
        const res=await fetch(url,{signal:request.signal}).catch(error=>{
          if(!request.signal.aborted)throw error;
        });
        if(!res)return;
        if(!res.ok)throw Error('无法读取材质原图');
        const blob=await res.blob();
        if(!request.signal.aborted&&project.document===doc)
          await openPhoto(new File([blob],asset.name||'材质.png',{type:blob.type}));
      });
      return;
    }
    try{
      const size=512;
      const res=await requestMaterial('/api/projects/'+doc.id+'/paint/live',{method:'POST',signal:request.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,
          textureSet:doc.textureSetName,resolution:size,format:'pbr8',isolatedLayer:source.layerId,rawLayer:true})});
      if(!res.ok||res.status===204)throw Error();
      const bytes=new Uint8Array(await res.arrayBuffer());
      if(request.signal.aborted)return;
      canvas.width=canvas.height=size;
      const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(size,size);
      renderChannel(bytes,size,source.channel,pixels.data);ctx.putImageData(pixels,0,0);
    }catch{if(!request.signal.aborted){canvas.hidden=true;title.textContent+='（暂不可用）';}}
  }
  return {panel,show,clear,sync(){if(origin&&project.document!==origin)clear();}};
}
