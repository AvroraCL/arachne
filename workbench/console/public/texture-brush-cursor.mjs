// The UDIM stroke mask uses CSS pixels. Draw its footprint in the same space
// and keep it completely out of the normal navigation and picking paths.
export function textureBrushCursor(diameter,isDrawing,hardness){
  const ring=document.createElement('span');
  ring.className='brush-cursor udim-brush-cursor';
  ring.setAttribute('aria-hidden','true');
  const core=document.createElement('span');
  core.className='brush-cursor';ring.append(core);
  let owner,scale=1;
  function hide(){
    owner?.removeEventListener('pointerleave',hide);
    owner=null;
    ring.remove();
  }
  function size(){
    const value=Math.max(1,diameter.valueAsNumber*scale);
    ring.hidden=!Number.isFinite(value)||!diameter.validity.valid;
    if(!ring.hidden)ring.style.setProperty('--brush-diameter',value+'px');
    const inner=hardness&&!hardness.hidden?hardness.valueAsNumber*value/100:0;
    core.hidden=!(inner>=3&&inner<=value-4);
    if(!core.hidden)core.style.setProperty('--brush-diameter',inner+'px');
  }
  function move(e,view,drawing,pressure=1){
    if(e.pointerType==='touch'||!drawing&&(e.buttons||e.target.tagName!=='CANVAS')){
      hide();return;
    }
    const next=Math.max(.05,pressure);
    if(view!==owner){
      hide();owner=view;
      view.addEventListener('pointerleave',hide);
      scale=next;size();view.append(ring);
    }else if(scale!==next){scale=next;size();}
    const r=view.getBoundingClientRect();
    ring.style.left=(e.clientX-r.left)+'px';
    ring.style.top=(e.clientY-r.top)+'px';
  }
  function keydown(e){
    const step=e.key==='['||e.key==='{'?-1:e.key===']'||e.key==='}'?1:0;
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||
        !step||!owner?.isConnected||e.shiftKey&&(!hardness||hardness.hidden)||
        e.target.closest?.('input,textarea,select,[contenteditable],dialog,.custom-select'))return;
    e.preventDefault();e.stopImmediatePropagation();
    const field=e.shiftKey?hardness:diameter;
    if(isDrawing()||field.matches(':disabled'))return;
    const value=field.validity.valid?field.valueAsNumber:Number(field.defaultValue);
    const delta=(e.shiftKey?10:Math.max(1,Math.round(value*.15)))*step;
    field.value=Math.min(Number(field.max),Math.max(Number(field.min),value+delta));
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const lifetime=new AbortController(),{signal}=lifetime;
  diameter.addEventListener('input',size,{signal});
  hardness?.addEventListener('input',size,{signal});
  window.addEventListener('keydown',keydown,{capture:true,signal});
  window.addEventListener('blur',hide,{signal});
  return {move,hide,dispose(){lifetime.abort();hide();}};
}
