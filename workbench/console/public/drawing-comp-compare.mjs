import {imageCompositionSpace} from './image-color-spaces.mjs';
import {imageDisplaySpace,preferredDisplaySpace,writeDisplayRGB} from './image-display-rgb.mjs';
import {previewDimensions} from './image-document-size.mjs';

// Both sides always start from the same saved revision. No selection, history
// or layer state needs restoring when the user switches sides or dismisses.
export function compPreviewRequest(revision,documentId,name){
  const request={revision,documentId,resolution:1024,documentView:true};
  if(name)request.operation={op:'image',documentId,action:'applyComp',patch:{name}};
  return request;
}

export function compareDrawingComps(project,image,selected,signal){
  const {id,revision}=project.document,{documentId}=project.imageContext;
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog mask-comparison';
  dialog.setAttribute('aria-label','图层复合对比');
  dialog.style.width='min(92vw,960px)';
  dialog.innerHTML=`<header><h2>图层复合对比</h2><button type="button">关闭</button></header>
    <div class="paint-form-content">
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">
        <label>A　左侧<select aria-label="左侧复合"></select></label>
        <label>B　右侧<select aria-label="右侧复合"></select></label>
      </div>
      <div class="mask-compare-split">
        <canvas aria-label="左侧预览"></canvas><canvas aria-label="右侧预览"></canvas>
        <input type="range" data-native-range min="0" max="100" value="50" aria-label="对比分界">
      </div>
      <output role="status"></output>
    </div>`;
  const stage=dialog.querySelector('.mask-compare-split'),slider=stage.querySelector('input');
  const status=dialog.querySelector('output'),canvases=stage.querySelectorAll('canvas');
  stage.style.width='min(100%,'+(60*image.width/image.height)+'dvh)';
  stage.style.aspectRatio=image.width+'/'+image.height;
  stage.style.background='repeating-conic-gradient(#333 0 25%, #414141 0 50%) 0 0 / 20px 20px';
  // Clip both images so transparent pixels on the right never reveal the left.
  canvases[0].style.clipPath='inset(0 calc(100% - var(--divider)) 0 0)';
  slider.oninput=()=>stage.style.setProperty('--divider',slider.value+'%');
  const close=()=>dialog.close(),pending=[],errors=[];
  dialog.querySelector('button').onclick=close;
  signal?.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{
    signal?.removeEventListener('abort',close);
    for(const request of pending)request?.abort();
    dialog.remove();
  };
  function feedback(){
    status.textContent=errors.find(Boolean)||(pending.some(Boolean)?'正在生成预览…':'拖动分界线对比，关闭后保留原画布');
  }
  async function render(i,name){
    pending[i]?.abort();
    const controller=pending[i]=new AbortController();
    errors[i]='';feedback();
    const canvas=canvases[i],request=compPreviewRequest(revision,documentId,name);
    const [width,height]=previewDimensions(image,request.resolution);
    canvas.width=width;canvas.height=height;
    try{
      const res=await fetch('/api/projects/'+id+'/paint/image-live',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
      if(res.status===204)throw Error('工程已修改，请重新打开对比');
      if(!res.ok)throw Error('无法预览，请检查图层锁定状态');
      const bytes=await res.arrayBuffer();
      if(!dialog.open||pending[i]!==controller)return;
      if(bytes.byteLength!==width*height*4)throw Error('预览尺寸不匹配');
      const ctx=canvas.getContext('2d',{colorSpace:preferredDisplaySpace()});
      const space=imageCompositionSpace(image),colorSpace=imageDisplaySpace(space,ctx.getContextAttributes?.().colorSpace);
      const pixels=new ImageData(new Uint8ClampedArray(bytes),width,height,{colorSpace});
      writeDisplayRGB(pixels.data,pixels.data,space,false,colorSpace);
      ctx.putImageData(pixels,0,0);
    }catch(error){
      if(!controller.signal.aborted)errors[i]=(i?'右侧':'左侧')+error.message;
    }finally{
      if(pending[i]===controller){pending[i]=null;feedback();}
    }
  }
  const views=image.layerComps;
  dialog.querySelectorAll('select').forEach((select,i)=>{
    select.add(new Option('当前画布',''));
    for(const {name} of views)select.add(new Option(name,name));
    if(i)select.value=views.some(v=>v.name===selected)?selected:views[0].name;
    select.onchange=()=>render(i,select.value);
    render(i,select.value);
  });
  document.body.append(dialog);
  dialog.showModal();
  slider.focus();
}
