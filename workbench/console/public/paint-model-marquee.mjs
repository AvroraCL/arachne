const ns='http://www.w3.org/2000/svg';
const clamp=n=>Math.max(0,Math.min(1,n));

// Flat clip-space paths share the same camera/clipping pass as box selection.
export function selectionRegion(points,bounds,radius=0){
  const path=[],rx=radius*2/bounds.width,ry=radius*2/bounds.height;
  let l=1,r=-1,b=1,t=-1;
  for(const [u,v] of points){
    const x=u*2-1,y=1-v*2;
    path.push(x,y);l=Math.min(l,x);b=Math.min(b,y);r=Math.max(r,x);t=Math.max(t,y);
  }
  return {path,rx,ry,bounds:[l-rx,b-ry,r+rx,t+ry]};
}

export function createViewportMarquee({host,button,canStart,activeOperation=()=>null,shape=()=>'box',pick,select,onChange,signal}){
  const overlay=document.createElement('span'),stroke=document.createElementNS(ns,'svg');
  const path=document.createElementNS(ns,'polygon');
  overlay.className='editor-model-marquee';
  stroke.classList.add('model-lasso');stroke.append(path);host.append(overlay,stroke);
  overlay.hidden=true;stroke.style.display='none';
  for(const node of [overlay,stroke])node.setAttribute('aria-hidden','true');
  let armed=null,drag=null,radius=36,frame=0,cursor;
  const stop=event=>{event.preventDefault();event.stopImmediatePropagation();};
  const point=(event,bounds)=>[clamp((event.clientX-bounds.left)/bounds.width),clamp((event.clientY-bounds.top)/bounds.height)];
  const tool=()=>armed??(activeOperation()?shape():null);
  function draw(left,top,width,height,circle=false){
    Object.assign(overlay.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px',borderRadius:circle?'50%':''});
    overlay.hidden=false;
  }
  function circle(event,bounds){
    cursor=event;
    draw(event.clientX-bounds.left-radius,event.clientY-bounds.top-radius,radius*2,radius*2,true);
  }
  function setArmed(next){
    const previous=drag;
    drag=null;armed=next;cancelAnimationFrame(frame);frame=0;
    overlay.hidden=true;stroke.style.display='none';
    host.toggleAttribute('data-model-marquee',!!armed);
    button.setAttribute('aria-pressed',String(!!armed));
    if(previous&&host.hasPointerCapture(previous.pointer))host.releasePointerCapture(previous.pointer);
    onChange(!!armed);
  }
  const cancel=()=>{overlay.hidden=true;if(!armed&&!drag)return false;setArmed(null);return true;};
  function brush(){
    frame=0;
    if(!drag||drag.kind!=='circle')return;
    select(selectionRegion(drag.points,drag.bounds,radius),drag.action);
    if(drag.action==='replace')drag.action='extend';
    drag.points=[drag.points.at(-1)];
  }
  host.addEventListener('pointerdown',event=>{
    const operation=armed?null:activeOperation();
    if((!armed&&!operation)||drag||!canStart()||event.altKey||!(armed?[0,1].includes(event.button):event.button===0)||!event.target.matches('canvas'))return;
    const bounds=event.target.getBoundingClientRect();
    if(!bounds.width||!bounds.height)return;
    const action=armed?(event.shiftKey||event.button===1?'subtract':'extend'):
      event.ctrlKey||event.metaKey?'subtract':event.shiftKey?'extend':operation;
    const start=point(event,bounds);
    drag={pointer:event.pointerId,bounds,start,action,kind:tool(),points:[start]};
    if(drag.kind==='circle')circle(event,bounds);
    event.target.focus({preventScroll:true});host.setPointerCapture(event.pointerId);stop(event);
  },{capture:true,signal});
  host.addEventListener('pointermove',event=>{
    if(!drag){
      if(tool()==='circle'&&canStart()&&event.target.matches('canvas'))circle(event,event.target.getBoundingClientRect());
      else overlay.hidden=true;
      return;
    }
    if(drag.pointer!==event.pointerId)return;
    const {bounds,kind,points,start:[u,v]}=drag,{width,height}=bounds,[x,y]=point(event,bounds);
    if(kind==='box')draw(Math.min(x,u)*width,Math.min(y,v)*height,Math.abs(x-u)*width,Math.abs(y-v)*height);
    else{
      const [a,b]=points.at(-1);
      if(Math.hypot((x-a)*width,(y-b)*height)>=2)points.push([x,y]);
      if(kind==='circle'){
        circle(event,bounds);
        if(!frame&&!['toggle','intersect'].includes(drag.action))frame=requestAnimationFrame(brush);
      }else{
        stroke.style.display='block';
        path.setAttribute('points',points.map(([x,y])=>x*width+','+y*height).join(' '));
      }
    }
    stop(event);
  },{capture:true,signal});
  host.addEventListener('pointerleave',()=>{if(!drag)overlay.hidden=true;},{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(type,event=>{
    if(drag?.pointer!==event.pointerId)return;
    const {bounds,action,kind,points,start:[u,v]}=drag,[x,y]=point(event,bounds),persistent=!armed;
    points.push([x,y]);
    setArmed(type==='pointerup'&&armed==='circle'?'circle':null);
    if(type==='pointerup'){
      if(kind==='circle'){
        select(selectionRegion(points,bounds,radius),action);circle(event,bounds);
      }else if(kind==='lasso'&&points.length>=4)select(selectionRegion(points,bounds),action);
      else if(kind==='box'&&Math.abs(x-u)*bounds.width>=3&&Math.abs(y-v)*bounds.height>=3)
        select([Math.min(x,u)*2-1,1-Math.max(y,v)*2,Math.max(x,u)*2-1,1-Math.min(y,v)*2],action);
      else if(persistent)pick(event);
    }
    stop(event);
  },{capture:true,signal});
  host.addEventListener('contextmenu',event=>{if(cancel())stop(event);},{capture:true,signal});
  host.addEventListener('wheel',event=>{
    if(tool()==='circle'&&canStart()&&event.deltaY){
      radius=Math.min(512,Math.max(3,radius-3*Math.sign(event.deltaY)));
      circle(event,host.getBoundingClientRect());stop(event);
    }else if(drag)stop(event);
  },{capture:true,passive:false,signal});
  window.addEventListener('blur',cancel,{signal});window.addEventListener('resize',cancel,{signal});
  signal.addEventListener('abort',()=>cancelAnimationFrame(frame),{once:true});
  return {
    cancel,isArmed:()=>!!armed,isDragging:()=>!!drag,kind:tool,
    toggle(kind='box',pointer=cursor){
      if(cancel())return true;
      if(!canStart())return false;
      setArmed(kind);host.querySelector('canvas')?.focus({preventScroll:true});
      if(kind==='circle'){const b=host.getBoundingClientRect();circle(pointer??{clientX:b.left+b.width/2,clientY:b.top+b.height/2},b);}
      return true;
    }
  };
}
