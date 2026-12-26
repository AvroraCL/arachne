import {randomUUID} from 'node:crypto';
import {unifyProjectImageColors} from './public/image-color-spaces.mjs';
import {assetMetadata} from './public/material-graph.mjs';
import {libraryOperation} from './public/paint-library.mjs';
import {planSmartMaterial} from './public/uv-selection-geometry.mjs';

export function planPersonalCapture(paint,kind,resourceId){
  const source=kind==='smartMaterials'||kind==='smartMasks'
    ?{layers:paint.layers,materials:paint.materials,imageDocuments:paint.imageDocuments}
    :kind==='materials'||kind==='brushes'?{[kind]:paint[kind]}:{};
  const plan=planSmartMaterial({operation:'personalCapture',payload:{
    kind,resourceId,paint:source,assetMetadata:assetMetadata(paint.assets)
  }});
  if(kind==='smartMaterials'&&paint.textFonts){
    const {preset}=plan,used=new Set();
    for(const stack of [preset,...Object.values(preset.documents)])
      for(const layer of stack.layers)if(layer.text?.font)used.add(layer.text.font);
    const fonts=Object.entries(paint.textFonts).filter(([id])=>used.has(id));
    if(fonts.length)preset.textFonts=Object.fromEntries(fonts);
  }
  return plan;
}

export function captureSmartMaterial(paint,groupId){
  const {preset,dependencies}=planPersonalCapture(paint,'smartMaterials',groupId);
  return {preset,dependencies};
}

export function applySmartMaterial(paint,preset,name,placement,copyId=randomUUID){
  if(!Array.isArray(preset?.layers))throw Error('智能材质格式无效');
  const layerIds=preset.layers.map(()=>copyId());
  const materialIds=Object.fromEntries(Object.keys(preset.materials).map(id=>[id,copyId()]));
  const documentIds=Object.fromEntries(Object.keys(preset.documents).map(id=>[id,copyId()]));
  const plan=planSmartMaterial({operation:'apply',payload:{name,preset,layerIds,materialIds,documentIds,
    layers:paint.layers,projectDocuments:paint.imageDocuments??{},
    placement}});
  const next={...paint};
  for(const [id,resource] of Object.entries(preset.materials))
    libraryOperation(next,{op:'library',library:'materials',id:materialIds[id],action:'create',patch:resource});
  if(plan.documents){
    next.imageDocuments=plan.documents;
    if(next.workingColorSpace)unifyProjectImageColors(next);
  }
  next.layers=plan.layers;
  Object.assign(paint,next);
  return layerIds[0];
}
