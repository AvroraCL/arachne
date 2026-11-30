import {drawingLayerPlan} from './image-layer-batch.mjs';

export const imageCombineLabels={
  rasterize:'栅格化图层',mergeDown:'向下合并',mergeSelected:'合并所选图层',stampVisible:'盖印可见图层'
};

function detached(layer){
  const root={...layer};
  delete root.parentId;
  return root;
}

export function planImageCombine(layers,action,layerIds){
  const plan=drawingLayerPlan('combine',layers,layerIds,{action});
  if(plan.lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[plan.lockOwner].name+'」已锁定'),{status:423});

  if(plan.mode==='stamp')return {
    render:layers,remove:[],name:imageCombineLabels.stampVisible,
    hide:plan.hide.map(index=>layers[index].id)
  };

  const base=layers[plan.bottom];
  if(plan.mode==='rasterize'){
    const content={...detached(base),visible:true,blend:'normal',opacity:1,maskEnabled:plan.styled&&base.maskEnabled};
    delete content.blendIf;
    delete content.clipped;
    const children=plan.children.map(index=>layers[index]);
    return {render:[content,...children],name:base.name,bottom:base.id,styled:plan.styled,children:children.map(layer=>layer.id)};
  }

  const parent=base.parentId??null,remove=plan.render.map(index=>layers[index].id);
  if(plan.mode==='clipPrefix'){
    const source={...detached(base),visible:true,opacity:1,blend:'normal'};
    delete source.blendIf;
    const {visible,opacity,blend,blendIf}=base;
    return {render:[source,...plan.render.slice(1).map(index=>detached(layers[index]))],remove,bottom:base.id,name:base.name,parent,
      appearance:{visible,opacity,blend,...(blendIf?{blendIf}:{})}};
  }
  const roots=new Set(plan.roots);
  return {render:plan.render.map(index=>roots.has(index)?detached(layers[index]):layers[index]),
    remove,bottom:base.id,name:base.name,parent};
}
