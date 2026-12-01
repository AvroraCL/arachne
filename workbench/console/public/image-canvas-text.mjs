import {canvasCoordinates,canvasPoint,canvasMatrix} from './image-canvas-coordinates.mjs';
import {paragraphOrigin,textDefaults,textPreviewStyle,loadProjectFont} from './image-text-style.mjs';
import {compositionKey} from './text-input.mjs';
import {imagePlacement,isMeshWarp,warpPoint} from './image-warp.mjs';
import {createCanvasTextDraft} from './uv-selection-geometry.mjs';

const inside=point=>point.every(n=>n>=0&&n<=1);

export function createImageCanvasText({stage,canvas,parameters,signal,context,preview,materialDraft,save,onChange,openProperties}){
  const form=document.createElement('form'),input=document.createElement('textarea'),status=document.createElement('output');
  form.className='document-inline-text';form.hidden=true;
  input.rows=1;input.maxLength=480;input.spellcheck=false;
  input.setAttribute('aria-label','画布文字');input.placeholder='输入文字';
  status.setAttribute('role','alert');status.className='document-inline-text-status';status.hidden=true;
  const overflow=document.createElement('span');
  overflow.className='document-inline-text-overflow';overflow.textContent='＋';overflow.hidden=true;
  overflow.title='文字超出段落框，请在文字设置中加高段落框';
  const resize=document.createElement('span');
  resize.className='document-inline-text-resize';resize.title='拖动调整段落框';
  resize.setAttribute('aria-hidden','true');resize.hidden=true;
  form.append(input,overflow,resize);stage.append(form,status);
  const tools=document.createElement('div');tools.className='editor-toolbar document-type-tools';tools.hidden=true;
  const hint=document.createElement('span');hint.textContent='单击输入文字 · 拖动建立段落框';
  const meshHint=document.createElement('span');meshHint.textContent='在输入框修改文字，画布实时预览网格变形';
  meshHint.hidden=true;
  function button(label,action){
    const item=document.createElement('button');item.type='button';item.textContent=label;item.onclick=action;return item;
  }
  const apply=button('应用文字',commit),cancel=button('取消文字',close);
  const properties=button('文字设置…',()=>{
    const state=context();
    if(state.layer?.text)openProperties(state.origin,state.layer);
  });
  tools.append(hint,apply,cancel,properties,meshHint);parameters.append(tools);
  let session=null,drag=null,resizing=null,previewTimer=null,composing=false;
  const meshEditing=()=>isMeshWarp(session?.layer?.warp);
  function queueTextPreview(){
    clearTimeout(previewTimer);
    if(!session?.layer||composing)return;
    const current=session;
    previewTimer=setTimeout(()=>{
      if(session!==current||current.saving)return;
      const draft={op:'image',documentId:current.state.origin.documentId,
        textDraft:{layerId:current.layer.id,content:input.value,box:current.frame.paragraph??undefined}};
      if(meshEditing())preview(draft);
      materialDraft(draft);
    },120);
  }
  signal.addEventListener('abort',()=>{
    clearTimeout(previewTimer);
    session?.draft.close();drag?.draft.close();
    session=drag=resizing=null;
  },{once:true});
  function layout(){
    const state=context();
    tools.hidden=!state.active&&!session;
    apply.hidden=cancel.hidden=!session;
    hint.hidden=!!session;
    meshHint.hidden=!meshEditing();
    properties.hidden=!!session||!state.layer?.text;
    properties.disabled=!state.editable;
    form.hidden=!session&&!drag?.boxed;
    if(form.hidden)return;
    const style=session?.style??textDefaults;
    const bounds=stage.getBoundingClientRect(),at=canvasCoordinates(canvas).toLocal(bounds);
    const frame=(session??drag).draft.command({action:'layout',canvas:canvasMatrix(at),
      stage:[bounds.width,bounds.height],scroll:input.scrollHeight});
    if(session)session.frame=frame;
    const {width,height,paragraph:box,transform}=frame;
    form.style.transform=transform;
    form.toggleAttribute('data-mesh-edit',meshEditing());
    form.style.width=width+'px';form.style.height=height+'px';
    form.toggleAttribute('data-paragraph',!!box);
    input.hidden=!session;resize.hidden=!box||!session;
    input.wrap=box?'soft':'off';
    const {backgroundClip,backgroundImage,...ink}=textPreviewStyle(style,1,session?.state.fonts);
    Object.assign(input.style,ink,{color:style.effects?.gradient?.start??ink.color});
    input.style.height=box?'100%':'auto';
    if(!box&&session)input.style.height=Math.max(style.fontSize*1.4,input.scrollHeight)+'px';
    overflow.hidden=!box||!session||input.scrollHeight<=input.clientHeight+1;
    form.classList.toggle('is-sizing',!session);
  }
  async function open(state,layer,point,box){
    const style={...textDefaults,color:state.color,...layer?.text,...(box?{box}:{})};
    if(state.fonts[style.font]){
      try{await loadProjectFont(state.origin.id,style.font,state.fonts[style.font]);}
      catch(error){status.textContent=error.message;status.hidden=false;return;}
      const current=context();
      if(signal.aborted||session||!current.usable||!current.active||current.origin.revision!==state.origin.revision||
         current.origin.id!==state.origin.id||current.layer?.id!==layer?.id)return;
    }
    const dimensions=layer&&state.assets[layer.asset],placement=layer&&imagePlacement(layer,state.assets);
    const offset=layer?.textOrigin??(layer?.text.box?paragraphOrigin(layer.text):[0,0]);
    const draft=createCanvasTextDraft({point,fontSize:style.fontSize,paragraph:style.box,original:layer?.text.content,
      raster:dimensions&&placement?{dimensions:[dimensions.width,dimensions.height],placement:Array.from(placement.parameters),
        offset,warp:layer.warp}:null});
    session={state,layer,style,draft,saving:false};
    input.value=style.content;
    status.hidden=true;
    if(layer&&!meshEditing())preview({op:'image',action:'updateLayer',documentId:state.origin.documentId,layerId:layer.id,patch:{visible:false}});
    layout();
    input.focus({preventScroll:true});
    if(layer)input.select();
    onChange();
  }
  function close(){
    if(!session||session.saving)return false;
    clearTimeout(previewTimer);composing=false;
    const edited=session.layer,pointer=resizing;
    session.draft.close();
    session=null;resizing=null;status.hidden=true;
    if(pointer!==null&&stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    if(edited){preview(null);materialDraft(null);}
    layout();stage.focus({preventScroll:true});onChange();
    return true;
  }
  async function commit(){
    if(!session||session.saving)return;
    const editing=session,{state,style,layer,draft}=editing;
    const plan=draft.command({action:'commit',content:input.value});
    if(plan.action==='close'){close();return;}
    if(plan.action==='empty'){
      status.textContent='请输入文字，或按 Esc 保留原文字';status.hidden=false;
      return;
    }
    clearTimeout(previewTimer);
    status.hidden=true;
    session.saving=true;input.disabled=apply.disabled=cancel.disabled=true;
    try{
      const {point,content,box}=plan;
      await save(state.origin,layer,layer?undefined:{...state.insertion,x:point[0],y:point[1],anchor:'start'},
        {...style,content,box:box??undefined});
      if(session===editing){editing.saving=false;close();}
    }catch(error){
      if(session===editing){editing.saving=false;status.textContent=error.message;status.hidden=false;queueTextPreview();}
    }finally{
      input.disabled=apply.disabled=cancel.disabled=false;
      if(session)input.focus({preventScroll:true});
    }
  }
  form.onsubmit=event=>{event.preventDefault();void commit();};
  input.oninput=()=>{status.hidden=true;layout();queueTextPreview();};
  input.addEventListener('compositionstart',()=>{composing=true;clearTimeout(previewTimer);},{signal});
  input.addEventListener('compositionend',()=>{composing=false;queueTextPreview();},{signal});
  input.addEventListener('keydown',event=>{
    if(composing||compositionKey(event))return;
    if(event.key==='Escape'||event.key==='Enter'&&(event.metaKey||event.ctrlKey)){
      event.preventDefault();event.stopPropagation();
      if(event.key==='Escape')close();else void commit();
    }
  },{signal});
  resize.addEventListener('pointerdown',event=>{
    if(event.button!==0||!session||session.saving||resizing!==null)return;
    const ready=session.draft.command({action:'resizeStart',scale:session.frame.scale,
      point:canvasPoint(canvas,event),client:[event.clientX,event.clientY]});
    if(!ready)return;
    resizing=event.pointerId;
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopPropagation();
  },{signal});
  function resizeBox(event){
    if(resizing!==event.pointerId)return;
    session.draft.command({action:'resize',point:canvasPoint(canvas,event),client:[event.clientX,event.clientY]});
    layout();
    queueTextPreview();
  }
  stage.addEventListener('pointermove',resizeBox,{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event=>{
    if(resizing!==event.pointerId)return;
    const keep=type==='pointerup';
    if(keep)resizeBox(event);
    session.draft.command({action:'resizeEnd',keep});
    if(!keep){layout();queueTextPreview();}
    resizing=null;
    if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
  },{signal});
  stage.addEventListener('pointerdown',event=>{
    const state=context();
    if(!state.active||session||drag||!state.usable||event.button!==0||event.target!==canvas)return;
    const start=canvasPoint(canvas,event);
    if(!inside(start))return;
    const layer=state.layer;
    if(!event.shiftKey&&state.editable&&layer?.visible&&layer.text){
      const placement=imagePlacement(layer,state.assets);
      const target=placement&&warpPoint(layer.warp,placement.toLayer(start),true);
      if(target&&inside(target)){open(state,layer,start);event.preventDefault();event.stopImmediatePropagation();return;}
    }
    if(!state.canInsert)return;
    drag={draft:createCanvasTextDraft({point:start,fontSize:textDefaults.fontSize}),
      boxed:false,client:[event.clientX,event.clientY],pointer:event.pointerId};
    stage.setPointerCapture(event.pointerId);
    stage.focus({preventScroll:true});
    event.preventDefault();event.stopImmediatePropagation();
  },{signal});
  function updateDrag(event){
    if(drag?.pointer!==event.pointerId)return;
    drag.boxed=drag.draft.command({action:'draw',point:canvasPoint(canvas,event),
      distance:Math.hypot(event.clientX-drag.client[0],event.clientY-drag.client[1])});
    layout();
  }
  stage.addEventListener('pointermove',updateDrag,{signal});
  function endDrag(event){
    if(drag?.pointer!==event.pointerId)return;
    if(event.type==='pointerup')updateDrag(event);
    const {point,box}=drag.draft.command({action:'placement'});
    drag.draft.close();drag=null;
    if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
    const state=context();
    if(event.type==='pointerup'&&state.active&&state.usable&&state.canInsert)open(state,null,point,box);
    else layout();
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,endDrag,{signal});
  function cancelEdit(){
    if(!drag)return close();
    const {draft,pointer}=drag;drag=null;draft.close();
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    layout();return true;
  }
  return {layout,cancel:cancelEdit,isEditing:()=>!!session||!!drag};
}
