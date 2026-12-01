import {canvasCoordinates,canvasPoint} from './image-canvas-coordinates.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {chromeButton} from './area-chrome.mjs';
import {maskTransformIdentity} from './image-documents.mjs';
import {mapImageMaskPoints} from './image-warp.mjs';
import {createGradientDraft,mapImageSpaceGeometry,planImageGradient} from './uv-selection-geometry.mjs';

const svgNS='http://www.w3.org/2000/svg';
const sameOrigin=(a,b)=>a.id===b.id&&a.revision===b.revision&&a.documentId===b.documentId&&a.layerId===b.layerId&&a.target===b.target;
export function createImageGradientTool({stage,canvas,parameters,signal,context,preview,commit,settings={},onChange}){
  const options=document.createElement('div');
  options.className='editor-toolbar document-gradient-options';
  options.hidden=true;
  function select(label,entries){
    const control=document.createElement('select');
    control.setAttribute('aria-label',label);
    control.append(...entries.map(([value,text])=>new Option(text,value)));
    options.append(control);
    enhanceSelectMenu(control);
    return control;
  }
  const swatch=document.createElement('span');
  swatch.className='document-gradient-swatch';swatch.setAttribute('aria-hidden','true');
  options.append(swatch);
  const shape=select('渐变形状',[['linear','线性'],['radial','径向']]);
  const preset=select('渐变颜色',[['pair','前景色到背景色'],['fade','前景色到透明']]);
  const reverse=chromeButton(document.createElement('button'),'invert','反转渐变');
  reverse.type='button';options.append(reverse);
  parameters.append(options);

  const guide=document.createElementNS(svgNS,'svg');
  guide.classList.add('document-gradient-guide');
  guide.setAttribute('aria-hidden','true');
  guide.setAttribute('hidden','');
  const line=document.createElementNS(svgNS,'path');
  const stroke=line.cloneNode(),startNode=document.createElementNS(svgNS,'circle'),endNode=startNode.cloneNode();
  for(const node of [startNode,endNode])node.setAttribute('r','5');
  startNode.dataset.gradientHandle='start';endNode.dataset.gradientHandle='end';
  stroke.classList.add('gradient-guide-shadow');
  guide.append(stroke,line,startNode,endNode);
  stage.append(guide);

  let active=false,gesture=null,frame=0;
  let preferences={kind:settings.kind==='radial'?'radial':'linear',fade:settings.fade===true,flip:settings.flip===true};
  const isMask=state=>state.origin.target==='mask';
  const currentGradient=state=>isMask(state)?state.layer?.maskGradient:state.layer?.gradient;
  function displayGradient(state,gradient=currentGradient(state)){
    if(!gradient)return gradient;
    const to=state.layer?.gradientTransform;
    const points=[gradient.start,gradient.end];
    const [start,end]=isMask(state)?mapImageMaskPoints(state.layer,gradient,points):
      to?mapImageSpaceGeometry(points,maskTransformIdentity,to):points;
    return {...gradient,start,end};
  }
  function target(state,layerId){
    return {documentId:state.origin.documentId,layerId,mask:isMask(state),maskSpace:state.layer?.maskTransform,
      maskWarps:state.layer?.maskWarpSteps?.length??0};
  }
  function configure(change){
    const state=context(),previous=currentGradient(state);
    const result=planImageGradient({action:'configure',change,settings:preferences,colors:state.colors,previous,
      target:previous?target(state,state.layer.id):null,editable:state.enabled&&!state.layer?.locked&&!gesture});
    preferences=result.settings;
    if(result.operation)void commit(result.operation,state.origin,false);
    onChange();sync();
  }
  shape.onchange=()=>configure({setting:'shape',kind:shape.value});
  preset.onchange=()=>configure({setting:'preset',fade:preset.value==='fade'});
  reverse.onclick=()=>configure({setting:'reverse'});

  function layout(){
    const gradient=gesture?gesture.view:displayGradient(context());
    const visible=active&&!!gradient&&!canvas.hidden;
    guide.toggleAttribute('hidden',!visible);
    if(!visible)return;
    const at=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const [a,b]=[at(gradient.start),at(gradient.end)];
    const path='M'+a.join(' ')+'L'+b.join(' ');
    for(const pathElement of [line,stroke])pathElement.setAttribute('d',path);
    [startNode,endNode].forEach((node,i)=>{
      const [x,y]=i?b:a;
      node.setAttribute('cx',x);node.setAttribute('cy',y);
      node.style.fill=gradient.colors[i];
    });
  }
  function sync(){
    const state=context(),current=currentGradient(state);
    const gradient=gesture?gesture.view:current||planImageGradient({action:'style',settings:preferences,colors:state.colors});
    if(gesture&&!sameOrigin(state.origin,gesture.origin)){cancel();return;}
    const disabled=!state.enabled||!!((isMask(state)||current)&&state.layer?.locked)||!!gesture;
    shape.disabled=preset.disabled=reverse.disabled=disabled;
    shape.value=gradient.kind;
    preset.value=gradient.alpha.some(alpha=>alpha<1)?'fade':'pair';
    syncSelectMenu(shape);syncSelectMenu(preset);
    reverse.setAttribute('aria-pressed',String(!current&&preferences.flip));
    const colors=gradient.colors.map((color,i)=>color+Math.round(gradient.alpha[i]*255).toString(16).padStart(2,'0'));
    swatch.style.setProperty('--gradient-preview',`linear-gradient(90deg,${colors.join(',')})`);
    layout();
  }
  function update(event){
    const current=gesture;
    current.view=current.draft.move(canvasPoint(canvas,event),event.shiftKey);
    layout();
    if(current.view.usable&&!frame)frame=requestAnimationFrame(()=>{
      frame=0;
      if(gesture===current&&current.view.usable){
        current.previewed=true;
        preview(current.draft.operation(false));
      }
    });
  }
  function pointerDown(event){
    const state=context();
    if(!active||!state.enabled||event.button!==0||gesture)return;
    const box=canvasCoordinates(canvas);
    if(!box.width||!box.height)return;
    const previous=currentGradient(state),mask=isMask(state),layer=mask||previous?state.layer:null;
    if(layer?.locked)return;
    const draft=createGradientDraft({target:target(state,layer?.id||crypto.randomUUID()),
      settings:preferences,colors:state.colors,selection:state.selection,previous,
      history:mask?layer?.maskWarpSteps:undefined,grabbed:event.target.dataset?.gradientHandle,
      point:box.fromClient(event.clientX,event.clientY),width:box.width,
      space:layer?.gradientTransform,insertion:layer?null:state.insertion});
    if(!draft)return;
    gesture={draft,view:draft.view(),origin:state.origin,pointer:event.pointerId,previewed:false};
    stage.setAttribute('data-gradient-dragging','');
    stage.focus({preventScroll:true});stage.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopImmediatePropagation();
    sync();
  }
  function finish(write){
    if(!gesture)return false;
    const current=gesture;gesture=null;
    stage.removeAttribute('data-gradient-dragging');
    cancelAnimationFrame(frame);frame=0;
    if(stage.hasPointerCapture(current.pointer))stage.releasePointerCapture(current.pointer);
    const operation=write?current.draft.operation(true):null;
    current.draft.close();
    if(operation)void commit(operation,current.origin,operation.action==='addLayer');
    else if(current.previewed)preview(null);
    sync();return true;
  }
  function cancel(){return finish(false);}
  signal.addEventListener('abort',cancel,{once:true});
  stage.addEventListener('pointerdown',pointerDown,{signal,capture:true});
  stage.addEventListener('pointermove',event=>{
    if(event.pointerId!==gesture?.pointer)return;
    update(event);event.stopImmediatePropagation();
  },{signal,capture:true});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event=>{
    if(event.pointerId!==gesture?.pointer)return;
    if(type==='pointerup')update(event);
    finish(type==='pointerup');event.stopImmediatePropagation();
  },{signal,capture:true});
  return {setActive(value){
    active=value;options.hidden=!active;stage.toggleAttribute('data-gradient-tool',active);
    if(!active)cancel();
    sync();
  },sync,layout,cancel,isEditing:()=>!!gesture,getState:()=>({...preferences})};
}
