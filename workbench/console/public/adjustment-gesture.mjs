// Only the active gesture owns global shortcuts. Right mouse can chord with
// left mouse without a second pointerdown, hence the mousedown listener.
export function adjustmentKeys(node,finish,{rightCancel=false}={}){
  const events=new AbortController(),options={capture:true,signal:events.signal};
  const doc=node.ownerDocument;
  const handle=(event,commit)=>{
    event.preventDefault();event.stopImmediatePropagation();finish(commit);
  };
  doc.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Enter'||event.key==='Escape')handle(event,event.key==='Enter');
  },options);
  if(rightCancel)doc.addEventListener('mousedown',event=>{
    if(event.button!==2)return;
    const suppress=e=>e.preventDefault();
    doc.addEventListener('contextmenu',suppress,{capture:true,once:true});
    setTimeout(()=>doc.removeEventListener('contextmenu',suppress,true),500);
    handle(event,false);
  },options);
  // The initiating click may move focus from the toolbar to the canvas.
  // Capturing every element's blur would cancel the drag during pointerdown.
  doc.defaultView.addEventListener('blur',()=>finish(false),{signal:events.signal});
  return ()=>events.abort();
}

// Accumulate deltas so pressing Shift partway through a drag never jumps.
export function relativeMotion(start){
  let x=start.clientX,y=start.clientY,dx=0,dy=0;
  return event=>{
    const factor=event.shiftKey?.1:1;
    dx+=(event.clientX-x)*factor;dy+=(event.clientY-y)*factor;
    x=event.clientX;y=event.clientY;
    return {dx,dy};
  };
}
