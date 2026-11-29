export function visitTriangles(geometry,visit){
  const index=geometry.index,count=index?.count??geometry.attributes.position.count;
  for(let start=0;start+2<count;start+=3){
    const a=index?index.getX(start):start,b=index?index.getX(start+1):start+1,c=index?index.getX(start+2):start+2;
    if(visit(a,b,c,start/3))return true;
  }
  return false;
}

export function createViewportMarquee({host,button,canStart,select,onChange,signal}){
  const overlay=document.createElement('span');
  overlay.className='editor-model-marquee';
  overlay.hidden=true;
  overlay.setAttribute('aria-hidden','true');
  host.append(overlay);
  let armed=false,drag=null;
  const stop=event=>{event.preventDefault();event.stopImmediatePropagation();};
  const point=(event,bounds)=>[
    Math.max(0,Math.min(1,(event.clientX-bounds.left)/bounds.width)),
    Math.max(0,Math.min(1,(event.clientY-bounds.top)/bounds.height))
  ];
  function setArmed(next){
    const previous=drag;
    drag=null;armed=next;
    overlay.hidden=true;
    host.toggleAttribute('data-model-marquee',armed);
    button.setAttribute('aria-pressed',String(armed));
    if(previous&&host.hasPointerCapture(previous.pointer))host.releasePointerCapture(previous.pointer);
    onChange(armed);
  }
  function boundsFor(event){
    const [x,y]=point(event,drag.bounds),[startX,startY]=drag.start;
    return [Math.min(x,startX),Math.min(y,startY),Math.max(x,startX),Math.max(y,startY)];
  }
  const cancel=()=>{if(!armed)return false;setArmed(false);return true;};
  host.addEventListener('pointerdown',event=>{
    if(!armed||drag||!canStart()||![0,1].includes(event.button)||!event.target.matches('canvas'))return;
    const bounds=event.target.getBoundingClientRect();
    if(!bounds.width||!bounds.height)return;
    drag={pointer:event.pointerId,bounds,start:point(event,bounds),action:event.shiftKey||event.button===1?'subtract':'extend'};
    host.setPointerCapture(event.pointerId);
    stop(event);
  },{capture:true,signal});
  host.addEventListener('pointermove',event=>{
    if(drag?.pointer!==event.pointerId)return;
    const [left,top,right,bottom]=boundsFor(event),{width,height}=drag.bounds;
    Object.assign(overlay.style,{left:left*width+'px',top:top*height+'px',width:(right-left)*width+'px',height:(bottom-top)*height+'px'});
    overlay.hidden=false;
    stop(event);
  },{capture:true,signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(type,event=>{
    if(drag?.pointer!==event.pointerId)return;
    const [left,top,right,bottom]=boundsFor(event),{bounds,action}=drag;
    setArmed(false);
    if(type==='pointerup'&&(right-left)*bounds.width>=3&&(bottom-top)*bounds.height>=3)
      select([left*2-1,1-bottom*2,right*2-1,1-top*2],action);
    stop(event);
  },{capture:true,signal});
  host.addEventListener('contextmenu',event=>{if(cancel())stop(event);},{capture:true,signal});
  host.addEventListener('wheel',event=>{if(drag)stop(event);},{capture:true,passive:false,signal});
  window.addEventListener('blur',cancel,{signal});
  window.addEventListener('resize',cancel,{signal});
  return {
    cancel,isArmed:()=>armed,isDragging:()=>!!drag,
    toggle(){
      if(cancel())return true;
      if(!canStart())return false;
      setArmed(true);host.querySelector('canvas')?.focus({preventScroll:true});
      return true;
    }
  };
}
