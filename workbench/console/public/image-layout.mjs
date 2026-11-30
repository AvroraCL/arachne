import {imageBatchSelection} from './image-layer-batch.mjs';
import {layerLockOwner,layerTreeOrder} from './paint-layer-tree.mjs';
import {identityImageSpace,imagePlacement,quadPoints} from './image-warp.mjs';
import {arrangeLayoutBounds,layoutBoundsCenter,mapLayoutBounds,mapLayoutClip,
  unionLayoutBounds} from './uv-selection-geometry.mjs';

export const layoutKinds=['image','shape','pixel','gradient'];
export const boundsCenter=layoutBoundsCenter;
export const unionImageBounds=unionLayoutBounds;
export const layoutBounds=mapLayoutBounds;
export function placedImageBounds(layer,assets){
  if(layer.kind==='gradient'){
    if(!layer.gradient.clip)return [0,0,1,1];
    return mapLayoutClip(layer.gradient.clip,layer.gradientTransform??identityImageSpace);
  }
  if(!['shape','image'].includes(layer.kind))return null;
  const placement=imagePlacement(layer,assets);
  return placement&&unionLayoutBounds(placement.toCanvasPoints(layer.warp?.points??quadPoints),true);
}
const placementFields=['opacity','blend','visible','maskEnabled','maskDensity','maskFeather','x','y','scale','rotation','stretch'];

// Only patch a saved canvas when the two authoritative stacks establish that
// every other input is identical. This also works for undo and remote updates.
export function savedLayerDamage(before,after,assets){
  if(!before||before.layers.length!==after.layers.length||after.layers.some(l=>l.embedded))return null;
  let change;
  for(let i=0;i<after.layers.length;i++){
    const old=before.layers[i],layer=after.layers[i];
    if(old.id!==layer.id)return null;
    if(!['shape','image'].includes(layer.kind))continue;
    const patch={};
    for(const key of placementFields){
      if(key==='stretch'?String(old.stretch)!==String(layer.stretch):old[key]!==layer[key])patch[key]=layer[key];
    }
    if(!Object.keys(patch).length)continue;
    if(change)return null;
    change={index:i,patch};
  }
  if(!change)return null;
  const {index,patch}=change;
  const bounds=layoutDamage(before.layers,assets,{action:'updateLayer',layerId:before.layers[index].id,patch});
  if(!bounds)return null;
  return matchesLayerPatch(before,after,index,patch)?bounds:null;
}

export function matchesLayerPatch(before,after,index,patch){
  if(!before||index<0||before.layers.length!==after.layers.length||after.layers.some(l=>l.embedded))return false;
  return after.layers.every((next,i)=>{
    const old=before.layers[i];
    return (i!==index&&old===next)||JSON.stringify(i===index?{...old,...patch}:old)===JSON.stringify(next);
  });
}
// Exterior pixels are unchanged when moving independently composited placed layers.
export function layoutDamage(layers,assets,operation){
  if(operation?.action==='updateLayer'){
    const index=layers.findIndex(l=>l.id===operation.layerId),layer=layers[index];
    if(!layer||layer.parentId||layer.warp||!['shape','image'].includes(layer.kind)||
       Object.values(layer.styles??{}).some(effect=>effect.enabled))return null;
    // Only these edits preserve the source footprint or have a known new placement.
    if(!Object.keys(operation.patch).every(key=>placementFields.includes(key)))return null;
    if(layers.slice(index+1).some(l=>l.kind==='adjustment'||l.kind==='group'||l.parentId))return null;
    const before=placedImageBounds(layer,assets),after=placedImageBounds({...layer,...operation.patch},assets);
    return before&&after?unionImageBounds([before,after]):null;
  }
  if(operation?.action!=='layoutLayers'||layers.some(l=>l.kind==='adjustment'||l.parentId||l.clipped||
      l.kind==='group'||Object.values(l.styles??{}).some(style=>style.enabled)))return null;
  const boxes=[];
  for(const transform of operation.transforms){
    for(const id of transform.layerIds){
      const layer=layers.find(item=>item.id===id);
      if(!layer||!['shape','image'].includes(layer.kind)||layer.warp)return null;
      const bounds=placedImageBounds(layer,assets);
      if(!bounds)return null;
      boxes.push(bounds,layoutBounds(bounds,transform));
    }
  }
  return unionImageBounds(boxes);
}
export function imageLayoutTargets(layers,ids){
  const batch=imageBatchSelection(layers,ids);
  const targets=batch.affected.filter(layer=>layoutKinds.includes(layer.kind));
  if(batch.affected.some(layer=>layerLockOwner(layers,layer)))
    throw Object.assign(Error('所选图层或组内图层已锁定'),{status:423});
  const masks=batch.affected.filter(layer=>layer.maskLinked!==false&&
    (layer.maskEnabled||layer.maskStrokes||layer.maskGradient));
  if(batch.roots.some(layer=>layer.kind==='adjustment'))
    throw Error('请将调整层和素材成组后一起变换，或解除链接后单独移动调整层蒙版');
  if(!targets.length)throw Error('请选择包含素材或渐变的图层。单独移动调整范围时，请解除链接并选中蒙版');
  return {targets,roots:batch.roots,masks};
}
export function rootLayoutBounds(layers,root,boundsFor){
  const items=root.kind==='group'?layerTreeOrder(layers,root.id):[root];
  const bounded=items.filter(layer=>layer.kind!=='gradient'||layer.gradient.clip).map(boundsFor).filter(Boolean);
  // A full-canvas gradient follows its group without forcing the group's
  // transform pivot and alignment bounds to the center of the document.
  return unionImageBounds(bounded.length?bounded:items.map(boundsFor).filter(Boolean));
}
export function alignImageBounds(items,action){
  const axis=action.endsWith('Y')?1:0;
  const mode=({start:0,center:1,end:2,space:3})[action.slice(0,-1)];
  const offsets=arrangeLayoutBounds(items,axis,mode);
  return items.flatMap(({id},i)=>{
    const delta=offsets[i];
    return Math.abs(delta)>1e-8?[{layerIds:[id],pivot:[0,0],offset:axis?[0,delta]:[delta,0],scale:1,angle:0}]:[];
  });
}
