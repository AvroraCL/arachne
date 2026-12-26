// A mask references a project image by its immutable asset ID. Only the
// thumbnail enters the browser. Full-size sampling and export stay native.
import {boardExportPlan} from './drawing-board-export.mjs';
import {documentFrame,editingSide,validDimensions} from './image-document-size.mjs';
import {hasImageLayerMask} from './image-documents.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';
import {downloadTexture} from './texture-output.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';

export function maskBitmapSources(assets){
  return Object.entries(assets??{}).filter(([,a])=>a&&!isSelectionAsset(a)&&validDimensions(a.width,a.height));
}

export function maskBitmapPatch(board,layer,asset,channel){
  if(!asset||!['gray','alpha'].includes(channel))throw Error('请选择图片和蒙版来源');
  const [x,y,w,h]=documentFrame(board);
  // Imported masks can be smaller than the board, or extend beyond its edges.
  // The layer's existing mask transform, gradient and strokes apply on top.
  const rect=layer.maskRaster?.rect??[x,y,x+w,y+h].map(v=>v/editingSide);
  return {maskRaster:{asset,channel,rect:[...rect]},...(!hasImageLayerMask(layer)?{maskEnabled:true,maskBase:0}:{})};
}

// Same integer rounding as document_png::luma_byte. This is an indication
// of the new backing only, before density, feather, gradient and strokes.
export function maskBitmapPreview(bytes,channel){
  for(let i=0;i<bytes.length;i+=4){
    const a=bytes[i+3],gray=(19595*bytes[i]+38470*bytes[i+1]+7471*bytes[i+2]+32768)>>16;
    bytes[i]=bytes[i+1]=bytes[i+2]=channel==='alpha'?a:Math.round(gray*a/255);
    bytes[i+3]=255;
  }
}

export function chooseMaskBitmap(doc,board,layer,signal){
  if(signal.aborted)return;
  const assets=doc.paint.assets,choices=maskBitmapSources(assets);
  if(!choices.length)throw Error('请先在资源库中导入一张图片');
  const replace=hasImageLayerMask(layer),dialog=document.createElement('dialog');
  const heading=replace?'替换蒙版底图':'从图片添加蒙版';
  dialog.className='image-size-dialog image-profile-dialog';
  dialog.setAttribute('aria-label',heading);
  dialog.innerHTML=`<form method="dialog">
    <h3></h3>
    <label>工程图片<select name="asset" aria-label="工程图片" data-searchable="true"></select></label>
    <label>蒙版来源<select name="channel" aria-label="蒙版来源"><option value="gray">灰度</option><option value="alpha">透明度</option></select></label>
    <figure>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;align-items:center">
        <img alt="原图预览"><canvas aria-label="蒙版底图预览" style="width:100%"></canvas>
      </div>
      <figcaption><span>原图</span><span>蒙版底图</span></figcaption>
    </figure>
    <output role="status"></output><p class="profile-source"></p>
    <footer><button value="cancel">取消</button><button class="primary" value="apply"></button></footer>
  </form>`;
  const form=dialog.firstElementChild,{asset,channel}=form.elements;
  const figure=form.querySelector('figure'),canvas=form.querySelector('canvas'),status=form.querySelector('output');
  form.querySelector('h3').textContent=heading+'　'+layer.name;
  form.querySelector('.primary').textContent=replace?'替换底图':'添加蒙版';
  form.querySelector('p').textContent=replace?'只替换底图，保留原有笔触、渐变和蒙版设置。':'图片缩放至画板大小。白色显示，黑色隐藏。';
  for(const [id,a] of choices)asset.add(new Option(a.name||id,id));
  const initial=layer.maskRaster?.asset??layer.asset;
  if(choices.some(([id])=>id===initial))asset.value=initial;
  if(layer.maskRaster?.channel==='alpha')channel.value='alpha';
  const url=id=>'/api/projects/'+encodeURIComponent(doc.id)+'/paint/assets/'+encodeURIComponent(id)+'/preview';
  enhanceSelectMenu(asset,{optionDetail:o=>{
    const a=assets[o.value];return {text:a.width+' × '+a.height,image:url(o.value)};
  }});
  enhanceSelectMenu(channel);
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  let current;
  function draw(){
    if(!current?.naturalWidth||!dialog.open)return;
    canvas.width=current.naturalWidth;canvas.height=current.naturalHeight;
    ctx.drawImage(current,0,0);
    const frame=ctx.getImageData(0,0,canvas.width,canvas.height);
    maskBitmapPreview(frame.data,channel.value);
    ctx.putImageData(frame,0,0);
    if(current!==figure.querySelector('img'))figure.querySelector('img').replaceWith(current);
    figure.style.visibility='visible';
    status.textContent=channel.value==='gray'?'灰度乘以原图透明度。':'仅使用原图透明度。';
  }
  function load(){
    const image=current=new Image();
    image.alt='原图预览';
    const {width,height}=assets[asset.value];
    figure.style.visibility='hidden';
    figure.style.setProperty('--proof-ratio',String(Math.max(1.1,Math.min(1.65,2*width/height))));
    for(const item of [image,canvas]){item.style.maxHeight='22vh';item.style.objectFit='contain';}
    status.textContent='正在读取缩略图';
    image.onload=()=>{if(current===image)draw();};
    image.onerror=()=>{if(current===image)status.textContent='缩略图暂不可用';};
    image.src=url(asset.value);
  }
  asset.onchange=load;channel.onchange=draw;
  return new Promise(resolve=>{
    const cancel=()=>dialog.close('cancel');
    signal.addEventListener('abort',cancel,{once:true});
    dialog.onclose=()=>{
      current=null;signal.removeEventListener('abort',cancel);dialog.remove();
      resolve(!signal.aborted&&dialog.returnValue==='apply'?maskBitmapPatch(board,layer,asset.value,channel.value):null);
    };
    document.body.append(dialog);dialog.showModal();load();
  });
}

export async function exportMaskBitmap({id,revision,documentId},layer,signal){
  const response=await fetch('/api/projects/'+id+'/paint/image-export',{
    method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify({revision,documentId,maskLayerId:layer.id})
  });
  if(response.status===204||response.status===409)throw Error('画板已变化，请重新导出蒙版');
  if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'蒙版输出失败');
  const data=await response.blob();
  if(signal.aborted)return;
  const [{filename}]=boardExportPlan([{name:layer.name+'-蒙版'}]);
  downloadTexture(data,filename);
}
