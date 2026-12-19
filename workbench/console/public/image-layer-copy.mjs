import {checkImageLayerDuplicate} from './image-layer-batch.mjs';
import {hasImageLayerMask} from './image-documents.mjs';
import {uvShapePayload} from './uv-selection-region.mjs';

// Keep the original resolution, editable sources and clipboard. All operations
// are submitted in one revision so undo never leaves an unmasked duplicate.
export function imageCopyPlan(layers,origin,ids,region){
  const {roots}=checkImageLayerDuplicate(layers,ids);
  const copyIds=roots.map(()=>crypto.randomUUID());
  const base={op:'image',documentId:origin.documentId};
  const operations=[{...base,action:'duplicateLayers',layerIds:ids,copyIds}];
  const active=roots.findIndex(layer=>layer.id===origin.layerId);
  let layerId=copyIds[active]??copyIds.at(-1),layerIds=copyIds;
  if(region){
    if(roots.length>1||hasImageLayerMask(roots[0])){
      layerId=crypto.randomUUID();
      operations.push({...base,action:'groupLayers',layerIds:copyIds,layerId});
      layerIds=[layerId];
    }
    operations.push({...base,action:'createMask',layerId,reveal:true,rect:region.clip,...uvShapePayload(region)});
  }
  return {operations,layerId,layerIds};
}
