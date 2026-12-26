import {imageBatchSelection,checkImageLayerDuplicate} from './image-layer-batch.mjs';
import {alignImageBounds,imageLayoutTargets} from './image-layout.mjs';
import {documentClip,documentFrame} from './image-document-size.mjs';
import {openInlineForm,positionPopup} from './popup-position.mjs';

// Called only after the normal transform planner reports a lock. One locked
// item is useful as a fixed reference, but never relax validation for its peers.
export function lockedAlignment(layers,ids){
  if(ids.length<2)return;
  const {roots,affected}=imageBatchSelection(layers,ids);
  if(roots.length<2)return;
  const byId=new Map(layers.map(l=>[l.id,l])),rootIds=new Set(roots.map(l=>l.id));
  let fixed;
  for(const layer of affected){
    if(!layer.locked&&!layer.positionLocked&&!rootIds.has(layer.id))continue;
    let blocked=false,root;
    for(let node=layer;node;node=byId.get(node.parentId)){
      if(rootIds.has(node.id))root=node;
      if(node.locked||node.positionLocked)blocked=true;
    }
    if(!blocked)continue;
    if(fixed&&root!==fixed)return;
    fixed=root;
  }
  if(!fixed||fixed.kind==='adjustment')return;
  try{imageLayoutTargets(layers,roots.filter(root=>root!==fixed).map(root=>root.id));}
  catch{return;}
  return {roots,fixed};
}

export function spacingPlan(image,items,axis,pixels,anchor){
  return alignImageBounds(items,'space'+axis,{
    kind:'gap',pixels,anchor,size:[image.width,image.height],frame:documentFrame(image)
  });
}

// A single undo step. Don't duplicate an unmoved anchor: even coincident
// semitransparent artwork would otherwise change the rendered result.
export function spacingCopies(layers,origin,transforms){
  const {documentId}=origin;
  const ids=transforms.flatMap(edit=>edit.layerIds);
  const {roots}=checkImageLayerDuplicate(layers,ids);
  const copies=new Map(roots.map(layer=>[layer.id,crypto.randomUUID()]));
  const layerIds=Array.from(copies.values());
  const operations=[
    {op:'image',action:'duplicateLayers',documentId,layerIds:ids,copyIds:layerIds},
    {op:'image',action:'layoutLayers',documentId,transforms:transforms.map(edit=>({
      ...edit,layerIds:edit.layerIds.map(id=>copies.get(id))
    }))}
  ];
  return {operations,layerIds,layerId:copies.get(origin.layerId)??layerIds.at(-1)};
}

export function openSpacing({trigger,stage,image,items,fixed,activeId,preview,apply,onClose,onError}){
  const panel=document.createElement('div');
  panel.className='paint-form-dialog image-gap-form';
  panel.setAttribute('aria-label','自定义间距');
  panel.innerHTML=`<form>
    <header><h2>自定义间距</h2><span></span></header>
    <div class="paint-form-content">
      <div role="group" aria-label="排列方向"><button type="button" value="X">水平</button><button type="button" value="Y">垂直</button></div>
      <label>边缘间距<input type="number" step="any" required value="0" aria-label="边缘间距">px</label>
      <div role="group" aria-label="固定图层"><button type="button" value="first"></button><button type="button" value="last"></button><button type="button" value="layer">活动层</button></div>
      <label><input type="checkbox">复制移动项</label>
      <output role="status"></output>
    </div>
    <footer><button type="button">取消</button><button type="submit">应用</button></footer>
  </form>`;
  const [direction,reference]=panel.querySelectorAll('[role=group]');
  const [first,last,active]=reference.children;
  const [distance,duplicate]=panel.querySelectorAll('input');
  const confirm=panel.querySelector('button[type=submit]'),status=panel.querySelector('output');
  const frame=documentClip(image);
  const bounds=new Map(items.map(item=>[item.id,item.bounds]));
  let axis='X',origin=fixed?'layer':'first',clear,closed=false;
  panel.querySelector('header span').textContent=items.length+' 项';
  first.hidden=last.hidden=!!fixed;
  active.disabled=!fixed&&!bounds.has(activeId);
  if(fixed)active.textContent='已锁定';
  duplicate.title='保留原图层，只为需要移动的图层或组创建副本';
  const close=()=>{if(panel.matches(':popover-open'))panel.hidePopover();};
  panel.addEventListener('beforetoggle',event=>{
    if(event.target!==panel||event.newState!=='closed')return;
    closed=true;clear?.();clear=undefined;onClose();queueMicrotask(()=>panel.remove());
  });
  function planned(){
    const anchor=origin==='layer'?{layer:fixed?.id??activeId}:origin;
    return spacingPlan(image,items,axis,distance.valueAsNumber,anchor);
  }
  function update(){
    // A pending blur/change event can fire after the popover has closed.
    if(closed)return;
    clear?.();clear=undefined;
    for(const button of direction.children)button.setAttribute('aria-pressed',String(button.value===axis));
    for(const button of reference.children)button.setAttribute('aria-pressed',String(button.value===origin));
    first.textContent=axis==='X'?'固定左侧':'固定上方';
    last.textContent=axis==='X'?'固定右侧':'固定下方';
    confirm.disabled=true;
    if(!Number.isFinite(distance.valueAsNumber)){status.textContent='请输入间距，负值可重叠';return;}
    try{
      const transforms=planned();
      if(!transforms.length){status.textContent='已是指定间距';return;}
      if(duplicate.checked)checkImageLayerDuplicate(image.layers,transforms.flatMap(edit=>edit.layerIds));
      const i=axis==='X'?0:1;
      const outside=transforms.some(edit=>edit.layerIds.some(id=>{
        const box=bounds.get(id),offset=edit.offset[i];
        return box[i]+offset<frame[i]-1e-8||box[i+2]+offset>frame[i+2]+1e-8;
      }));
      const base=fixed?'固定「'+fixed.name+'」':'虚线预览新位置';
      status.textContent=outside?'部分内容将超出画板':base+(distance.valueAsNumber<0?'，负值重叠':'');
      clear=preview(transforms);
      confirm.disabled=false;
    }catch(error){status.textContent=error.message;}
  }
  for(const button of direction.children)button.onclick=()=>{axis=button.value;update();};
  for(const button of reference.children)button.onclick=()=>{origin=button.value;update();};
  panel.querySelector('footer button').onclick=close;
  panel.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    if(confirm.disabled||!panel.matches(':popover-open'))return;
    const transforms=planned();
    close();
    Promise.resolve().then(()=>apply(transforms,duplicate.checked)).catch(onError);
  };
  distance.oninput=distance.onchange=duplicate.onchange=update;
  document.body.append(panel);
  update();
  openInlineForm(panel,trigger,distance);
  // Keep the drawing clear when the sidebar is large enough for the panel.
  const rect=stage.getBoundingClientRect(),size=panel.getBoundingClientRect();
  if(innerWidth-rect.right>size.width/2)
    positionPopup(panel,Math.min(rect.right+6,innerWidth-size.width-6),
      Math.max(6,Math.min(rect.top+6,innerHeight-size.height-6)));
  return {close,update};
}
