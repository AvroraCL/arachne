import {canvasCoordinates,canvasPoint,svgCanvasMatrix} from './image-canvas-coordinates.mjs';
import {imageShapeKinds} from './image-shapes.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {createImageShapeDraft,imageShapeHasInk} from './uv-selection-geometry.mjs';

const el=(tag,text='')=>{const node=document.createElement(tag);node.textContent=text;return node;};
const svg=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const resolution=4096;
const sameOrigin=(a,b)=>a.id===b.id&&a.revision===b.revision&&a.documentId===b.documentId;

export function createImageShapeTool({stage,canvas,parameters,signal,context,preview,commit,settings={},onChange}){
  const options=el('div');
  options.className='editor-toolbar document-shape-options';
  options.hidden=true;
  const kind=el('select');
  kind.setAttribute('aria-label','形状类型');
  kind.append(...imageShapeKinds.map(([value,label])=>new Option(label,value)));
  kind.value=imageShapeKinds.some(([value])=>value===settings.kind)?settings.kind:'rectangle';
  options.append(kind);enhanceSelectMenu(kind);
  function checkbox(name,initial){
    const row=el('label',name),input=el('input');
    input.type='checkbox';input.checked=initial;input.setAttribute('aria-label','形状'+name);
    row.append(input);options.append(row);
    return input;
  }
  function number(name,initial,max){
    const row=el('label',name),input=el('input');
    Object.assign(input,{type:'number',min:0,max,step:1,value:Number.isInteger(initial)?clamp(initial,0,max):0});
    input.setAttribute('aria-label','形状'+name);
    input.dataset.scrubNumber='';input.dataset.scrubSpeed='1';input.dataset.scrubSuffix=' px';
    row.append(input);options.append(row);
    return {row,input};
  }
  const fill=checkbox('填充',settings.fill!==false),stroke=checkbox('描边',settings.stroke===true);
  const width=number('描边宽度',settings.strokeWidth??16,512),radius=number('圆角',settings.cornerRadius??0,2048);
  parameters.append(options);
  const guide=svg('svg'),rectangle=svg('rect'),ellipse=svg('ellipse');
  guide.classList.add('document-shape-guide');guide.setAttribute('aria-hidden','true');
  guide.setAttribute('hidden','');guide.append(rectangle,ellipse);stage.append(guide);
  let active=false,gesture=null,frame=0;
  function getState(){
    return {kind:kind.value,fill:fill.checked,stroke:stroke.checked,
      strokeWidth:width.input.valueAsNumber,cornerRadius:radius.input.valueAsNumber};
  }
  function sync(){
    const state=context();
    if(gesture&&!sameOrigin(gesture.origin,state.origin))cancel();
    options.hidden=!active;
    width.row.hidden=!stroke.checked;
    radius.row.hidden=kind.value!=='rectangle';
    stage.toggleAttribute('data-shape-tool',active&&state.enabled&&imageShapeHasInk(getState()));
    for(const control of [kind,fill,stroke,width.input,radius.input])control.disabled=!!gesture;
    syncSelectMenu(kind);
    layout();
  }
  function layout(){
    const g=gesture;
    guide.toggleAttribute('hidden',!g);
    if(!g)return;
    const project=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const [x,y,width,height,round,cx,cy,rx,ry]=g.geometry;
    const matrix=svgCanvasMatrix(project,resolution);
    rectangle.setAttribute('transform',matrix);ellipse.setAttribute('transform',matrix);
    rectangle.style.display=g.kind==='rectangle'?'':'none';
    ellipse.style.display=g.kind==='ellipse'?'':'none';
    for(const [key,value] of Object.entries({x,y,width,height,rx:round}))rectangle.setAttribute(key,value);
    for(const [key,value] of Object.entries({cx,cy,rx,ry}))ellipse.setAttribute(key,value);
  }
  function update(event){
    const end=canvasPoint(canvas,event);
    const current=gesture;
    current.geometry=current.draft.update(end,event.altKey,event.shiftKey);
    layout();
    if(!frame)frame=requestAnimationFrame(()=>{
      frame=0;
      if(gesture!==current)return;
      const op=current.draft.operation();
      if(op||current.previewed){current.previewed=!!op;preview(op);}
    });
  }
  function end(apply){
    const current=gesture;
    if(!current)return false;
    gesture=null;
    if(frame){cancelAnimationFrame(frame);frame=0;}
    if(stage.hasPointerCapture(current.pointer))stage.releasePointerCapture(current.pointer);
    let op;
    try{op=apply&&current.draft.operation();}
    finally{current.draft.close();}
    if(op)void commit(op,current.origin);
    else if(current.previewed)preview(null);
    sync();
    return true;
  }
  function cancel(){return end(false);}
  stage.addEventListener('pointerdown',event=>{
    if(!active||event.button!==0||gesture)return;
    const state=context(),style=getState();
    if(!state.enabled)return;
    const start=canvasPoint(canvas,event);
    const draft=createImageShapeDraft({start,style,name:kind.selectedOptions[0]?.textContent,colors:state.colors,
      target:{documentId:state.origin.documentId,layerId:crypto.randomUUID(),insertion:state.insertion}});
    if(!draft)return;
    gesture={pointer:event.pointerId,draft,kind:style.kind,origin:state.origin,previewed:false,
      geometry:draft.update(start,event.altKey,event.shiftKey)};
    stage.focus({preventScroll:true});stage.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopImmediatePropagation();sync();
  },{capture:true,signal});
  stage.addEventListener('pointermove',event=>{
    if(gesture?.pointer!==event.pointerId)return;
    update(event);event.stopImmediatePropagation();
  },{capture:true,signal});
  for(const eventName of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(eventName,event=>{
    if(gesture?.pointer!==event.pointerId)return;
    if(eventName==='pointerup')update(event);
    end(eventName==='pointerup');event.stopImmediatePropagation();
  },{capture:true,signal});
  signal.addEventListener('abort',()=>{
    cancelAnimationFrame(frame);
    gesture?.draft.close();
    gesture=null;
  },{once:true});
  for(const control of [kind,fill,stroke,width.input,radius.input])control.onchange=()=>{sync();onChange();};
  sync();
  return {layout,sync,cancel,getState,isEditing:()=>!!gesture,
    setActive(next){active=next;if(!active)cancel();sync();},
    cycle(){kind.value=kind.value==='rectangle'?'ellipse':'rectangle';sync();onChange();}};
}
