import {drawingLayerLimit,planDrawingLayerBatch} from './uv-selection-geometry.mjs';

export const imageLayerLimit=drawingLayerLimit();

function plan(operation,layers,ids,fields){
  // Do not serialize checkpoints, masks, brushes or image contents to Wasm.
  const copy=operation==='duplicate';
  const metadata=layers.map(({id,kind,parentId,clipped,locked,name})=>({
    id,kind,parentId,clipped:!!clipped,locked:!!locked,
    ...(copy?{name:Array.from({length:name.length},(_,i)=>name.charCodeAt(i))}:{})
  }));
  return planDrawingLayerBatch({operation,layers:metadata,ids,...fields});
}

function unpack(layers,{ordered,roots,affected}){
  const pick=index=>layers[index];
  const items=affected.map(pick);
  return {ordered:ordered.map(pick),roots:roots.map(pick),affected:items,removed:new Set(items.map(layer=>layer.id))};
}

export function imageBatchSelection(layers,ids){
  return unpack(layers,plan('selection',layers,ids));
}

function setParent(layer,parentId){
  const result={...layer};
  if(parentId===null)delete result.parentId;
  else result.parentId=parentId;
  return result;
}

export function planImageLayerMove(layers,ids,{anchorId,placement}){
  const result=plan('move',layers,ids,{anchorId,placement}),roots=new Set(result.roots);
  const {changed,parentId}=result;
  const next=result.order.map(index=>roots.has(index)?setParent(layers[index],parentId):layers[index]);
  return {...unpack(layers,result),layers:next,changed,parentId};
}

export function imageLayerMoveStep(layers,ids,direction){
  return plan('step',layers,ids,{direction});
}

export function planImageLayerDelete(layers,ids){
  const result=plan('delete',layers,ids),released=new Set(result.released);
  const next=result.order.map(index=>{
    if(!released.has(index))return layers[index];
    const layer={...layers[index]};
    delete layer.clipped;
    return layer;
  });
  return {...unpack(layers,result),layers:next,released:result.released.map(index=>layers[index])};
}

export function checkImageLayerDuplicate(layers,ids){
  return unpack(layers,plan('duplicateCheck',layers,ids));
}

export function duplicateImageLayerBatch(layers,ids,copyIds){
  const batch=plan('duplicateCheck',layers,ids);
  const taken=new Set([...layers.map(layer=>layer.id),...(Array.isArray(copyIds)?copyIds:[])]);
  const descendantIds=Array.from({length:batch.affected.length-batch.roots.length},()=>{
    let id;
    do{id=crypto.randomUUID();}while(taken.has(id));
    taken.add(id);
    return id;
  });
  return plan('duplicate',layers,ids,{copyIds,descendantIds}).map(item=>{
    if(typeof item==='number')return layers[item];
    const copy=structuredClone(layers[item.source]);
    copy.id=item.id;
    copy.name=String.fromCharCode(...item.name);
    if(item.parentId!==null)copy.parentId=item.parentId;
    return copy;
  });
}
