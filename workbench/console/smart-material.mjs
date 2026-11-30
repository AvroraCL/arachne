import {randomUUID} from 'node:crypto';
import {materialLayerMetadata} from './public/material-layer-plan.mjs';
import {compileLibraryMaterial,libraryOperation} from './public/paint-library.mjs';
import {embeddedDocumentIndex,imageDocumentLimit,imageLayerAssets} from './public/image-documents.mjs';
import {isStrokeBlock} from './public/stroke-blocks.mjs';
import {planSmartMaterial} from './public/uv-selection-geometry.mjs';

const references=({materialId,documentMaps})=>({materialId,documentMaps});
const units=value=>Array.from({length:value.length},(_,i)=>value.charCodeAt(i));

export function captureSmartMaterial(paint,groupId){
  const tree=materialLayerMetadata(paint.layers,{references:true});
  const layers=paint.layers.map(layer=>({
    label:units(layer.name??''),space:layer.space,...references(layer),
    strokes:[...(layer.strokes??[]),...(layer.maskStrokes??[])].map(stroke=>({
      uv:stroke.uv===true,transformUv:!!stroke.transformUV,clearUv:!!stroke.clearUV,
      block:isStrokeBlock(stroke),hasBindings:!!stroke.bindings?.length
    }))
  }));
  const plan=planSmartMaterial({operation:'capture',tree,layers,groupId,documents:embeddedDocumentIndex(paint.imageDocuments??{})});
  const materials=Object.fromEntries(plan.materialIds.map(id=>{
    const material=paint.materials[id];
    compileLibraryMaterial(material.graph,paint.assets);
    return [id,material];
  }));
  const documents=Object.fromEntries(plan.documentIds.map(id=>[id,paint.imageDocuments[id]]));
  const preset=structuredClone({version:1,layers:plan.indices.map(index=>paint.layers[index]),materials,documents});
  preset.layers[0].parentId=null;
  return preset;
}

export function smartMaterialAssets(preset){
  return new Set(planSmartMaterial({operation:'assets',
    layers:preset.layers.map(layer=>({image:layer.image,mask:layer.mask,maps:Object.values(layer.maps??{})})),
    materials:Object.values(preset.materials).map(({graph})=>graph.nodes.map(node=>({kind:node.type,asset:node.params.asset}))),
    documents:Object.values(preset.documents).map(doc=>[
      ...doc.layers.flatMap(imageLayerAssets),...(doc.selections??[]).flatMap(selection=>selection.coverage?[selection.coverage]:[])
    ])
  }));
}

export function applySmartMaterial(paint,preset,name,placement,copyId=randomUUID){
  if(!Array.isArray(preset?.layers))throw Error('智能材质格式无效');
  const layerIds=preset.layers.map(()=>copyId());
  const materialIds=Object.fromEntries(Object.keys(preset.materials).map(id=>[id,copyId()]));
  const documents=Object.entries(preset.documents).map(([id,doc])=>({id,copyId:copyId(),name:units(doc.name),
    embeds:doc.layers.flatMap((layer,index)=>layer.embedded?[[index,layer.embedded.documentId]]:[])
  }));
  const plan=planSmartMaterial({operation:'apply',version:preset.version,
    layers:materialLayerMetadata(paint.layers),preset:materialLayerMetadata(preset.layers,{references:true}),
    references:preset.layers.map(references),layerIds,materialIds,documents,
    existingNames:Object.values(paint.imageDocuments??{}).map(doc=>units(doc.name)),documentLimit:imageDocumentLimit,placement
  });
  const next={...paint};
  for(const [id,resource] of Object.entries(preset.materials))
    libraryOperation(next,{op:'library',library:'materials',id:materialIds[id],action:'create',patch:resource});
  const copies=preset.layers.map((layer,index)=>{
    const copy=structuredClone(layer),{anchors,...patch}=plan.layers[index];
    for(const [effect,source] of anchors)copy.maskEffects[effect].source=source;
    return Object.assign(copy,patch);
  });
  copies[0].name=name;
  if(documents.length){
    next.imageDocuments={...paint.imageDocuments};
    for(const [index,{id,copyId}] of documents.entries()){
      const copy=structuredClone(preset.documents[id]);
      copy.name=String.fromCharCode(...plan.documentNames[index]);
      for(const [layer,source] of plan.embeds[index])copy.layers[layer].embedded.documentId=source;
      next.imageDocuments[copyId]=copy;
    }
  }
  const combined=[...paint.layers,...copies];
  next.layers=plan.order.map(index=>combined[index]);
  Object.assign(paint,next);
  return layerIds[0];
}
