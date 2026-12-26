import {drawingLayerLimit,planLayerStack} from './uv-selection-geometry.mjs';
import {imagePlacementDimensions} from './image-warp.mjs';
import {hasImageStyle} from './image-text-style.mjs';

export const imageLayerLimit=drawingLayerLimit();

export function drawingLayerPlan(operation,layers,ids,fields,assets){
  const stretch=operation==='layoutTransforms'&&Array.isArray(fields?.transforms)&&
    fields.transforms.some(t=>Array.isArray(t?.scale));
  // Do not serialize checkpoints, masks, brushes or image contents to Wasm.
  const copy=operation==='duplicate'||operation==='copyOne'||operation==='combine'&&fields?.action==='applyMaskCopy'&&fields.persist;
  const metadata=layers.map(layer=>{
    const {id,kind,parentId,clipped,locked,name}=layer;
    const item={id,kind,parentId,clipped:!!clipped,locked:!!locked};
    if(copy)item.name=Array.from({length:name.length},(_,i)=>name.charCodeAt(i));
    if(operation==='combine')Object.assign(item,{
      visible:!!layer.visible,opacity:layer.opacity,blend:layer.blend,backdrop:layer.blendIf?.backdrop,blendIf:layer.blendIf,
      hasStyle:hasImageStyle(layer),decontaminate:!!layer.edgeDecontaminate?.amount,maskEnabled:!!layer.maskEnabled
    });
    if(operation==='combine'&&['applyMask','applyMaskCopy'].includes(fields?.action))Object.assign(item,{
      alphaLocked:!!layer.alphaLocked,maskStrokes:Array.isArray(layer.maskStrokes),maskGradient:!!layer.maskGradient,maskRaster:!!layer.maskRaster
    });
    if(operation==='beforeAdjustment')item.blend=layer.blend;
    const wirePreview=operation==='previewInput'||operation==='previewMoveTiles'||operation==='previewSample';
    if(operation==='preview'||wirePreview)Object.assign(item,{visible:!!layer.visible,opacity:layer.opacity??0,blend:layer.blend});
    if(wirePreview||operation==='sampling'||operation==='combine'&&fields?.bakeInputs){
      const {asset,raster,cloneSources,selectionSources,brushSources}=layer;
      item.previewAssets={asset,raster,maskRaster:layer.maskRaster?.asset,cloneSources:cloneSources??[],selectionSources:selectionSources??[],brushSources:brushSources??[]};
    }
    if(operation==='previewMoveTiles')item.embedded=!!layer.embedded;
    if(operation==='previewSample'&&fields?.previewSample.kind==='clipboard')item.alphaLocked=!!layer.alphaLocked;
    if(operation==='sampling')Object.assign(item,{
      visible:!!layer.visible,opacity:layer.opacity??0,maskEnabled:!!layer.maskEnabled,
      maskStrokes:Array.isArray(layer.maskStrokes),maskGradient:!!layer.maskGradient,maskRaster:!!layer.maskRaster
    });
    if(operation==='layout'||operation==='layoutTransforms')Object.assign(item,{
      positionLocked:!!layer.positionLocked,maskEnabled:!!layer.maskEnabled,maskStrokes:!!layer.maskStrokes,
      maskGradient:!!layer.maskGradient,maskRaster:!!layer.maskRaster,maskUnlinked:layer.maskLinked===false
    });
    if(operation==='layoutTransforms')item.layout={
      position:['image','shape'].includes(kind)?[layer.x,layer.y,layer.scale,layer.rotation]:undefined,
      maskTransform:layer.maskTransform,gradientTransform:layer.gradientTransform
    };
    if(stretch&&item.layout.position){
      item.layout.stretch=layer.stretch;
      if(layer.rotation%90){
        const size=imagePlacementDimensions(layer,assets??{});
        if(size)item.layout.dimensions=[size.width,size.height];
        item.layout.warp=layer.warp;
      }
    }
    return item;
  });
  return planLayerStack({operation,layers:metadata,ids,...fields});
}

function unpack(layers,{ordered,roots,affected}){
  const pick=index=>layers[index];
  const items=affected.map(pick);
  return {ordered:ordered.map(pick),roots:roots.map(pick),affected:items,removed:new Set(items.map(layer=>layer.id))};
}

export function imageBatchSelection(layers,ids){
  return unpack(layers,drawingLayerPlan('selection',layers,ids));
}

function setParent(layer,parentId){
  const result={...layer};
  if(parentId===null)delete result.parentId;
  else result.parentId=parentId;
  return result;
}

export function planImageLayerMove(layers,ids,{anchorId,placement}){
  const result=drawingLayerPlan('move',layers,ids,{anchorId,placement}),roots=new Set(result.roots);
  const {changed,parentId}=result;
  const next=result.order.map(index=>roots.has(index)?setParent(layers[index],parentId):layers[index]);
  return {...unpack(layers,result),layers:next,changed,parentId};
}

export function imageLayerMoveStep(layers,ids,direction){
  return drawingLayerPlan('step',layers,ids,{direction});
}

export function planImageLayerDelete(layers,ids){
  const result=drawingLayerPlan('delete',layers,ids),released=new Set(result.released);
  const next=result.order.map(index=>{
    if(!released.has(index))return layers[index];
    const layer={...layers[index]};
    delete layer.clipped;
    return layer;
  });
  return {...unpack(layers,result),layers:next,released:result.released.map(index=>layers[index])};
}

export function checkImageLayerDuplicate(layers,ids){
  return unpack(layers,drawingLayerPlan('duplicateCheck',layers,ids));
}

export function duplicateImageLayerBatch(layers,ids,copyIds){
  const batch=drawingLayerPlan('duplicateCheck',layers,ids);
  const descendantIds=drawingDescendantIds(layers,copyIds,batch.affected.length-batch.roots.length);
  return applyDrawingLayerCopies(layers,drawingLayerPlan('duplicate',layers,ids,{copyIds,descendantIds}));
}

export function drawingDescendantIds(layers,copyIds,count){
  const taken=new Set([...layers.map(layer=>layer.id),...(Array.isArray(copyIds)?copyIds:[])]);
  return Array.from({length:count},()=>{
    let id;
    do{id=crypto.randomUUID();}while(taken.has(id));
    taken.add(id);
    return id;
  });
}

export function applyDrawingLayerCopies(layers,plan){
  return plan.map(item=>{
    if(typeof item==='number')return layers[item];
    const copy=structuredClone(layers[item.source]);
    copy.id=item.id;
    copy.name=String.fromCharCode(...item.name);
    if(item.parentId!==null)copy.parentId=item.parentId;
    return copy;
  });
}
