import {layerLockOwner} from './paint-layer-tree.mjs';

export const layerColors={
  none:['无','transparent'],red:['红色','#dd6156'],orange:['橙色','#e39350'],yellow:['黄色','#e8c462'],
  green:['绿色','#6caf83'],blue:['蓝色','#649ddd'],purple:['紫色','#ab84d9'],gray:['灰色','#909090']
};

// Keep group contents intact. Clipped layers also require their base.
export function soloVisibility(layers,id){
  const byId=new Map(layers.map(layer=>[layer.id,layer])),keep=new Set();
  let branch=byId.get(id);
  while(branch){
    keep.add(branch.id);
    const siblings=layers.filter(layer=>layer.parentId===branch.parentId);
    for(let i=siblings.indexOf(branch);i>0&&siblings[i].clipped;i--)keep.add(siblings[i-1].id);
    branch=byId.get(branch.parentId);
  }
  return new Map(layers.map(layer=>{
    const parent=byId.get(layer.parentId);
    const sibling=!parent||parent.id!==id&&keep.has(parent.id);
    const lock=layerLockOwner(layers,layer);
    if(lock&&lock!==layer)return [layer.id,layer.visible];
    return [layer.id,keep.has(layer.id)||(!sibling&&layer.visible)];
  }));
}

export function layerDisplay({rows,context,submit,onError}){
  let solo,drag;
  const eye='button[data-flow^="image.visibility."]';
  const idOf=node=>node.dataset.flow.slice('image.visibility.'.length);
  function commit({layers,origin},values){
    const edits=[];
    for(const layer of layers){
      const visible=values.get(layer.id);
      if(visible===undefined||visible===layer.visible)continue;
      const lock=layerLockOwner(layers,layer);
      if(lock&&lock!==layer)continue;
      edits.push({op:'image',documentId:origin.documentId,action:'updateLayer',layerId:layer.id,patch:{visible}});
    }
    if(edits.length)return submit(edits,origin);
  }
  async function toggle(item,alt){
    const state=context(),{layers,origin}=state;
    if(!alt){solo=null;return commit(state,new Map([[item.id,!item.visible]]));}
    const current=new Map(layers.map(layer=>[layer.id,layer.visible]));
    const valid=solo&&solo.doc===origin.documentId&&solo.project===origin.id&&solo.visible.size===layers.length&&
      layers.every(layer=>solo.visible.get(layer.id)===layer.visible);
    const before=valid?solo.before:current,restore=valid&&solo.id===item.id;
    const visible=restore?before:soloVisibility(layers.map(layer=>({...layer,visible:before.get(layer.id)})),item.id);
    await commit(state,visible);
    solo=restore?null:{doc:origin.documentId,project:origin.id,id:item.id,before,visible};
  }
  function finish(){
    if(!drag)return;
    const {button,pointer,visited}=drag;drag=null;
    for(const node of visited)node.removeAttribute('data-eye-preview');
    if(button.hasPointerCapture(pointer))button.releasePointerCapture(pointer);
  }
  rows.onpointerdown=event=>{
    const button=event.target.closest(eye);
    if(!button||button.disabled||event.button!==0||event.altKey||drag)return;
    const state=context(),layer=state.layers.find(l=>l.id===idOf(button));
    if(!layer)return;
    drag={button,state,pointer:event.pointerId,visible:!layer.visible,visited:new Set([button]),last:event.clientY};
    button.setPointerCapture(event.pointerId);
  };
  rows.onpointermove=event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    const y=event.clientY;
    for(const node of rows.querySelectorAll(eye)){
      if(node.disabled)continue;
      const r=node.getBoundingClientRect();
      if(event.clientX>=r.left-4&&event.clientX<=r.right+4&&
        Math.max(drag.last,y)>=r.top&&Math.min(drag.last,y)<=r.bottom)drag.visited.add(node);
    }
    drag.last=y;
    if(drag.visited.size>1)for(const node of drag.visited)node.dataset.eyePreview=String(drag.visible);
  };
  rows.onpointerup=event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    const {button,state,visited,visible}=drag;finish();
    if(visited.size<2)return;
    const suppress=e=>{e.stopImmediatePropagation();e.preventDefault();};
    button.addEventListener('click',suppress,{once:true,capture:true});
    setTimeout(()=>button.removeEventListener('click',suppress,true),0);
    solo=null;
    Promise.resolve(commit(state,new Map([...visited].map(node=>[idOf(node),visible])))).catch(onError);
  };
  rows.onlostpointercapture=rows.onpointercancel=finish;
  return {toggle,dispose:finish};
}
