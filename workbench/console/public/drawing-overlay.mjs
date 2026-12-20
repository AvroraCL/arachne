import {canvasPoint} from './image-canvas-coordinates.mjs';
import {documentClip} from './image-document-size.mjs';

// Keep modal tools over the actual canvas, even when it is mirrored, panned
// or rotated. The top layer keeps ordinary drawing and document keys out.
export function drawingOverlay({stage,canvas,doc,signal,title,finishKey,apply,onError}){
  const dialog=document.createElement('dialog'),bar=document.createElement('div');
  const viewport=document.createElement('div'),surface=document.createElement('div');
  const heading=document.createElement('strong'),info=document.createElement('span');
  dialog.className='drawing-overlay';dialog.setAttribute('aria-label',title);
  heading.textContent=title;bar.className='drawing-overlay-bar';bar.append(heading);
  viewport.className='drawing-overlay-viewport';surface.className='drawing-overlay-surface';
  viewport.append(surface);dialog.append(bar,viewport);
  const controller=new AbortController();
  const button=(text,run)=>{
    const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=run;return b;
  };
  const close=()=>{if(dialog.open)dialog.close();controller.abort();};
  const confirm=button('应用',async()=>{
    if(confirm.disabled||!dialog.open)return;
    confirm.disabled=true;bar.inert=viewport.inert=true;
    try{await apply(controller.signal);close();}
    catch(error){if(!controller.signal.aborted)onError(error);}
    finally{confirm.disabled=false;bar.inert=viewport.inert=false;}
  });
  confirm.className='primary';
  function layout(){
    const rect=stage.getBoundingClientRect(),image=canvas.getBoundingClientRect();
    if(!stage.isConnected||!canvas.isConnected)return;
    const strip=stage.parentElement.querySelector('.document-tool-options').getBoundingClientRect();
    const top=Math.min(rect.top,strip.top);
    Object.assign(dialog.style,{left:strip.left+'px',top:top+'px',width:strip.width+'px',height:(rect.bottom-top)+'px'});
    viewport.style.top=(rect.top-top)+'px';viewport.style.left=(rect.left-strip.left)+'px';
    bar.style.height=strip.height+'px';
    // Replace translation with the measured center, retaining just the linear part.
    const matrix=new DOMMatrix(getComputedStyle(canvas).transform);
    matrix.e=matrix.f=0;
    Object.assign(surface.style,{width:canvas.style.width,height:canvas.style.height,
      left:(image.left+image.width/2-rect.left)+'px',top:(image.top+image.height/2-rect.top)+'px',
      transform:'translate(-50%,-50%) '+matrix.toString()});
  }
  function show(){
    bar.append(info,button('取消',close),confirm);
    stage.parentElement.setAttribute('data-drawing-overlay','');
    document.body.append(dialog);layout();dialog.showModal();
    const observer=new ResizeObserver(layout);observer.observe(stage);observer.observe(canvas);
    const changes=new MutationObserver(layout);changes.observe(canvas,{attributes:true,attributeFilter:['style']});
    signal.addEventListener('abort',close,{once:true});
    dialog.oncancel=e=>{if(viewport.inert)e.preventDefault();};
    dialog.addEventListener('pointerdown',e=>{
      if(e.target===surface||surface.contains(e.target))dialog.focus({preventScroll:true});
    },true);
    dialog.onclose=()=>{
      controller.abort();signal.removeEventListener('abort',close);
      stage.parentElement?.removeAttribute('data-drawing-overlay');
      observer.disconnect();changes.disconnect();dialog.remove();
      if(!signal.aborted)canvas.focus({preventScroll:true});
    };
    window.addEventListener('keydown',e=>{
      if(e.defaultPrevented||e.isComposing||e.ctrlKey||e.altKey||e.metaKey||
         !dialog.open||dialog.querySelector('.custom-select-menu')||e.target.matches?.('select,[role=combobox]'))return;
      if(e.key==='Enter'&&e.target.closest?.('button:not(.primary)'))return;
      if(e.key==='Enter'||e.key.toLowerCase()===finishKey){
        e.preventDefault();
        if(!e.repeat&&!surface.matches(':active'))confirm.click();
      }
    },{signal:controller.signal});
    dialog.tabIndex=-1;dialog.focus({preventScroll:true});
  }
  const [l,t,r,b]=documentClip(doc);
  function point(e){
    const [u,v]=canvasPoint(canvas,e);
    return [Math.min(r,Math.max(l,u)),Math.min(b,Math.max(t,v))];
  }
  return {dialog,bar,info,viewport,surface,button,confirm,point,show,life:controller.signal};
}
