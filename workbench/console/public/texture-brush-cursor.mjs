// The UDIM stroke mask uses CSS pixels. Draw its footprint in the same space
// and keep it completely out of the normal navigation and picking paths.
export function textureBrushCursor(diameter,isDrawing){
  const ring=document.createElement('span');
  ring.className='brush-cursor udim-brush-cursor';
  ring.setAttribute('aria-hidden','true');
  let owner;
  function hide(){
    owner?.removeEventListener('pointerleave',hide);
    owner=null;
    ring.remove();
  }
  function size(){
    const value=diameter.valueAsNumber;
    ring.hidden=!Number.isFinite(value)||!diameter.validity.valid;
    if(!ring.hidden)ring.style.setProperty('--brush-diameter',value+'px');
  }
  function move(e,view,drawing){
    if(e.pointerType==='touch'||!drawing&&(e.buttons||e.target.tagName!=='CANVAS')){
      hide();return;
    }
    if(view!==owner){
      hide();owner=view;
      view.addEventListener('pointerleave',hide);
      size();view.append(ring);
    }
    const r=view.getBoundingClientRect();
    ring.style.left=(e.clientX-r.left)+'px';
    ring.style.top=(e.clientY-r.top)+'px';
  }
  function keydown(e){
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.isComposing||
        !['[',']'].includes(e.key)||!owner?.isConnected||
        e.target.closest?.('input,textarea,select,[contenteditable],dialog,.custom-select'))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(isDrawing()||diameter.disabled)return;
    const value=diameter.valueAsNumber||Number(diameter.defaultValue);
    const delta=Math.max(1,Math.round(value*.15))*(e.key==='['?-1:1);
    diameter.value=Math.min(Number(diameter.max),Math.max(Number(diameter.min),value+delta));
    diameter.dispatchEvent(new Event('input',{bubbles:true}));
    diameter.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const lifetime=new AbortController(),{signal}=lifetime;
  diameter.addEventListener('input',size,{signal});
  window.addEventListener('keydown',keydown,{capture:true,signal});
  window.addEventListener('blur',hide,{signal});
  return {move,hide,dispose(){lifetime.abort();hide();}};
}
