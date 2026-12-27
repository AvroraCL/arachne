// A shared divider for rendered frames (scaled image coordinates) and live
// viewports (CSS pixels). The two callers own the layout and persistence.
export function bindCompareWipe(handle,{label,signal,getValue,width,apply,commit=()=>{},canStart=()=>true}){
  handle.tabIndex=0;
  handle.setAttribute('role','slider');
  handle.setAttribute('aria-label',label);
  handle.setAttribute('aria-valuemin','0');
  handle.setAttribute('aria-valuemax','100');
  const set=value=>apply(Math.min(1,Math.max(0,value)));
  let drag;
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0||drag||!canStart())return;
    event.preventDefault();event.stopPropagation();
    drag={id:event.pointerId,x:event.clientX,value:getValue()};
    handle.focus({preventScroll:true});
    handle.setPointerCapture(event.pointerId);
  },{signal});
  handle.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId)return;
    event.stopPropagation();
    const size=width();
    if(size>0)set(drag.value+(event.clientX-drag.x)/size);
  },{signal});
  function end(event){
    if(drag?.id!==event.pointerId)return;
    const initial=drag.value;
    drag=null;event.stopPropagation();
    if(event.type==='pointercancel')set(initial);
    commit();
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(type,end,{signal});
  handle.addEventListener('dblclick',event=>{event.stopPropagation();set(.5);commit();},{signal});
  handle.addEventListener('keydown',event=>{
    const step=event.shiftKey?.1:.02;
    if(event.key==='Home')set(0);
    else if(event.key==='End')set(1);
    else if(['ArrowLeft','ArrowDown','ArrowRight','ArrowUp'].includes(event.key))
      set(getValue()+(['ArrowLeft','ArrowDown'].includes(event.key)?-step:step));
    else return;
    event.preventDefault();event.stopPropagation();commit();
  },{signal});
  return {get dragging(){return !!drag;},reset(){drag=null;}};
}
