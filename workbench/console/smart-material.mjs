import {randomUUID} from 'node:crypto';
import {materialLayerMetadata} from './public/material-layer-plan.mjs';
import {compileLibraryMaterial,libraryOperation} from './public/paint-library.mjs';
import {planSmartMaterial} from './public/uv-selection-geometry.mjs';

export function captureSmartMaterial(paint,groupId){
  const captured=planSmartMaterial({operation:'capture',payload:{groupId,layers:paint.layers,
    materials:paint.materials??{},documents:paint.imageDocuments??{}}});
  for(const material of Object.values(captured.preset.materials))compileLibraryMaterial(material.graph,paint.assets);
  return captured;
}

export function applySmartMaterial(paint,preset,name,placement,copyId=randomUUID){
  if(!Array.isArray(preset?.layers))throw Error('智能材质格式无效');
  const layerIds=preset.layers.map(()=>copyId());
  const materialIds=Object.fromEntries(Object.keys(preset.materials).map(id=>[id,copyId()]));
  const documentIds=Object.fromEntries(Object.keys(preset.documents).map(id=>[id,copyId()]));
  const plan=planSmartMaterial({operation:'apply',payload:{name,preset,layerIds,materialIds,documentIds,
    layers:materialLayerMetadata(paint.layers),existingNames:Object.values(paint.imageDocuments??{}).map(doc=>doc.name),
    placement}});
  const next={...paint};
  for(const [id,resource] of Object.entries(preset.materials))
    libraryOperation(next,{op:'library',library:'materials',id:materialIds[id],action:'create',patch:resource});
  if(Object.keys(plan.documents).length)next.imageDocuments={...paint.imageDocuments,...plan.documents};
  const combined=[...paint.layers,...plan.layers];
  next.layers=plan.order.map(index=>combined[index]);
  Object.assign(paint,next);
  return layerIds[0];
}
