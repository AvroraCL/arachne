// Geometry and boolean operations run in the same Rust kernel used by the pen.
// Keep source layers intact so a failed operation or undo never loses a curve.
import {planDrawingVector} from './uv-selection-geometry.mjs';
import {pathPatch,readPath} from './chromove-vector.mjs';
import {imageLayerInsertion} from './image-layer-tree.mjs';
import {imageLayerLimit} from './image-layer-batch.mjs';

export const booleanActions=[['union','并集'],['difference','下层减上层'],['intersect','交集'],['xor','排除重叠']];
export function addVectors(documentId,layers,selectedId,patches){
  if(!patches.length)throw Error('没有可见的矢量轮廓');
  if(layers.length+patches.length>imageLayerLimit)throw Error('矢量图层超过当前工程上限，请先拆分文件');
  const insertion=imageLayerInsertion(layers,selectedId);
  return patches.map((patch,i)=>({
    op:'image',action:'addLayer',documentId,layerId:crypto.randomUUID(),kind:'shape',patch,...insertion,
    ...(insertion.index!==undefined&&{index:insertion.index+i})
  }));
}

export function booleanPlan(documentId,layers,ids,rule){
  const pair=layers.filter(layer=>ids.includes(layer.id)),[bottom,top]=pair;
  if(pair.length!==2||pair.some(layer=>!layer.shape?.geometry?.closed||layer.shape.mirror||
      layer.warp||layer.maskEnabled||layer.clipped||!layer.visible||layer.locked||layer.parentId!==bottom.parentId))
    throw Error('请选中同组的两条可见闭合路径，先解除锁定、镜像、变形和蒙版');
  if(layers.some((item,index)=>item.clipped&&pair.includes(layers[index-1])))throw Error('请先解除剪贴关系');
  const paths=planDrawingVector({action:'combine',paths:pair.map(readPath),rule});
  const name=booleanActions.find(a=>a[0]===rule)[1];
  const patches=paths.map(path=>({name,...pathPatch(path,{fill:bottom.shape.fill??bottom.shape.stroke??'#000000',
    stroke:null,strokeWidth:1})}));
  const added=addVectors(documentId,layers,top.id,patches);
  return {operations:[...pair.map(layer=>({op:'image',action:'updateLayer',documentId,layerId:layer.id,patch:{visible:false}})),
    ...added],ids:added.map(item=>item.layerId)};
}
