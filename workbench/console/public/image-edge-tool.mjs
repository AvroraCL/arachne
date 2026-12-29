import {enhanceSelectMenu} from './paint-select.mjs';
import {canvasCoordinates,canvasPoint} from './image-canvas-coordinates.mjs';
import {createImageEdgeStroke,imageEdgeContains,planEdgeInspection} from './uv-selection-geometry.mjs';

export function createImageEdgeTool({stage,canvas,parameters,signal,settings={},context,apply,travel,loadMask,saveMask,onChange,onError,onHintsChange}){
  const tools=document.createElement('div');tools.className='editor-toolbar document-edge-options';tools.hidden=true;
  const notice=document.createElement('span');notice.className='document-pen-notice';
  function number(label,min,max,value){
    const row=document.createElement('label'),input=document.createElement('input');
    row.textContent=label;input.setAttribute('aria-label',label);
    Object.assign(input,{type:'number',min,max,step:1,value});
    input.dataset.scrubNumber='';input.dataset.scrubSuffix=' px';
    input.onchange=onChange;row.append(input);tools.append(row);
    return input;
  }
  const radius=number('修边半径',2,512,settings.radius??140);
  const amount=number('边缘位移',-64,64,settings.amount??-20);
  amount.title='负值收边 · 正值扩边 · 0 软化';
  const select=(label,choices,initial)=>{
    const input=document.createElement('select');
    input.setAttribute('aria-label',label);
    for(const [id,name] of choices)input.append(new Option(name,id));
    input.value=initial;tools.append(input);enhanceSelectMenu(input);
    return input;
  };
  const method=select('修边方式',[['coverage','调整覆盖'],['guided','颜色引导']],settings.method??'coverage');
  const view=select('边缘检查',[['canvas','画布'],['original','原图'],['black','黑底'],['white','白底'],['overlay','红色叠加'],['mask','蒙版']],settings.view??'canvas');
  const iconButton=(text,action)=>{
    const button=document.createElement('button');button.type='button';button.textContent=text;button.onclick=action;tools.append(button);return button;
  };
  const foreground=iconButton('取样前景',()=>setSample('foreground')),background=iconButton('取样背景',()=>setSample('background'));
  const read=iconButton('读取蒙版',()=>void editMask(loadMask)),write=iconButton('应用到蒙版',()=>void editMask(saveMask));
  const inspection=document.createElement('img');inspection.className='document-edge-inspection';inspection.alt='';inspection.hidden=true;
  stage.append(inspection);
  let previewRequest=null,previewKey='',previewUrl=null,owner=null;
  let sample=null,references={};
  function setSample(target){sample=sample===target?null:target;sync();}
  method.onchange=()=>{sample=null;sync();onChange();};
  view.onchange=()=>{sync();onChange();};
  function clearPreview(){
    previewRequest?.abort();previewRequest=null;previewKey='';inspection.hidden=true;stage.removeAttribute('data-edge-inspecting');
    if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;inspection.removeAttribute('src');}
  }
  signal.addEventListener('abort',clearPreview,{once:true});
  async function updateInspection(state){
    const source=active?state.source:state.coverageSource;
    const display=active?view.value:'coverage';
    if(!source||display==='canvas'){clearPreview();return;}
    const {origin:{id,revision,documentId},layerId,region}=source;
    const {key,body}=planEdgeInspection({id,revision,documentId,layerId,display,selection:region});
    inspection.style.width=canvas.style.width;inspection.style.height=canvas.style.height;
    inspection.style.transform=canvas.style.transform;
    inspection.style.imageRendering=canvas.style.imageRendering;
    if(key===previewKey)return;
    previewKey=key;previewRequest?.abort();
    const request=new AbortController();previewRequest=request;
    try{
      const response=await fetch('/api/projects/'+id+'/paint/image-edge-view',{
        method:'POST',signal:request.signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      if(!response.ok)throw Error((await response.json()).error);
      const blob=await response.blob();
      if(request!==previewRequest)return;
      if(previewUrl)URL.revokeObjectURL(previewUrl);
      previewUrl=URL.createObjectURL(blob);inspection.src=previewUrl;inspection.hidden=false;inspection.classList.toggle('selection-coverage',display==='coverage');stage.toggleAttribute('data-edge-inspecting',display!=='coverage');
    }catch(error){if(request===previewRequest&&!request.signal.aborted){inspection.hidden=true;stage.removeAttribute('data-edge-inspecting');onError(error);}}
  }
  async function editMask(action){
    try{
      const pending=action();
      sampling=true;sync();
      await pending;
    }
    catch(error){onError(error);}
    finally{sampling=false;sync();onChange();}
  }
  const undo=document.createElement('button'),redo=document.createElement('button');
  for(const [node,text,direction] of [[undo,'撤销修边','undo'],[redo,'重做修边','redo']]){
    node.type='button';node.textContent=text;node.onclick=()=>{travel(direction);stage.focus({preventScroll:true});sync();};
  }
  tools.append(undo,redo,notice);parameters.append(tools);
  const cursor=document.createElement('span');cursor.className='document-edge-cursor';cursor.hidden=true;stage.append(cursor);
  const ns='http://www.w3.org/2000/svg',guide=document.createElementNS(ns,'svg'),line=document.createElementNS(ns,'polyline');
  guide.setAttribute('class','document-edge-guide');guide.setAttribute('aria-hidden','true');guide.append(line);stage.append(guide);
  let active=false,gesture=null,sampling=false,lastPointer=null,cursorAvailable=false;
  signal.addEventListener('abort',()=>{gesture?.stroke.close();gesture=null;},{once:true});
  const brush=()=>({radius:radius.valueAsNumber||140,amount:Number.isFinite(amount.valueAsNumber)?amount.valueAsNumber:-20});
  const getState=()=>({...brush(),method:method.value,view:view.value});
  function sync(){
    if(signal.aborted)return;
    const state=context(),guided=method.value==='guided',available=state.usable&&state.selection&&(!guided||state.source);
    const target=state.source&&JSON.stringify([state.source.origin.id,state.source.origin.documentId,state.source.layerId]);
    if(target!==owner){owner=target;sample=null;references={};}
    foreground.hidden=background.hidden=!guided;
    foreground.setAttribute('aria-pressed',String(sample==='foreground'));
    background.setAttribute('aria-pressed',String(sample==='background'));
    foreground.textContent=references.foreground?'前景已取样':'取样前景';
    background.textContent=references.background?'背景已取样':'取样背景';
    foreground.disabled=background.disabled=!state.source||sampling||!!gesture;
    read.disabled=!state.hasMask||!state.usable||sampling||!!gesture;
    write.disabled=!state.canSaveMask||!available||sampling||!!gesture;
    void updateInspection(state);
    tools.hidden=!active;stage.toggleAttribute('data-edge-refine',active);
    notice.textContent=sampling?'正在处理…':sample?'在原图上单击取样':guided&&!state.source?'请选择要修边的图层':
      available?(guided?'沿局部边缘拖动 · 位移控制搜索范围':'沿边缘拖动 · 位移 0 可软化'):'先建立选区或读取当前蒙版';
    radius.disabled=amount.disabled=!!gesture||sampling;
    undo.disabled=sampling||!!gesture||!state.canUndo;redo.disabled=sampling||!!gesture||!state.canRedo;
    cursorAvailable=!!available;
    if(active)onHintsChange?.();
    drawGesture();
  }
  function drawGesture(){
    guide.toggleAttribute('hidden',!active||!gesture);
    cursor.hidden=!active||!cursorAvailable||sampling||!lastPointer;
    if(cursor.hidden&&!gesture)return;
    const host=stage.getBoundingClientRect(),coordinates=canvasCoordinates(canvas);
    const diameter=2*getState().radius*coordinates.width/4096;
    if(!cursor.hidden){
      cursor.style.left=lastPointer[0]-host.left+'px';cursor.style.top=lastPointer[1]-host.top+'px';
      cursor.style.width=cursor.style.height=diameter+'px';
    }
    if(gesture){
      const points=gesture.stroke.points().map(coordinates.toLocal(host));
      line.setAttribute('points',points.map(point=>point.join(',')).join(' '));
      line.setAttribute('stroke-width',diameter*1.6/2);
    }
  }
  function start(event){
    const state=context();
    if(!active||!state.usable||sampling||gesture||event.button!==0||event.target!==canvas)return;
    const point=canvasPoint(canvas,event);
    if(sample&&state.source){
      if(!imageEdgeContains(point))return;
      references[sample]=point;sample=null;
      event.preventDefault();event.stopImmediatePropagation();sync();return;
    }
    if(!state.selection||method.value==='guided'&&!state.source)return;
    const stroke=createImageEdgeStroke({point,...brush(),
      guided:method.value==='guided'?{layerId:state.source.layerId,...references}:null});
    if(!stroke)return;
    gesture={pointer:event.pointerId,stroke};
    stage.focus({preventScroll:true});stage.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopImmediatePropagation();sync();
  }
  function move(event){
    if(!active)return;
    lastPointer=[event.clientX,event.clientY];
    if(gesture?.pointer===event.pointerId){
      gesture.stroke.append(canvasPoint(canvas,event));
      event.stopImmediatePropagation();
    }
    drawGesture();
  }
  function cancel(){
    if(sample){sample=null;sync();return true;}
    if(!gesture)return false;
    const {pointer,stroke}=gesture;gesture=null;stroke.close();
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    sync();onChange();return true;
  }
  async function finish(event){
    if(gesture?.pointer!==event.pointerId)return;
    if(event.type!=='pointerup'){cancel();return;}
    move(event);
    const {stroke}=gesture;
    gesture=null;
    if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
    let operation;
    try{operation=stroke.operation();}
    finally{stroke.close();}
    const pending=apply(operation);
    if(!pending){sync();return;}
    sampling=true;sync();
    try{await pending;}finally{sampling=false;sync();onChange();}
  }
  stage.addEventListener('pointerdown',start,{signal,capture:true});
  stage.addEventListener('pointermove',move,{signal,capture:true});
  stage.addEventListener('pointerleave',()=>{lastPointer=null;drawGesture();},{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,finish,{signal,capture:true});
  function setActive(value){active=value;if(!active){cancel();sample=null;}sync();}
  function hints(){
    if(sample)return [['单击',sample==='foreground'?'取样前景':'取样背景'],['Esc','取消取样']];
    if(gesture)return [['Esc','取消修边']];
    return cursorAvailable?[['拖动','局部修边'],['滚轮','缩放']]:[['M','建立选区']];
  }
  return {sync,setActive,cancel,getState,hints,isEditing:()=>!!gesture||sampling};
}
