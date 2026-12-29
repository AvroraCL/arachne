import {compositionKey} from './text-input.mjs';
import {canvasCoordinates,canvasPoint} from './image-canvas-coordinates.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {createImagePenSession} from './uv-selection-geometry.mjs';

const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text)node.textContent=text;return node;};
const svg=(tag,cls)=>{const node=document.createElementNS('http://www.w3.org/2000/svg',tag);if(cls)node.setAttribute('class',cls);return node;};
const modifier=event=>event.metaKey||event.ctrlKey;
const emptyView={id:'',name:'',selected:null,building:false,closed:false,count:0};
const emptyPaths=[];

export function createImagePenTool({stage,canvas,parameters,signal,context,save,remove,select,onError,onChange,onHintsChange}){
  const tools=el('div','editor-toolbar document-pen-options'),notice=el('output','document-pen-notice');
  const saved=el('select');saved.setAttribute('aria-label','钢笔路径');
  const name=el('input');name.type='text';name.maxLength=100;name.placeholder='路径名称';name.setAttribute('aria-label','路径名称');
  const selectionMode=el('select');selectionMode.setAttribute('aria-label','路径选区模式');
  selectionMode.append(new Option('新建选区','replace'),new Option('添加到选区','add'),
    new Option('从选区减去','subtract'),new Option('与选区相交','intersect'));
  function button(label,action){
    const node=el('button','',label);node.type='button';node.onclick=action;return node;
  }
  const create=button('新建路径',()=>{finish();load('');stage.focus({preventScroll:true});});
  const end=button('结束开放路径',finish),close=button('闭合路径',closePath);
  const store=button('保存路径',storePath),trash=button('删除路径',deletePath);
  const convert=button('转为选区',makeSelection);
  tools.append(saved,create,name,end,close,store,trash,selectionMode,convert,notice);parameters.append(tools);
  enhanceSelectMenu(saved);enhanceSelectMenu(selectionMode);
  const overlay=svg('svg','document-pen-overlay'),outline=svg('path','document-pen-line'),handles=svg('g');
  overlay.setAttribute('aria-hidden','true');
  overlay.append(outline,handles);stage.append(overlay);
  const pen=createImagePenSession(signal);
  let active=false,view=emptyView,drag=null,writing=false,savedKey='',lastError='';
  let sourceOwner,sourcePaths,sourceFrozen;
  function command(action,fields){
    const {result,view:next}=pen.command({action,...fields});
    view=next??emptyView;
    if(document.activeElement!==name&&name.value!==view.name)name.value=view.name;
    return result;
  }
  function releaseDrag(){
    if(!drag)return;
    const {pointer}=drag;
    drag=null;
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
  }
  function syncDocument({owner,paths}){
    const key=owner?JSON.stringify(owner):null,frozen=writing||!!drag;
    if(paths.length===0)paths=emptyPaths;
    if(sourceOwner===key&&sourcePaths===paths&&sourceFrozen===frozen)return;
    sourceOwner=key;sourcePaths=paths;sourceFrozen=frozen;
    if(command('sync',{owner:key,paths,frozen})){
      releaseDrag();
      lastError='';
    }
  }
  function travel(direction){
    if(signal.aborted||!active||writing||drag||!command('travel',{redo:direction==='redo'}))return false;
    layout();onChange();return true;
  }
  function load(id){
    command('load',{path:context().paths.find(path=>path.id===id)});
    lastError='';layout();onChange();
  }
  saved.onchange=()=>load(saved.value);
  function commitName(){
    if(name.value!==view.name&&view.count&&!writing&&!drag){
      command('name',{name:name.value});onChange();
    }
  }
  name.onchange=commitName;
  name.onfocus=name.onblur=()=>onHintsChange?.();
  name.onkeydown=event=>{
    if(compositionKey(event)||!['Escape','Enter'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Escape')name.value=view.name;
    else commitName();
    stage.focus({preventScroll:true});
  };
  function layout(){
    if(signal.aborted)return;
    const state=context();
    syncDocument(state);
    const {id:pathId,selected,building,closed,count}=view;
    const keyForPaths=JSON.stringify(state.paths.map(({id,name})=>[id,name]));
    if(keyForPaths!==savedKey){
      savedKey=keyForPaths;saved.replaceChildren(new Option('工作路径',''),...state.paths.map(({id,name})=>new Option(name,id)));
    }
    const persisted=state.paths.some(path=>path.id===pathId);
    saved.value=persisted&&pathId?pathId:'';syncSelectMenu(saved);
    tools.hidden=!active;
    overlay.toggleAttribute('hidden',!active||!count||!state.owner);
    stage.toggleAttribute('data-image-pen',active);
    if(!active)return;
    const usable=state.enabled&&!writing;
    saved.disabled=create.disabled=!usable||!!drag;
    name.disabled=!usable||!count||!!drag;
    end.disabled=!usable||!building||!!drag;
    close.disabled=!usable||closed||count<2||!!drag;
    trash.disabled=!usable||!saved.value||!!drag;
    store.disabled=!usable||!count||!!drag;
    convert.disabled=selectionMode.disabled=!usable||!closed||!!drag;
    syncSelectMenu(saved);syncSelectMenu(selectionMode);
    notice.textContent=lastError||(closed?'拖动锚点或方向柄修整轮廓':building&&count>=2?
      '点起点或 Enter 闭合 · Esc 保留开放路径':count&&!building?'拖动锚点修整 · 单击空白新建路径':'单击加点 · 拖动拉出曲线');
    if(!count)return;
    const at=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const {anchors,controls,directions,curves}=pen.guide(count,selected);
    let path='M'+at(anchors[0]).join(',');
    for(let i=0;i<curves.length;i+=3)
      path+=' C'+curves.slice(i,i+3).map(point=>at(point).join(',')).join(' ');
    outline.setAttribute('d',path+(closed?' Z':''));
    handles.replaceChildren();
    for(const [i,anchor] of anchors.entries()){
      const [x,y]=at(anchor);
      if(i===selected)for(const [index,key] of ['incoming','outgoing'].entries()){
        if(!(directions&(1<<index)))continue;
        const [u,v]=at(controls[index]);
        const line=svg('line','document-pen-handle-line'),handle=svg('circle','document-pen-handle');
        for(const [attr,value] of Object.entries({x1:x,y1:y,x2:u,y2:v}))line.setAttribute(attr,value);
        for(const [attr,value] of Object.entries({cx:u,cy:v,r:4}))handle.setAttribute(attr,value);
        handle.dataset.anchor=i;handle.dataset.handle=key;handles.append(line,handle);
      }
      const node=svg('rect','document-pen-anchor');
      for(const [attr,value] of Object.entries({x:x-3,y:y-3,width:6,height:6}))node.setAttribute(attr,value);
      node.dataset.anchor=i;node.toggleAttribute('data-selected',i===selected);
      node.toggleAttribute('data-close',building&&i===0&&count>=2);
      handles.append(node);
    }
  }
  function change(action,fields){
    if(drag||!command(action,fields))return false;
    layout();onChange();return true;
  }
  function finish(){return change('finish',{closed:false});}
  function closePath(){return change('finish',{closed:true});}
  async function storePath(){
    if(!view.count||writing||drag)return;
    commitName();finish();
    const state=context(),owner=sourceOwner;
    const patch=command('store',{id:view.id||crypto.randomUUID(),count:state.paths.length});
    writing=true;lastError='';layout();
    try{
      await save(state.origin,patch);
      if(!signal.aborted)command('saved',{owner,id:patch.id,name:patch.name});
    }catch(error){if(!signal.aborted){lastError=error.message;onError(error);}}
    finally{writing=false;if(!signal.aborted){layout();onChange();}}
  }
  async function deletePath(){
    if(!saved.value||writing)return;
    const state=context(),owner=sourceOwner,id=view.id;
    writing=true;lastError='';layout();
    try{
      await remove(state.origin,id);
      if(!signal.aborted)command('deleted',{owner});
    }catch(error){if(!signal.aborted){lastError=error.message;onError(error);}}
    finally{writing=false;if(!signal.aborted){layout();onChange();}}
  }
  async function makeSelection(){
    if(!view.closed||writing||drag)return;
    const geometry=command('geometry');
    lastError='';
    const pending=select(geometry,selectionMode.value);
    if(!pending)return;
    writing=true;layout();
    try{await pending;}finally{writing=false;if(!signal.aborted){layout();onChange();}}
  }
  function cancelDrag(){
    if(signal.aborted||!drag)return false;
    command('cancel');releaseDrag();layout();onChange();return true;
  }
  stage.addEventListener('pointerdown',event=>{
    const state=context();
    if(!active||!state.enabled||writing||drag||event.button!==0)return;
    const {anchor,handle}=event.target.dataset;
    if(anchor===undefined&&event.target!==canvas)return;
    if(document.activeElement===name)commitName();
    const point=canvasPoint(canvas,event);
    const result=command('begin',{point,index:anchor===undefined?null:Number(anchor),handle,
      snap:event.shiftKey,alt:event.altKey});
    if(result==='ignored')return;
    if(result.limit){lastError='路径已达到 '+result.limit+' 个锚点';layout();return;}
    lastError='';
    if(result==='drag'){
      drag={pointer:event.pointerId,client:[event.clientX,event.clientY]};
      stage.setPointerCapture(event.pointerId);onHintsChange?.();
    }
    stage.focus({preventScroll:true});
    event.preventDefault();event.stopImmediatePropagation();layout();
  },{signal,capture:true});
  function update(event){
    if((drag&&drag.pointer!==event.pointerId)||(!drag&&(!active||!view.building)))return;
    const dx=drag?event.clientX-drag.client[0]:0,dy=drag?event.clientY-drag.client[1]:0;
    if(!pen.move(canvasPoint(canvas,event),dx,dy,event.shiftKey,event.altKey))return;
    layout();
    if(drag)event.stopImmediatePropagation();
  }
  stage.addEventListener('pointermove',update,{signal,capture:true});
  stage.addEventListener('pointerleave',()=>{if(pen.clearCursor())layout();},{signal});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event=>{
    if(drag?.pointer!==event.pointerId)return;
    if(type!=='pointerup'){cancelDrag();return;}
    update(event);
    command('end');releaseDrag();layout();onChange();
  },{signal,capture:true});
  function setActive(next){
    if(signal.aborted)return;
    if(active&&!next)cancelDrag();
    active=next;
    if(!active)pen.clearCursor();
    layout();
  }
  function key(event){
    if(signal.aborted||!active)return false;
    // The first keydown changes the meaning of Enter and Escape. Autorepeat
    // must not convert a just-closed path or clear an underlying selection.
    if(event.repeat&&(event.key==='Enter'||event.key==='Escape'))return true;
    if(writing)return false;
    if(event.key==='Escape')return cancelDrag()||finish();
    if(event.key==='Enter'){
      if(modifier(event)&&view.building)return finish();
      if(view.count&&!view.closed)return closePath();
      if(view.closed){void makeSelection();return true;}
    }
    if(['Delete','Backspace'].includes(event.key)&&!modifier(event)){
      // An empty path must not pass a repeated delete through to the pixel selection.
      change('removeAnchor');
      return true;
    }
    return false;
  }
  function hints(){
    if(document.activeElement===name)return [['Enter','确认名称'],['Esc','取消改名']];
    if(drag)return [['Esc','取消本次操作']];
    if(view.closed)return [['Enter','转为选区'],['拖动','调整锚点'],['Alt','单独调整方向柄']];
    if(view.building)return [...(view.count>=2?[['Enter','闭合路径']]:[['单击','添加锚点']]),['Esc','保留开放路径'],['Shift','限制方向']];
    if(view.count)return [['单击空白','新建路径'],['拖动','调整锚点'],...(view.count>=2?[['Enter','闭合路径']]:[])];
    return [['单击','添加锚点'],['拖动','拉出曲线']];
  }
  return {layout,setActive,key,cancelDrag,travel,hints,isEditing:()=>!!drag||writing};
}
