import {imageColorSpaces} from './image-color-spaces.mjs';
export {imageColorSpaces};
import {isBrushImage} from './paint-library.mjs';
// Independent RGBA image documents. Material layers reference their composite by ID.
import {planMaterialLayers} from './material-layer-plan.mjs';
import {imageSelectionFields as uvShapeFields,uvShapePayload} from './uv-selection-region.mjs';
import {layerLockOwner} from './paint-layer-tree.mjs';
import {arrangeImageLayer,duplicateImageLayer,groupImageLayers,
  imageStackBase,planImageLayerInsertion,previewImageLayers,removeImageLayer,setImageLayerClipping,ungroupImageLayer} from './image-layer-tree.mjs';
import {drawingLayerPlan,duplicateImageLayerBatch,planImageLayerDelete,planImageLayerMove} from './image-layer-batch.mjs';
import {isStrokeBlock,strokeStorageEntry} from './stroke-blocks.mjs';
import {identityImageSpace} from './image-warp.mjs';
import {drawingDocumentLimit,drawingLayerDefaults,editDrawingLayer,editDrawingMask,editDrawingStroke,editImageDocument,planSmartMaterial,validateDrawingDocuments,validateDrawingStrokes,validSelectionOutline} from './uv-selection-geometry.mjs';
const record=o=>o&&typeof o==='object'&&!Array.isArray(o),id=s=>typeof s==='string'&&/^[\w-]{1,100}$/.test(s);
const exact=(o,keys)=>record(o)&&Object.keys(o).every(k=>keys.includes(k));
export const imageLayerAssets=layer=>[layer.asset,layer.raster,...(layer.cloneSources??[]),...(layer.selectionSources??[]),...(layer.brushSources??[])].filter(Boolean);
const pair=(values,check)=>Array.isArray(values)&&values.length===2&&values.every(check);
export const fullBlendRange=Object.freeze([0,0,255,255]);
export const maskTransformIdentity=identityImageSpace;
export const imageLayerDefaults=drawingLayerDefaults();
export const imageDocumentLimit=drawingDocumentLimit();
export const hasImageLayerMask=layer=>!!layer&&(layer.maskEnabled||Array.isArray(layer.maskStrokes)||!!layer.maskGradient);
export const imageClippingBase=imageStackBase;
export {imageLayersBeforeAdjustment} from './image-layer-tree.mjs';
export function visibleImageLayers(layers){
  return previewImageLayers(layers);
}
function applyMaskPlan(layer,{clear,patch}){
  for(const key of clear??[])delete layer[key];
  Object.assign(layer,patch);
}

export function clearImageLayerMask(layer){
  applyMaskPlan(layer,editDrawingMask({action:'clearMask'}));
}

function editLayerMask(layers,layer,command){
  const {action,reveal,copy,transform}=command;
  const request={action,exists:hasImageLayerMask(layer)};
  let source;
  if(action==='createMask'){
    request.reveal=reveal;
    request.selection=command.rect!==undefined||uvShapeFields.some(key=>Object.hasOwn(command,key));
  }else if(action==='transferMask'){
    source=layers.find(item=>item.id===command.sourceLayerId);
    request.copy=copy;
    if(source!==layer&&hasImageLayerMask(source)){
      request.source={fields:Object.keys(source),locked:!!layerLockOwner(layers,source),
        selectionSources:source.selectionSources,brushSources:source.brushSources};
      request.selectionSources=layer.selectionSources;
      request.brushSources=layer.brushSources;
    }
  }else if(action==='invertMask'){
    request.base=layer.maskBase;
    request.colors=layer.maskGradient?.colors;
    request.inks=layer.maskStrokes?.map(stroke=>isStrokeBlock(stroke)?!!stroke.inverted:stroke.value);
  }else if(action==='transformMask'){
    request.transform=transform;
    request.unlinked=layer.maskLinked===false;
    request.space=layer.maskTransform;
  }

  const plan=editDrawingMask(request);
  applyMaskPlan(layer,plan);
  if(action==='createMask'&&plan.strokeValue!==null){
    layer.maskStrokes=[{uv:true,rect:command.rect,...uvShapePayload(command),opacity:1,value:plan.strokeValue}];
  }else if(action==='transferMask'){
    for(const key of plan.fields)layer[key]=structuredClone(source[key]);
    if(plan.selectionSources)layer.selectionSources=plan.selectionSources;
    if(plan.brushSources)layer.brushSources=plan.brushSources;
    if(plan.move)applyMaskPlan(source,plan);
  }else if(action==='invertMask'){
    if(layer.maskGradient)layer.maskGradient.colors=plan.colors;
    for(const [index,ink] of plan.inks.entries()){
      const stroke=layer.maskStrokes[index];
      if(typeof ink==='number')stroke.value=ink;
      else if(ink)stroke.inverted=true;
      else delete stroke.inverted;
    }
  }
}
export function surfaceToImageCommand(op,documentId){
  if(op.op==='stroke'){
    const {values,channels,...stroke}=op.stroke;
    return {op:'image',action:'stroke',documentId,layerId:op.id,target:op.target==='mask'?'mask':'pixels',stroke:{...stroke,...(values?{color:values.color}:{})}};
  }
  if(op.op==='update'){const {uvScale,...patch}=op.patch;return {op:'image',action:'updateLayer',documentId,layerId:op.id,patch:{...patch,...(uvScale?{stretch:uvScale}:{})}};}
  if(op.op==='transformUV')return {op:'image',action:'transform',documentId,layerId:op.id,transform:op.transform};
  if(op.op==='clearUV')return {op:'image',action:'clear',documentId,layerId:op.id,rect:op.rect,...uvShapePayload(op)};
  throw Error('图像编辑命令无效');
}
const embeddedIds=layers=>layers.flatMap(layer=>layer?.embedded?[layer.embedded.documentId??'']:[]);
export function embeddedDocumentIndex(documents){
  return Object.fromEntries(Object.entries(documents).map(([key,doc])=>[key,Array.isArray(doc?.layers)?embeddedIds(doc.layers):null]));
}

// The same closure feeds image previews, material fingerprints and portable resources.
export function embeddedDependencies(documents,layers){
  const roots=embeddedIds(layers);
  if(!roots.length)return {};
  const ids=planSmartMaterial({operation:'embeddedDependencies',documents:embeddedDocumentIndex(documents),roots});
  return Object.fromEntries(ids.map(id=>[id,documents[id]]));
}

function materialLayers(paint){
  return paint.layers.concat(Object.values(paint.textureSets??{}).flatMap(set=>set.layers));
}

// A source can be shared across channels and can contain nested instances.
export function materialImageSources(documents,layers){
  const ids=[...new Set(layers.flatMap(layer=>Object.values(layer.documentMaps??{})))].sort();
  const direct=Object.fromEntries(ids.map(id=>[id,documents[id]]));
  return {...direct,...embeddedDependencies(documents,ids.flatMap(id=>direct[id].layers))};
}

const documentFields=({name,width,height,colorSpace,frame})=>({name,width,height,colorSpace,frame});
const documentNames=documents=>Object.entries(documents).map(([key,doc])=>[key,doc.name]);

function embedLayer(paint,documents,doc,layer,o){
  const {parentId,clipped,blendIf,...root}=layer;
  const {id,kind,name,visible,opacity,blend}=layer;
  const {source,instance,members,rootPatch}=editImageDocument({
    action:o.action,documentId:o.documentId,newDocumentId:o.newDocumentId,
    document:documentFields(doc),documents:documentNames(documents),
    layer:{id,kind,name,visible,opacity,blend,parentId,clipped,blendIf},
    layers:doc.layers.map(({id,kind,parentId,locked})=>({id,kind,parentId,locked:!!locked}))
  });
  source.layers=[{...root,...rootPatch},...members.map(index=>doc.layers[index])];
  paint.imageDocuments={...documents,[o.newDocumentId]:source};
  const removed=new Set(members);
  doc.layers=doc.layers.flatMap((item,index)=>item===layer?[instance]:removed.has(index)?[]:[item]);
}
function validateDrawingMetadata(paint,documents){
  const assets=Object.create(null);
  const remember=key=>{
    if(typeof key!=='string'||Object.hasOwn(assets,key)||!Object.hasOwn(paint.assets??{},key))return;
    const {width,height,purpose}=paint.assets[key]??{};
    assets[key]={width,height,purpose};
  };
  const layerHeader=layer=>{
    if(!record(layer))return layer;
    // Stroke samples and blocks use dedicated validation without a JSON copy.
    const {strokes,maskStrokes,...head}=layer;
    remember(head.asset);remember(head.raster);
    for(const keys of [head.cloneSources,head.selectionSources,head.brushSources]){
      if(Array.isArray(keys))for(const key of keys)remember(key);
    }
    return head;
  };
  const selectionHeader=selection=>{
    if(!record(selection))return selection;
    const {outline,...head}=selection;
    remember(head.coverage);
    if(outline!==undefined)head.outline=validSelectionOutline(outline);
    return head;
  };
  const headers=Object.fromEntries(Object.entries(documents).map(([key,doc])=>{
    if(!record(doc))return [key,doc];
    const {layers,selections,...header}=doc;
    return [key,{...header,layers:Array.isArray(layers)?layers.map(layerHeader):layers,
      selections:Array.isArray(selections)?selections.map(selectionHeader):selections}];
  }));
  const bindings=materialLayers(paint).filter(layer=>layer.documentMaps!==undefined)
    .map(({kind,documentMaps})=>({kind,documentMaps}));
  if(Object.keys(headers).length||bindings.length)
    validateDrawingDocuments({documents:headers,assets,bindings,fonts:paint.textFonts});
}

function drawingStrokeHeader(stroke){
  if(!record(stroke))return null;
  const {stamps,breaks,regions,polygon,transformUV,clearUV,...header}=stroke;
  // Geometry is already checked through typed buffers. Keep only field presence here.
  if(stamps!==undefined)header.stamps=true;
  if(breaks!==undefined)header.breaks=true;
  if(regions!==undefined)header.regions=true;
  if(polygon!==undefined)header.polygon=true;
  if(transformUV!==undefined)header.transformUV=transformUV?{coverage:transformUV.coverage}:transformUV;
  if(clearUV!==undefined)header.clearUV=!!clearUV;
  return header;
}

function validateStrokeGeometry(stroke,mask,checkStroke,checkedUVTransform){
  if(stroke.transformUV)checkedUVTransform(stroke.transformUV,true);
  else if(stroke.clearUV)checkStroke({uv:true,rect:stroke.clearUV,...uvShapePayload(stroke),opacity:1,value:0},true,true);
  else if(stroke.flood!==undefined){
    if(stroke.clip!==undefined||uvShapeFields.some(key=>Object.hasOwn(stroke,key)))
      checkStroke({uv:true,rect:stroke.clip,...uvShapePayload(stroke),opacity:1,value:0},true,true);
  }else{
    const {maskSpace,maskWarpIndex,...inkStroke}=stroke;
    checkStroke(inkStroke,mask,true);
  }
}

export function validateImageDocuments(paint,{checkStroke,checkedUVTransform,unpackStrokeBlock,checkPending=true}){
  const documents=paint.imageDocuments??{};
  if(!record(documents)||Object.keys(documents).length>imageDocumentLimit)throw Error('工程最多包含 16 个图像文档');
  embeddedDependencies(documents,Object.values(documents).flatMap(doc=>Array.isArray(doc?.layers)?doc.layers:[]));
  validateDrawingMetadata(paint,documents);
  const strokeLayers=[],geometry=[],storage=[];
  for(const doc of Object.values(documents)){
    for(const layer of doc.layers){
      const strokesByTarget=[];
      for(const [field,mask] of [['strokes',false],['maskStrokes',true]]){
        const strokes=layer[field]??[];
        if(!Array.isArray(strokes)||!mask&&layer.kind!=='pixel'&&strokes.length)throw Error('图像笔触无效');
        const items=[],entries=[];
        for(const stroke of strokes){
          const block=isStrokeBlock(stroke);
          if(block||checkPending)entries.push(strokeStorageEntry(stroke));
          if(block){
            if(unpackStrokeBlock)items.push(...unpackStrokeBlock(stroke,{mask}));
          }else items.push(stroke);
        }
        if(entries.length)storage.push([mask,entries]);
        geometry.push([items,mask]);
        strokesByTarget.push(items.map(drawingStrokeHeader));
      }
      const [pixels,masks]=strokesByTarget;
      if(pixels.length||masks.length)strokeLayers.push({pixels,masks,selections:layer.selectionSources??[],
        brushes:layer.brushSources??[],samples:layer.cloneSources??[],warpCount:layer.maskWarpSteps?.length??0});
    }
  }
  if(storage.length||strokeLayers.length)validateDrawingStrokes({layers:strokeLayers,storage,checkPending});
  for(const [strokes,mask] of geometry)for(const stroke of strokes)validateStrokeGeometry(stroke,mask,checkStroke,checkedUVTransform);
}
export function imageCoverageSources(o){
  return [o.coverage,o.stroke?.coverage,o.transform?.coverage,o.patch?.coverage,o.patch?.gradient?.coverage,o.patch?.maskGradient?.coverage]
    .filter(value=>value!==undefined);
}
function retainCoverage(layer,sources){
  if(sources.length)layer.selectionSources=[...new Set([...(layer.selectionSources??[]),...sources])];
}
const strokeCanvas=doc=>({frame:doc.frame,size:[doc.width,doc.height]});

function createImageLayer(doc,{action,patch,layerId,kind}){
  return editDrawingLayer({action,patch,layerId,kind,...strokeCanvas(doc),
    idInUse:doc.layers.some(layer=>layer.id===layerId),
    names:kind==='group'||action==='groupLayers'?doc.layers.map(layer=>layer.name):undefined});
}

function updateImageLayer(doc,layer,patch,assets){
  const {kind,asset,embedded,x,y,scale,stretch,rotation,shape,warp,maskEnabled,maskLinked,maskTransform,maskGradient,
    maskStrokes,maskWarpSteps}=layer;
  const source=embedded??assets[patch&&Object.hasOwn(patch,'asset')?patch.asset:asset];
  const plan=editDrawingLayer({action:'updateLayer',patch,...strokeCanvas(doc),
    previous:{kind,asset,x,y,scale,stretch,rotation,shape,warp,maskEnabled,maskLinked,maskTransform,maskGradient,
      hasMaskStrokes:Array.isArray(maskStrokes),maskStrokeCount:maskStrokes?.length,maskWarpCount:maskWarpSteps?.length},
    asset:source&&{width:source.width,height:source.height}});
  Object.assign(layer,plan.patch);
  for(const key of plan.clear)delete layer[key];
  if(plan.emptyMask)layer.maskStrokes=[];
  if(plan.warpStep)layer.maskWarpSteps=[...(layer.maskWarpSteps??[]),plan.warpStep];
}

function applyImageStroke(doc,layer,command,assets){
  const {action,target,stroke}=command;
  const cloneSources=[stroke?.clone?.asset,stroke?.clone?.backdrop].filter(id=>id!==undefined);
  const brushSources=[stroke?.tip?.tipAsset,stroke?.tip?.textureAsset].filter(id=>id!==undefined)
    .map(id=>[id,typeof id==='string'&&isBrushImage(assets[id])]);
  const plan=editDrawingStroke({action,target,kind:layer.kind,alphaLocked:!!layer.alphaLocked,
    maskSpace:layer.maskTransform,maskWarpIndex:layer.maskWarpSteps?.length,...strokeCanvas(doc),
    rect:stroke?.rect,explicitClip:!!stroke?.clip,strokeKeys:record(stroke)?Object.keys(stroke):null,
    erase:!!stroke?.erase,cloneSources,brushSources});
  if(plan.target==='maskStrokes')layer.maskEnabled=true;
  for(const key of ['cloneSources','brushSources']){
    if(plan[key].length)layer[key]=[...new Set([...(layer[key]??[]),...plan[key]])];
  }
  (layer[plan.target]??=[]).push({...structuredClone(stroke),...plan.patch});
}

function applyPixelEdit(layer,command){
  const {action,transform}=command;
  const plan=editDrawingStroke({action,kind:layer.kind,alphaLocked:!!layer.alphaLocked,
    maskLinked:layer.maskLinked!==false&&hasImageLayerMask(layer),maskSpace:layer.maskTransform,
    selection:action==='transform'?transform:command});
  (layer.strokes??=[]).push(plan.stroke);
  if(plan.maskTransform)layer.maskTransform=plan.maskTransform;
}
export function imageDocumentOperation(paint,o){
  if(!exact(o,['op','action','documentId','newDocumentId','layerId','layerIds','copyIds','parentId','anchorId','placement','sourceLayerId','reveal','copy','clipped','patch','kind','target','stroke','transform','transforms','rect',...uvShapeFields,'index','channel','materialLayerId','newLayerId'])||!id(o.documentId))throw Error('图像文档命令无效');
  const documents=paint.imageDocuments??={},doc=Object.hasOwn(documents,o.documentId)?documents[o.documentId]:null;
  const {action,documentId,newDocumentId,newLayerId,patch}=o;
  const request=()=>({action,documentId,patch,document:doc&&documentFields(doc)});
  if(action==='create'){
    const created=editImageDocument(request());
    paint.imageDocuments={...documents,[documentId]:created};return;
  }
  if(!doc)throw Error('图像文档不存在');
  if(['resizeCanvas','cropCanvas','resizeImage','update'].includes(action)){
    Object.assign(doc,editImageDocument(request()));return;
  }
  if(action==='duplicate'||action==='linkedColorCopy'){
    const edited=editImageDocument({...request(),newDocumentId,newLayerId,documents:documentNames(documents)});
    const copy=action==='duplicate'?{...structuredClone(doc),...edited}:edited;
    paint.imageDocuments={...documents,[newDocumentId]:copy};return;
  }
  if(action==='saveSelection'||action==='deleteSelection'){
    if(!exact(o,['op','action','documentId','patch']))throw Error('请输入选区名称');
    // The outline and coverage payload stay in the document, outside the planner.
    const {index,name}=editImageDocument({...request(),
      patch:{name:patch?.name},patchKeys:record(patch)?Object.keys(patch):null,
      savedKeys:(doc.selections??[]).map(selection=>selection.name)});
    if(action==='saveSelection')(doc.selections??=[]).push({...structuredClone(patch),name});
    else{
      doc.selections.splice(index,1);
      if(!doc.selections.length)delete doc.selections;
    }
    return;
  }
  if(action==='savePath'||action==='deletePath'){
    const {index}=editImageDocument({...request(),
      savedKeys:(doc.paths??[]).map(path=>path.id)});
    if(action==='savePath'){
      const paths=doc.paths??=[];
      paths[index??paths.length]=structuredClone(patch);
    }else{
      doc.paths.splice(index,1);
      if(!doc.paths.length)delete doc.paths;
    }
    return;
  }
  if(action==='remove'){
    editImageDocument({...request(),
      documentReferences:Object.values(documents).flatMap(doc=>embeddedIds(doc.layers)),
      materialReferences:materialLayers(paint).flatMap(layer=>Object.values(layer.documentMaps??{}))});
    delete documents[documentId];return;
  }
  if(o.action==='bind'){
    const plan=planMaterialLayers('materialBindDrawing',paint.layers,{targetId:o.materialLayerId,newId:o.newLayerId,
      documentBinding:{document:documentId,name:doc.name,channel:o.channel??null}});
    if(plan.layer)paint.layers.push(plan.layer);
    else{
      const layer=paint.layers[plan.index];
      layer.documentMaps={...layer.documentMaps,[plan.channel]:plan.document};
      layer.channels[plan.channel]=true;
      if(layer.maps)delete layer.maps[plan.channel];
    }
    return;
  }
  if(o.action==='addLayer'){
    const draft=createImageLayer(doc,o);
    const {index,parentId:parent,clipped}=planImageLayerInsertion(doc.layers,{...o,index:o.index??doc.layers.length});
    const layer={...draft.layer,...(parent?{parentId:parent}:{}),...(clipped?{clipped:true}:{}),...draft.patch};
    retainCoverage(layer,imageCoverageSources(o));
    doc.layers.splice(index,0,layer);
    return;
  }
  if(o.action==='groupLayers'){
    const draft=createImageLayer(doc,o);
    groupImageLayers(doc,o.layerIds,{...draft.layer,...draft.patch});
    return;
  }
  const batchFields=['op','action','documentId','layerIds'];
  if(o.action==='layoutLayers'){
    if(!exact(o,['op','action','documentId','transforms']))throw Error('请选择要变换的图层');
    const edits=drawingLayerPlan('layoutTransforms',doc.layers,undefined,{transforms:o.transforms});
    for(const {index,patch,stroke} of edits){
      const layer=doc.layers[index];
      Object.assign(layer,patch);
      if(stroke)(layer.strokes??=[]).push(stroke);
    }
    return;
  }
  if(o.action==='moveLayers'){
    if(!exact(o,[...batchFields,'anchorId','placement']))throw Error('图层移动参数无效');
    const plan=planImageLayerMove(doc.layers,o.layerIds,o);
    if(!plan.changed)throw Error('图层顺序没有变化');
    doc.layers=plan.layers;return;
  }
  if(o.action==='duplicateLayers'){
    if(!exact(o,[...batchFields,'copyIds']))throw Error('图层复制参数无效');
    doc.layers=duplicateImageLayerBatch(doc.layers,o.layerIds,o.copyIds);return;
  }
  if(o.action==='removeLayers'){
    if(!exact(o,batchFields))throw Error('图层删除参数无效');
    doc.layers=planImageLayerDelete(doc.layers,o.layerIds).layers;return;
  }
  const index=doc.layers.findIndex(l=>l.id===o.layerId),layer=doc.layers[index];if(!layer)throw Error('图像图层不存在');
  const owner=layerLockOwner(doc.layers,layer);
  if(owner&&!(owner===layer&&o.action==='updateLayer'&&Object.keys(o.patch??{}).every(k=>['locked','visible'].includes(k))))
    throw Object.assign(Error('图像图层或上级组已锁定'),{status:423});
  if(o.action==='embedLayer'){embedLayer(paint,documents,doc,layer,o);return;}
  retainCoverage(layer,imageCoverageSources(o));
  if(o.action==='updateLayer'){
    updateImageLayer(doc,layer,o.patch,paint.assets);
  }
  else if(o.action==='setClipping'){
    setImageLayerClipping(doc.layers,layer,o.clipped);
  }
  else if(['createMask','transferMask','invertMask','removeMask','transformMask'].includes(o.action)){
    editLayerMask(doc.layers,layer,o);
  }
  else if(o.action==='removeLayer')removeImageLayer(doc,layer);
  else if(o.action==='ungroupLayer')ungroupImageLayer(doc,layer);
  else if(o.action==='duplicateLayer'){
    if(!id(o.patch?.id)||doc.layers.some(l=>l.id===o.patch.id))throw Error('图像副本编号无效');
    duplicateImageLayer(doc,layer,o.patch.id);
  }
  else if(o.action==='moveLayer'){
    arrangeImageLayer(doc,layer,o);
  }
  else if(o.action==='stroke')applyImageStroke(doc,layer,o,paint.assets);
  else if(['transform','clear','cutPixels'].includes(o.action))applyPixelEdit(layer,o);
  else throw Error('不支持的图像命令');
}
