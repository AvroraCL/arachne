// Shape editing shares the pen's projection, overlay style, key routing and
// selection mode. Keep unfinished work paths in the original pen session.
import {createImagePenTool} from './image-pen-tool.mjs';
import {canvasCoordinates,canvasPoint} from './image-canvas-coordinates.mjs';
import {anchorPlan,vectorPaths,editVectorNode,editableContour} from './drawing-vector.mjs';

const add=(a,b=[0,0])=>a.map((x,i)=>x+b[i]);
function svg(parent,tag,style,attrs={}){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  if(style)node.setAttribute('class','document-pen-'+style);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
  parent.append(node);
  return node;
}
function outline({closed,anchors},at){
  let d='M'+at(anchors[0].point).join(',');
  for(let i=1;i<anchors.length+Number(closed);i++){
    const a=anchors[i-1],b=anchors[i%anchors.length];
    if(!a.outgoing&&!b.incoming)d+=' L'+at(b.point).join(',');
    else d+=' C'+[add(a.point,a.outgoing),add(b.point,b.incoming),b.point].map(p=>at(p).join(',')).join(' ');
  }
  return d+(closed?' Z':'');
}

export function createDrawingPenTool(options){
  const {stage,canvas,parameters,signal,context,onError,onChange,saveVector}=options;
  const tools=document.createElement('div');
  tools.className='editor-toolbar document-pen-options';
  parameters.append(tools);
  const overlay=svg(stage,'svg','overlay',{'aria-hidden':'true',hidden:''});
  overlay.dataset.vectorNodes='';
  const pen=createImagePenTool(options);
  let drawnShape,drawnKey;
  let active=false,workPath=false,editing=false,writing=false,source=null,paths=[],selected=null,drag=null;
  function button(label,run){
    const item=document.createElement('button');
    item.type='button';item.textContent=label;
    item.onclick=()=>{stage.focus({preventScroll:true});run();};
    tools.append(item);
    return item;
  }
  const toggle=button('工作路径',()=>{workPath=!workPath;layout();});
  const actions=[['平滑节点','smooth'],['尖角节点','corner'],['细分曲线','split'],['删除节点','delete']]
    .map(([label,action])=>button(label,()=>commit(context(),{...selected,action})));
  const notice=document.createElement('output');
  notice.className='document-pen-notice';tools.append(notice);
  function layout(){
    if(signal.aborted)return;
    const state=context(),{layer,origin}=state;
    const available=active&&origin.target!=='mask'&&editableContour(state.layers,layer);
    const id=available?JSON.stringify([origin.id,origin.documentId,origin.layerId]):null;
    if(id!==source){
      release();source=id;selected=null;workPath=false;
    }
    if(drag&&drag.state.origin.revision!==origin.revision)release();
    editing=!!available&&!workPath;
    tools.hidden=!available;
    toggle.textContent=editing?'切到工作路径':'编辑形状节点';
    toggle.disabled=!!drag||writing||pen.isEditing();
    notice.hidden=!editing;
    overlay.toggleAttribute('hidden',!editing);
    for(const action of actions){
      action.hidden=!editing;
      action.disabled=!selected||!!drag||!state.enabled||writing;
    }
    pen.setActive(active&&!editing);
    if(active)options.onHintsChange?.();
    if(!editing){drawnKey=null;paths=[];overlay.replaceChildren();return;}
    stage.toggleAttribute('data-image-pen',true);
    const at=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const key=JSON.stringify([id,layer.x,layer.y,layer.scale,layer.stretch,layer.rotation,selected,
      at([0,0]),at([1,0]),at([0,1])]);
    if(!drag&&key===drawnKey&&drawnShape===layer.shape)return;
    drawnShape=layer.shape;drawnKey=drag?null:key;
    paths=drag?.paths??vectorPaths(layer,{outside:true});
    if(selected&&!paths[selected.contour]?.anchors[selected.index])selected=null;
    notice.textContent=selected?'拖动方向柄调整曲线，Alt 单独调整':'选择节点或拖动轮廓上的方块';
    draw(paths);
  }
  function draw(curves){
    const at=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const fragment=document.createDocumentFragment();
    curves.forEach((curve,i)=>drawContour(fragment,curve,i,at));
    overlay.replaceChildren(fragment);
  }
  function drawContour(parent,curve,contour,at){
    const group=svg(parent,'g');
    svg(group,'path','line',{d:outline(curve,at)});
    curve.anchors.forEach((a,index)=>{
      const [x,y]=at(a.point),picked=selected?.contour===contour&&selected.index===index;
      if(picked)for(const side of ['incoming','outgoing']){
        if(!a[side]||!Math.hypot(...a[side]))continue;
        const [cx,cy]=at(add(a.point,a[side]));
        svg(group,'line','handle-line',{x1:x,y1:y,x2:cx,y2:cy});
        const handle=svg(group,'circle','handle',{cx,cy,r:4});
        Object.assign(handle.dataset,{contour,anchor:index,handle:side});
      }
      const node=svg(group,'rect','anchor',{x:x-3.5,y:y-3.5,width:7,height:7});
      Object.assign(node.dataset,{contour,anchor:index});
      node.toggleAttribute('data-selected',picked);
    });
  }
  function release(){
    const pointer=drag?.pointer;
    drag=null;
    if(pointer!=null&&stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
  }
  function cancelDrag(){
    if(!drag)return pen.cancelDrag();
    release();layout();return true;
  }
  async function commit(state,edit){
    if(writing||!state.enabled||!editing||drag||signal.aborted)return;
    const {origin,layers}=state;
    try{
      const plan=anchorPlan(origin.documentId,layers,origin.layerId,edit);
      writing=true;
      await saveVector(origin,plan.operations);
      if(source===JSON.stringify([origin.id,origin.documentId,origin.layerId]))
        selected={index:plan.selected,contour:edit.contour};
    }catch(error){if(!signal.aborted)onError(error);}
    finally{writing=false;if(!signal.aborted){layout();onChange();}}
  }
  stage.addEventListener('pointerdown',event=>{
    if(!editing||!overlay.contains(event.target)||event.button!==0||drag||writing)return;
    const state=context();
    if(!state.enabled)return;
    const {anchor,contour,handle}=event.target.dataset;
    if(anchor===undefined)return;
    selected={contour:Number(contour),index:Number(anchor)};
    drag={pointer:event.pointerId,state,paths,client:[event.clientX,event.clientY],
      down:canvasPoint(canvas,event),action:handle||'move'};
    stage.setPointerCapture(event.pointerId);
    stage.focus({preventScroll:true});
    event.preventDefault();event.stopImmediatePropagation();layout();
  },{signal,capture:true});
  function update(event){
    if(!drag||drag.pointer!==event.pointerId)return;
    event.stopImmediatePropagation();
    if(!drag.edit&&Math.hypot(event.clientX-drag.client[0],event.clientY-drag.client[1])<2)return;
    const edit={...selected,action:drag.action,point:canvasPoint(canvas,event),
      down:drag.down,snap:event.shiftKey,independent:event.altKey};
    // One gesture changes only its own stroke. Avoid reconstructing a
    // whole wire sheet with thousands of unrelated handles on every move.
    const curve=editVectorNode(drag.paths[edit.contour],edit).geometry;
    drag.edit=edit;
    const at=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect());
    const fragment=document.createDocumentFragment();
    drawContour(fragment,curve,edit.contour,at);
    overlay.children[edit.contour]?.replaceWith(fragment);
  }
  stage.addEventListener('pointermove',update,{signal,capture:true});
  for(const type of ['pointercancel','lostpointercapture','pointerup'])stage.addEventListener(type,event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    if(type!=='pointerup'){cancelDrag();return;}
    update(event);
    const {edit,state}=drag;
    release();
    if(edit)void commit(state,edit);
    else layout();
  },{signal,capture:true});
  function key(event){
    if(!editing)return pen.key(event);
    if(event.key==='Escape'){
      if(cancelDrag())return true;
      if(selected){selected=null;layout();return true;}
    }
    if(['Delete','Backspace'].includes(event.key)&&!event.ctrlKey&&!event.metaKey){
      if(selected)void commit(context(),{...selected,action:'delete'});
      return true;
    }
    return false;
  }
  function hints(){
    if(!editing)return pen.hints();
    if(drag)return [['Esc','取消拖动'],['Shift','限制方向']];
    return [['拖动','调整节点'],['Alt','单独调整方向柄'],...(selected?[['Delete','删除节点']]:[])];
  }
  return {layout,key,cancelDrag,hints,setActive(next){active=next;layout();},
    travel:direction=>!editing&&pen.travel(direction),isEditing:()=>writing||!!drag||pen.isEditing()};
}
