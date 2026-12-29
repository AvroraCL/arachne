import {canvasCoordinates,canvasPoint,canvasMatrix} from './image-canvas-coordinates.mjs';
import {paragraphOrigin,textDefaults,textPreviewStyle,loadProjectFont} from './image-text-style.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {compositionKey} from './text-input.mjs';
import {imagePlacement,isMeshWarp,warpPoint} from './image-warp.mjs';
import {createCanvasTextDraft} from './uv-selection-geometry.mjs';
import {layerTreeRows} from './paint-layer-tree.mjs';

const inside=point=>point.every(n=>n>=0&&n<=1);

// Use the same top-to-bottom traversal as the Layers panel, including collapsed
// groups. The text tool also accepts spaces between letters and paragraph lines.
function textAt(state,point){
  if(!state.layers.some(layer=>layer.text))return [];
  // Keep explicit editing in the Layers panel available. For canvas hits,
  // inherit hidden ancestors just like an eye toggle, including zero opacity
  // and a fully black mask without any strokes, gradient or bitmap.
  const layers=state.layers.map(layer=>{
    const hidden=layer.maskEnabled&&layer.maskBase===0&&(layer.maskDensity??1)===1&&
      !layer.maskStrokes?.length&&!layer.maskGradient&&!layer.maskRaster;
    return hidden||layer.opacity===0?{...layer,visible:false}:layer;
  });
  const candidates=[],byId=new Map(layers.map(layer=>[layer.id,layer]));
  for(const {layer,visible,lockOwner} of layerTreeRows(layers)){
    if(!layer.text||!visible)continue;
    const placement=imagePlacement(layer,state.assets);
    const target=placement&&warpPoint(layer.warp,placement.toLayer(point),true);
    if(!target||!inside(target))continue;
    let masked=false;
    for(let item=layer;item;item=byId.get(item.parentId)){
      if(item.maskEnabled&&item.maskDensity!==0&&(item.maskStrokes?.length||item.maskGradient||item.maskRaster)){
        masked=true;break;
      }
    }
    candidates.push({layer,lockOwner,masked});
    if(!masked)break;
  }
  return candidates;
}

// The first press lands on the canvas before a textarea exists. Let the
// browser shape the same text under the same transform to locate that caret.
function caretProbe(input){
  const mirror=document.createElement('div'),style=getComputedStyle(input);
  for(const key of ['font','fontFamily','fontSize','fontWeight','fontStyle','fontOpticalSizing','lineHeight',
    'letterSpacing','whiteSpace','overflowWrap','textAlign','direction','tabSize'])mirror.style[key]=style[key];
  Object.assign(mirror.style,{position:'absolute',inset:'0',width:input.clientWidth+'px',opacity:'0',
    overflow:'hidden',pointerEvents:'auto',userSelect:'text'});
  mirror.textContent=input.value;
  input.parentElement.append(mirror);
  mirror.scrollTop=input.scrollTop;mirror.scrollLeft=input.scrollLeft;
  return {remove:()=>mirror.remove(),at({clientX,clientY}){
    const caret=document.caretPositionFromPoint?.(clientX,clientY)??document.caretRangeFromPoint?.(clientX,clientY);
    if(caret&&(caret.offsetNode??caret.startContainer)===mirror.firstChild)return caret.offset??caret.startOffset;
    return input.value.length;
  }};
}

export function createImageCanvasText({stage,canvas,parameters,signal,context,activate,preview,materialDraft,save,onChange,onHintsChange,openProperties}){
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
  const hint=document.createElement('span');hint.textContent='点文字编辑 · 点空白新建 · 拖动创建段落';
  const meshHint=document.createElement('span');meshHint.textContent='在输入框修改文字，画布实时预览网格变形';
  meshHint.hidden=true;
  function button(label,action){
    const item=document.createElement('button');item.type='button';item.textContent=label;item.onclick=action;return item;
  }
  const apply=button('应用文字',commit),cancel=button('取消文字',()=>{
    if(!waiting)return close();
    cancelGesture();stage.focus({preventScroll:true});
  });
  apply.title='应用文字 · Ctrl / ⌘ + Enter';cancel.title='放弃本次编辑 · Esc';
  const edit=button('编辑文字',()=>editLayer(context().layer));
  const properties=button('文字设置',async()=>{
    if(session&&!await commit())return;
    const state=context();
    if(!signal.aborted&&state.editable)openProperties(state.origin,state.layer);
  });
  tools.append(edit,properties,apply,cancel,hint,meshHint);parameters.append(tools);
  let session=null,drag=null,resizing=null,previewTimer=null,composing=false,selecting=null,waiting=null;
  function endSelection(){
    selecting?.probe.remove();
    selecting=null;
  }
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
    endSelection();
    waiting?.controller?.abort();session?.draft.close();drag?.draft.close();
    session=drag=resizing=null;
  },{once:true});
  function layout(){
    const state=context();
    if(!session&&(!state.active||status.dataset.lockRevision!==String(state.origin.revision)))status.hidden=true;
    tools.hidden=!state.active&&!session;
    const loading=waiting?.kind==='font'||waiting?.kind==='mask';
    apply.hidden=!session;
    cancel.hidden=!session&&!loading;
    hint.hidden=!!session&&resizing===null;
    hint.textContent=waiting?.kind==='mask'?'正在检查文字蒙版…':loading?'正在载入工程字体…':resizing!==null?'Esc 取消段落框调整':'点文字编辑 · 点空白新建 · 拖动创建段落';
    meshHint.hidden=!meshEditing();
    properties.hidden=session?!session.layer&&!input.value.trim():!state.layer?.text;
    properties.disabled=loading||(session?session.saving:!state.editable);
    edit.hidden=!!session||properties.hidden||!state.layer?.visible;
    edit.disabled=loading||!state.editable;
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
    const overlay=session?.layer?.styles?.overlay;
    Object.assign(input.style,ink,{color:overlay?.enabled?overlay.color:style.effects?.gradient?.start??ink.color});
    input.style.height=box?'100%':'auto';
    if(!box&&session){
      if(!meshEditing()&&session.layer&&style.align!=='left'){
        // The default editing box is wider than a short line. Align to
        // the actual text advance so the caret remains on the artwork.
        form.style.width='1px';
        const advance=input.scrollWidth+1;
        form.style.width=advance+'px';
        input.scrollLeft=0;
        const {textBaseline,textOrigin}=session.layer;
        if(textBaseline&&textOrigin){
          // SVG has a fixed alphabetic anchor, including after typing.
          const offset=textBaseline[0]-textOrigin[0]-advance*(style.align==='center'?.5:1);
          form.style.transform=transform+' translateX('+offset+'px)';
        }
      }else if(!meshEditing()&&input.scrollWidth>input.clientWidth)form.style.width=(input.scrollWidth+2)+'px';
      const {layer,state}=session;
      if(!meshEditing()&&layer?.textOrigin&&layer.text.font&&!style.leading&&!style.effects?.shadow&&
         !/[\r\n]/.test(layer.text.content)&&!/[\r\n]/.test(input.value)){
        // Match the native ascent + descent for a single line. Smaller
        // rasters have a padded 41 px minimum and cannot supply metrics.
        const raster=state.assets[layer.asset];
        if(raster?.height>41)input.style.lineHeight=(raster.height-2*layer.textOrigin[1])+'px';
      }
      input.style.height=Math.max(style.fontSize*1.4,input.scrollHeight)+'px';
    }
    overflow.hidden=!box||!session||input.scrollHeight<=input.clientHeight+1;
    form.classList.toggle('is-sizing',!session);
  }
  async function open(state,layer,point,box,event){
    const style={...textDefaults,color:state.color,...layer?.text,...(box?{box}:{})};
    if(state.fonts[style.font]){
      // The font promise can be shared by several attempts. Only the
      // current edit may open a textarea or report a delayed failure.
      const request=waiting={kind:'font'};
      stage.focus({preventScroll:true});layout();onHintsChange();
      let failure;
      try{await loadProjectFont(state.origin.id,style.font,state.fonts[style.font]);}
      catch(error){failure=error;}
      if(signal.aborted||waiting!==request)return;
      waiting=null;layout();onHintsChange();
      if(failure){status.textContent=failure.message;status.hidden=false;return;}
      const current=context();
      if(signal.aborted||session||!current.usable||!current.active||current.origin.revision!==state.origin.revision||
         current.origin.id!==state.origin.id||current.origin.documentId!==state.origin.documentId||current.layer?.id!==layer?.id)return;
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
    if(layer&&!style.box&&style.align!=='left'&&!meshEditing()&&document.fonts?.status==='loading'){
      const current=session;
      void document.fonts.ready.then(()=>{if(!signal.aborted&&session===current)layout();});
    }
    input.focus({preventScroll:true});
    onChange();
    if(layer&&event&&!meshEditing()){
      const probe=caretProbe(input),start=probe.at(event);
      input.setSelectionRange(start,start);
      if(stage.hasPointerCapture(event.pointerId))selecting={pointer:event.pointerId,start,probe};
      else probe.remove();
    }else if(layer)input.select();
  }
  function editLayer(layer,event){
    if(!layer?.text||session||drag||waiting||!context().usable)return false;
    activate(layer.id);
    const state=context();
    if(!state.active||!state.editable||!state.layer.visible||state.layer.id!==layer.id)return false;
    void open(state,state.layer,[layer.x,layer.y],null,event);
    return true;
  }
  function editHit(hit,state,event){
    if(hit.lockOwner){
      status.dataset.lockRevision=state.origin.revision;
      status.textContent='请先解锁「'+hit.lockOwner.name+'」再编辑文字';status.hidden=false;
      return true;
    }
    return editLayer(hit.layer,event);
  }
  async function pickMasked(state,point,candidates,event){
    const {origin}=state,request=waiting={kind:'mask',controller:new AbortController(),pointer:event?.pointerId};
    stage.focus({preventScroll:true});layout();onHintsChange();
    let result,error;
    try{
      const response=await fetch('/api/projects/'+origin.id+'/paint/image-layout-probe',{method:'POST',
        headers:{'Content-Type':'application/json'},signal:request.controller.signal,
        body:JSON.stringify({revision:origin.revision,documentId:origin.documentId,point,
          layerIds:candidates.map(hit=>hit.layer.id),resolution:512,nativePixel:true,textMasks:true,allHits:true})});
      if(response.status!==204){
        result=await response.json();
        if(!response.ok||!Array.isArray(result.hits))throw Error(result.error||'无法检查文字蒙版');
      }
    }catch(e){error=e;}
    if(signal.aborted||waiting!==request)return;
    waiting=null;layout();onHintsChange();
    const current=context(),next=current.origin;
    if(!current.usable||current.active!==state.active||current.pendingHit||origin.id!==next.id||
       origin.documentId!==next.documentId||origin.revision!==next.revision||origin.layerId!==next.layerId||
       origin.target!==next.target)return;
    if(error){status.dataset.lockRevision=next.revision;status.textContent=error.message;status.hidden=false;return;}
    if(!result)return;
    const hit=candidates.find(({layer})=>result.hits.includes(layer.id));
    if(hit)editHit(hit,current,event);
    else if(current.active&&current.canInsert)void open(current,null,point);
  }
  function editAt(point,event){
    const state=context();
    if(!state.usable||session||drag||waiting)return false;
    const candidates=textAt(state,point),hit=candidates[0];
    if(!hit)return false;
    if(event?.type==='pointerdown')stage.setPointerCapture(event.pointerId);
    if(!hit.masked)return editHit(hit,state,event);
    void pickMasked(state,point,candidates,event);
    return true;
  }
  stage.addEventListener('pointermove',event=>{
    if(selecting?.pointer!==event.pointerId||!session)return;
    const end=selecting.probe.at(event),{start}=selecting;
    input.setSelectionRange(Math.min(start,end),Math.max(start,end),end<start?'backward':'forward');
  },{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event=>{
    if(type==='pointercancel'&&waiting?.kind==='mask'&&waiting.pointer===event.pointerId)cancelGesture();
    if(selecting?.pointer===event.pointerId)endSelection();
  },{signal});
  function close(){
    if(!session||session.saving)return false;
    clearTimeout(previewTimer);composing=false;
    const edited=session.layer,pointer=resizing;
    session.draft.close();
    endSelection();
    session=null;resizing=null;status.hidden=true;
    if(pointer!==null&&stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    if(edited){preview(null);materialDraft(null);}
    layout();stage.focus({preventScroll:true});onChange();
    return true;
  }
  async function commit(){
    if(!session||session.saving||composing||resizing!==null)return false;
    const editing=session,{state,style,layer,draft}=editing;
    const plan=draft.command({action:'commit',content:input.value});
    if(plan.action==='close')return close();
    if(plan.action==='empty'){
      status.textContent='请输入文字，或按 Esc 保留原文字';status.hidden=false;
      input.focus({preventScroll:true});
      return false;
    }
    clearTimeout(previewTimer);
    status.hidden=true;
    session.saving=true;input.disabled=apply.disabled=cancel.disabled=true;
    try{
      const {point,content,box}=plan;
      await save(state.origin,layer,layer?undefined:{...state.insertion,x:point[0],y:point[1],anchor:'start'},
        {...style,content,box:box??undefined});
      if(session===editing){editing.saving=false;return close();}
    }catch(error){
      if(session===editing){editing.saving=false;status.textContent=error.message;status.hidden=false;queueTextPreview();}
    }finally{
      input.disabled=apply.disabled=cancel.disabled=false;
      if(session)input.focus({preventScroll:true});
    }
  }
  form.onsubmit=event=>{event.preventDefault();void commit();};
  input.oninput=()=>{status.hidden=true;layout();queueTextPreview();};
  input.addEventListener('compositionstart',()=>{composing=true;clearTimeout(previewTimer);onHintsChange();},{signal});
  input.addEventListener('compositionend',()=>{composing=false;queueTextPreview();onHintsChange();},{signal});
  input.addEventListener('wheel',event=>{
    // Keep scrolling in an overflowing paragraph even at its first or last line.
    if(!event.ctrlKey&&!event.metaKey&&input.scrollHeight>input.clientHeight+1)event.stopPropagation();
  },{passive:true,signal});
  input.addEventListener('keydown',event=>{
    if(composing||compositionKey(event))return;
    if(event.key==='Escape'||event.key==='Enter'&&(event.metaKey||event.ctrlKey)){
      event.preventDefault();event.stopPropagation();
      if(event.repeat)return;
      if(event.key==='Escape')cancelEdit();else void commit();
    }
  },{signal});
  resize.addEventListener('pointerdown',event=>{
    if(event.button!==0||!session||session.saving||resizing!==null)return;
    const ready=session.draft.command({action:'resizeStart',scale:session.frame.scale,
      point:canvasPoint(canvas,event),client:[event.clientX,event.clientY]});
    if(!ready)return;
    resizing=event.pointerId;layout();onHintsChange();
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
  function endResize(keep){
    const pointer=resizing;
    resizing=null;
    session.draft.command({action:'resizeEnd',keep});
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    layout();queueTextPreview();onHintsChange();
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event=>{
    if(resizing!==event.pointerId)return;
    if(type==='pointerup')resizeBox(event);
    endResize(type==='pointerup');
  },{signal});
  stage.addEventListener('pointerdown',event=>{
    const state=context();
    if(!state.active||drag||waiting||event.button!==0||(event.target!==canvas&&event.target!==stage))return;
    if(session){
      event.preventDefault();event.stopImmediatePropagation();
      void commit();return;
    }
    if(!state.usable||event.target!==canvas)return;
    const start=canvasPoint(canvas,event);
    if(!inside(start))return;
    status.hidden=true;
    if(!state.pendingHit&&!event.shiftKey&&editAt(start,event)){
      event.preventDefault();event.stopImmediatePropagation();return;
    }
    if(!state.canInsert)return;
    drag={draft:createCanvasTextDraft({point:start,fontSize:textDefaults.fontSize}),
      pending:state.pendingHit,origin:state.origin,forceNew:event.shiftKey,boxed:false,client:[event.clientX,event.clientY],pointer:event.pointerId};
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
  async function endDrag(event){
    if(drag?.pointer!==event.pointerId)return;
    if(event.type==='pointerup')updateDrag(event);
    const {point,box}=drag.draft.command({action:'placement'});
    const {pending,origin,forceNew}=drag;
    drag.draft.close();drag=null;
    if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
    if(event.type!=='pointerup'){layout();return;}
    if(pending){
      waiting=origin;layout();onHintsChange();
      let saved;
      try{saved=await pending;}catch{} // The layer panel reports a failed write.
      if(signal.aborted||waiting!==origin)return;
      waiting=null;onHintsChange();
      const state=context(),next=state.origin;
      if(!saved||!state.active||!state.usable||state.pendingHit||saved.revision!==next.revision||
         next.id!==origin.id||next.documentId!==origin.documentId||next.layerId!==origin.layerId||next.target!==origin.target)return;
      if(!forceNew&&!box&&editAt(point,event))return;
    }
    const state=context();
    if(state.active&&state.usable&&state.canInsert)open(state,null,point,box);
    else layout();
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,endDrag,{signal});
  function cancelGesture(){
    if(waiting){waiting.controller?.abort();waiting=null;layout();onHintsChange();return true;}
    if(resizing!==null){endResize(false);return true;}
    if(!drag)return false;
    const {draft,pointer}=drag;drag=null;draft.close();
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    layout();return true;
  }
  function cancelEdit(){return cancelGesture()||close();}
  window.addEventListener('blur',()=>{endSelection();cancelGesture();},{signal});
  function hints(){
    if(waiting)return [['Esc',waiting.kind==='mask'?'取消蒙版取样':waiting.kind==='font'?'取消等待字体':'取消等待图层']];
    if(resizing!==null)return [['Esc','取消段落框调整']];
    if(composing)return [['输入法','确认或取消候选']];
    if(session)return [[menuShortcut('Mod+Enter'),'应用文字'],['Enter','换行'],['Esc','取消文字']];
    return [['单击','编辑或新建'],['拖动','新建段落'],['Shift+单击','新建文字']];
  }
  const canZoom=()=>!!session&&!session.saving&&!composing&&!selecting&&resizing===null;
  return {layout,editAt,editLayer,commit,hints,canZoom,cancel:cancelEdit,isEditing:()=>!!session||!!drag||!!waiting};
}
