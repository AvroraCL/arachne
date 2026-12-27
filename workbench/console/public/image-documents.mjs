import {imageColorSpaces,checkedProjectColorSpace,imageCompositionSpace,imageLabelForRust} from './image-color-spaces.mjs';
export {imageColorSpaces};
import {isBrushImage} from './paint-library.mjs';
// Independent RGBA image documents. Material layers reference their composite by ID.
import {planMaterialLayers} from './material-layer-plan.mjs';
import {imageSelectionFields as uvShapeFields,uvShapePayload} from './uv-selection-region.mjs';
import {layerIsVisible,layerLockOwner} from './paint-layer-tree.mjs';
import {arrangeImageLayer,duplicateImageLayer,groupImageLayers,
  imageLayerInsertion,imageStackBase,planImageLayerInsertion,previewImageLayers,removeImageLayer,setImageLayerClipping,ungroupImageLayer} from './image-layer-tree.mjs';
import {drawingLayerPlan,duplicateImageLayerBatch,planImageLayerDelete,planImageLayerMove,imageLayerLimit,imageBatchSelection,drawingDescendantIds} from './image-layer-batch.mjs';
import {isStrokeBlock,strokeStorageEntry} from './stroke-blocks.mjs';
import {identityImageSpace} from './image-warp.mjs';
import {drawingPanelPlan,drawingDocumentLimit,drawingLayerDefaults,editDrawingLayer,editDrawingMask,editDrawingStroke,editImageDocument,planSmartMaterial,validateDrawingDocuments,validateDrawingStrokes,validSelectionOutline} from './uv-selection-geometry.mjs';
const record=o=>o&&typeof o==='object'&&!Array.isArray(o),id=s=>typeof s==='string'&&/^[\w-]{1,100}$/.test(s);
const exact=(o,keys)=>record(o)&&Object.keys(o).every(k=>keys.includes(k));
export const imageLayerAssets=layer=>[layer.asset,layer.raster,layer.maskRaster?.asset,...(layer.cloneSources??[]),...(layer.selectionSources??[]),...(layer.brushSources??[])].filter(Boolean);
const pair=(values,check)=>Array.isArray(values)&&values.length===2&&values.every(check);
export const fullBlendRange=Object.freeze([0,0,255,255]);
export const maskTransformIdentity=identityImageSpace;
export const imageLayerDefaults=drawingLayerDefaults();
export const imageDocumentLimit=drawingDocumentLimit();
export const hasImageLayerMask=layer=>!!layer&&(layer.maskEnabled||Array.isArray(layer.maskStrokes)||!!layer.maskGradient||!!layer.maskRaster);
export const imageClippingBase=imageStackBase;
export {imageLayersBeforeAdjustment} from './image-layer-tree.mjs';
export function visibleImageLayers(layers){
  return previewImageLayers(layers);
}
function applyMaskFields(record,{clear,patch}){
  for(const key of clear??[])delete record[key];
  Object.assign(record,patch);
}

function editLayerMask(layers,layer,command){
  const {action,reveal,copy,transform}=command;
  const request={action,exists:Boolean(hasImageLayerMask(layer))};
  let source;
  if(action==='createMask'){
    request.reveal=reveal;
    request.selectionFields=Object.keys(command).filter(key=>key!=='rect'||command.rect!==undefined);
  }else if(action==='transferMask'){
    source=layers.find(item=>item.id===command.sourceLayerId);
    request.copy=copy;
    if(source){
      request.source={isTarget:source===layer,exists:Boolean(hasImageLayerMask(source)),
        fields:Object.keys(source),locked:Boolean(layerLockOwner(layers,source)),
        selectionSources:source.selectionSources,brushSources:source.brushSources};
      request.selectionSources=layer.selectionSources;
      request.brushSources=layer.brushSources;
    }
  }else if(action==='invertMask'){
    request.base=layer.maskBase;
    if(layer.maskRaster)request.rasterInverted=!!layer.maskRaster.inverted;
    request.colors=layer.maskGradient?.colors;
    request.inks=layer.maskStrokes?.map(stroke=>isStrokeBlock(stroke)?!!stroke.inverted:stroke.value);
  }else if(action==='transformMask'){
    request.transform=transform;
    request.unlinked=layer.maskLinked===false;
    request.space=layer.maskTransform;
  }

  const plan=editDrawingMask(request);
  applyMaskFields(layer,plan.target);
  for(const key of plan.copyFields??[])layer[key]=structuredClone(source[key]);
  if(plan.source)applyMaskFields(source,plan.source);
  if(plan.createStroke)
    layer.maskStrokes=[{rect:command.rect,...uvShapePayload(command),...plan.createStroke}];
  if(plan.raster)applyMaskFields(layer.maskRaster,plan.raster);
  if(plan.gradient)applyMaskFields(layer.maskGradient,plan.gradient);
  for(const [index,edit] of (plan.strokes??[]).entries())applyMaskFields(layer.maskStrokes[index],edit);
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

// An ordinary dab on a standalone board changes no materials or placed
// documents. Check inactive texture sets as well as the current stack.
export function standaloneImageStroke(paint,operation){
  if(operation?.op!=='image'||operation.action!=='stroke'||operation.target!=='pixels'||
    operation.sourceLayerId!==undefined||operation.stroke?.clone||imageCoverageSources(operation).length||!operation.stroke?.stamps?.length)return false;
  const {documentId,layerId}=operation,images=paint.imageDocuments;
  if(!images?.[documentId]?.layers?.some(l=>l.id===layerId&&l.kind==='pixel'))return false;
  return !Object.values(images).some(image=>image.layers.some(layer=>layer.embedded?.documentId===documentId))&&
    !materialLayers(paint).some(layer=>Object.values(layer.documentMaps??{}).includes(documentId));
}

// A source can be shared across channels and can contain nested instances.
export function materialImageSources(documents,layers){
  const roots=layers.flatMap(layer=>Object.values(layer.documentMaps??{}));
  if(!roots.length)return {};
  const ids=planSmartMaterial({operation:'materialImageSources',documents:embeddedDocumentIndex(documents??{}),roots});
  return Object.fromEntries(ids.map(id=>[id,documents[id]]));
}

const documentFields=({name,width,height,colorSpace,frame,bitDepth})=>({name,width,height,colorSpace,frame,bitDepth});
const documentNames=documents=>Object.entries(documents).map(([key,doc])=>[key,doc.name]);

// Keep assets and embedded sources shared. Only copy editable layer payloads
// after Rust has checked the tree, remapped parent IDs and preserved clipping.
function transferImage(documents,source,o){
  const placing=o.action==='placeDocument';
  if(!exact(o,['op','action','documentId','target',...(placing?['newLayerId']:['layerIds','copyIds'])])||
     !id(o.target)||o.target===o.documentId||!Object.hasOwn(documents,o.target))throw Error('请选择另一张画板');
  const target=documents[o.target],from=imageCompositionSpace(source),to=imageCompositionSpace(target);
  if((from==='linear')!==(to==='linear'))throw Error('数据贴图与彩色画板之间无法直接复制或关联');
  let copies;
  if(placing){
    copies=[editImageDocument({action:o.action,document:documentFields(source),documentId:o.documentId,
      target:documentFields(target),newLayerId:o.newLayerId})];
  }else{
    if(from!==to)throw Error('合成色彩空间不同，请改用关联画板以保留原稿色彩');
    const {layers}=source,{roots,affected}=imageBatchSelection(layers,o.layerIds);
    if(affected.length+target.layers.length>imageLayerLimit)throw Error('目标画板图层数量已达上限');
    const descendantIds=drawingDescendantIds([...layers,...target.layers],o.copyIds,affected.length-roots.length);
    const plan=drawingLayerPlan('transfer',layers,o.layerIds,{copyIds:o.copyIds,descendantIds});
    copies=plan.map(({source,id,parentId})=>{
      const copy=structuredClone(layers[source]);
      copy.id=id;
      if(parentId===null)delete copy.parentId;else copy.parentId=parentId;
      return copy;
    });
  }
  const occupied=new Set(target.layers.map(l=>l.id));
  if(copies.some(l=>occupied.has(l.id)))throw Error('目标画板已存在同编号图层');
  const layers=[...target.layers,...copies];
  if(layers.length>imageLayerLimit)throw Error('目标画板图层数量已达上限');
  if(copies.some(l=>l.embedded)){
    const next={...documents,[o.target]:{...target,layers}};
    embeddedDependencies(next,Object.values(next).flatMap(image=>image.layers));
  }
  target.layers=layers;
}

function embedLayer(paint,documents,doc,layer,o){
  const {id,kind,name,visible,opacity,blend,parentId,clipped,blendIf}=layer;
  const plan=editImageDocument({
    action:o.action,documentId:o.documentId,newDocumentId:o.newDocumentId,
    document:documentFields(doc),documents:documentNames(documents),
    layer:{id,kind,name,visible,opacity,blend,parentId,clipped,blendIf},
    layers:doc.layers.map(({id,kind,parentId,locked})=>({id,kind,parentId,locked:!!locked}))
  });
  const layers=doc.layers,root={...layers[plan.root],...plan.rootPatch};
  for(const key of plan.rootClear)delete root[key];
  plan.source.layers=[root,...plan.members.map(index=>layers[index])];
  if(doc.compositionColorSpace)plan.source.compositionColorSpace=doc.compositionColorSpace;
  paint.imageDocuments={...documents,[o.newDocumentId]:plan.source};
  doc.layers=plan.order.map(index=>index===null?plan.instance:layers[index]);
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
    remember(head.asset);remember(head.raster);remember(head.maskRaster?.asset);
    for(const keys of [head.cloneSources,head.selectionSources,head.brushSources]){
      if(Array.isArray(keys))for(const key of keys)remember(key);
    }
    if(Object.hasOwn(head,'name'))head.name=imageLabelForRust(head.name);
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
    if(header.compositionColorSpace!==undefined&&!paint.workingColorSpace)
      throw Error('旧图像的合成空间需要工程工作色彩空间');
    if(Object.hasOwn(header,'name'))header.name=imageLabelForRust(header.name);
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
  const working=checkedProjectColorSpace(paint.workingColorSpace);
  embeddedDependencies(documents,Object.values(documents).flatMap(doc=>Array.isArray(doc?.layers)?doc.layers:[]));
  validateDrawingMetadata(paint,documents);
  if(working&&Object.values(documents).some(doc=>doc.colorSpace!==working&&doc.colorSpace!=='linear'))
    throw Error('彩色文档必须使用工程工作色彩空间');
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

// A brush above editable content should leave the source and its mask intact.
// The same checks apply to live preview, journal recovery and the actual save.
export function canPaintAbove(doc,layer){
  return ['image','adjustment','shape','gradient'].includes(layer?.kind)&&
    doc.layers.length<imageLayerLimit&&layerIsVisible(doc.layers,layer)&&!layerLockOwner(doc.layers,layer);
}
function firstBrushLayer(doc,command){
  const {sourceLayerId,layerId,target,stroke}=command;
  const source=doc.layers.find(layer=>layer.id===sourceLayerId);
  if(source&&layerLockOwner(doc.layers,source))throw Object.assign(Error('图像图层或上级组已锁定'),{status:423});
  if(!canPaintAbove(doc,source)||target!=='pixels'||stroke?.erase||stroke?.clone||!stroke?.uv||
    !Array.isArray(stroke?.stamps)||!stroke.stamps.length||!(stroke.opacity>0))
    throw Error('请在可见、未锁定的图层上方使用画笔');
  return {action:'addLayer',kind:'pixel',layerId,...imageLayerInsertion(doc.layers,sourceLayerId)};
}

function createImageLayer(doc,{action,patch,layerId,kind}){
  return editDrawingLayer({action,patch,layerId,kind,...strokeCanvas(doc),
    idInUse:doc.layers.some(layer=>layer.id===layerId),
    names:kind==='group'||action==='groupLayers'?doc.layers.map(layer=>layer.name):undefined});
}

function updateImageLayer(doc,layer,patch,assets){
  const {kind,asset,embedded,x,y,scale,stretch,rotation,shape,warp,maskEnabled,maskLinked,maskTransform,maskGradient,maskRaster,
    maskStrokes,maskWarpSteps}=layer;
  const source=embedded??assets[patch&&Object.hasOwn(patch,'asset')?patch.asset:asset];
  const plan=editDrawingLayer({action:'updateLayer',patch,...strokeCanvas(doc),
    previous:{kind,asset,x,y,scale,stretch,rotation,shape,warp,maskEnabled,maskLinked,maskTransform,maskGradient,maskRaster,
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
// Pixel translations are edits, not x/y properties. Track the remaining
// displacement per saved view, even when old strokes are compacted on disk.
function movedPixels(doc,id,tr){
  if(!doc.layerComps||!tr||tr.copy||tr.coverage||tr.regions||tr.polygon||tr.feather||
     tr.rect?.join()!=='0,0,1,1'||tr.angle||tr.scale?.join()!=='1,1')return;
  for(const view of doc.layerComps){
    const row=view.position&&view.layers.find(item=>item.id===id&&item.kind==='pixel');
    if(!row)continue;
    const delta=tr.offset.map((n,i)=>(row.shift?.[i]??0)-n);
    if(delta.some(n=>Math.abs(n)>1e-12))row.shift=delta;
    else delete row.shift;
  }
}
function compPlan(doc,command,options,views=doc.layerComps??[]){
  const layers=doc.layers.map(({id,kind,visible,x,y,maskTransform,gradientTransform,opacity,blend,styles,blendIf})=>
    ({id,kind,visible,x,y,maskTransform,gradientTransform,opacity,blend,styles,blendIf}));
  return drawingPanelPlan({action:'comps',command,options,views,layers});
}
// Compare only the channels tracked by the saved view. Ask the same Rust
// planner used to apply it, without creating a draft, writing history or
// reading any stroke payloads.
export function drawingCompStatus(doc,name){
  const view=doc?.layerComps?.find(v=>v.name===name);
  if(!view)return '';
  const kinds=new Map(doc.layers.map(l=>[l.id,l.kind]));
  if(view.layers.some(l=>kinds.get(l.id)!==l.kind))return '图层缺失';
  if(compPlan(doc,'applyComp',{name},[view]).edits.length)return '已修改';
  return view.layers.length!==doc.layers.length?'含新图层':'';
}
function editComp(doc,o){
  if(!exact(o,['op','action','documentId','patch'])||
     !exact(o.patch,['name','visibility','position','appearance']))throw Error('图层复合命令无效');
  const plan=compPlan(doc,o.action,o.patch);
  if(plan.views){
    if(plan.views.length)doc.layerComps=plan.views;else delete doc.layerComps;
    return;
  }
  // Prepare every change first. A locked child must not leave a half-applied view.
  const next=doc.layers.slice(),shifts=[];
  for(const {id,patch,shift} of plan.edits){
    const index=next.findIndex(l=>l.id===id),layer=next[index],owner=layerLockOwner(doc.layers,layer);
    if(owner&&(owner!==layer||shift||Object.keys(patch).some(k=>k!=='visible')))
      throw Object.assign(Error('图层或上级组已锁定，无法应用复合'),{status:423});
    if((shift||['x','y','gradientTransform','maskTransform'].some(k=>k in patch))&&layerLockOwner(doc.layers,layer,'positionLocked'))
      throw Object.assign(Error('图层位置已锁定，无法应用复合'),{status:423});
    const copy=next[index]={...layer};
    if(shift){
      copy.strokes=[...(layer.strokes??[])];
      const transform={rect:[0,0,1,1],offset:shift,scale:[1,1],angle:0,interpolation:'linear'};
      applyPixelEdit(copy,{action:'transform',transform});
      shifts.push([id,transform]);
    }
    for(const [key,value] of Object.entries(patch)){
      if(value===null)delete copy[key];else copy[key]=value;
    }
  }
  doc.layers=next;
  for(const [id,transform] of shifts)movedPixels(doc,id,transform);
}
export function imageDocumentOperation(paint,o){
  if(!exact(o,['op','action','documentId','newDocumentId','layerId','layerIds','copyIds','parentId','anchorId','placement','sourceLayerId','reveal','copy','clipped','patch','kind','target','stroke','transform','transforms','rect',...uvShapeFields,'index','channel','materialLayerId','newLayerId'])||!id(o.documentId))throw Error('图像文档命令无效');
  const documents=paint.imageDocuments??={},doc=Object.hasOwn(documents,o.documentId)?documents[o.documentId]:null;
  const {action,documentId,newDocumentId,newLayerId,patch}=o;
  const request=()=>({action,documentId,patch,document:doc&&documentFields(doc),workingColorSpace:paint.workingColorSpace});
  if(action==='create'){
    const created=editImageDocument(request());
    paint.imageDocuments={...documents,[documentId]:created};return;
  }
  if(!doc)throw Error('图像文档不存在');
  if(action==='copyToDocument'||action==='placeDocument')return transferImage(documents,doc,o);
  if(['saveComp','updateComp','applyComp','removeComp'].includes(action))return editComp(doc,o);
  if(['resizeCanvas','cropCanvas','resizeImage','update'].includes(action)){
    Object.assign(doc,editImageDocument(request()));return;
  }
  if(action==='duplicate'||action==='linkedColorCopy'||action==='straightenCopy'){
    const edited=editImageDocument({...request(),newDocumentId,newLayerId,documents:documentNames(documents)});
    const copy=action==='duplicate'?{...structuredClone(doc),...edited}:edited;
    paint.imageDocuments={...documents,[newDocumentId]:copy};return;
  }
  if(['saveSelection','deleteSelection','savePath','deletePath'].includes(action)){
    // Retain stored geometry in the document and submit only the identifiers.
    const selection=action.endsWith('Selection');
    const plan=editImageDocument({...request(),commandKeys:Object.keys(o),
      patch:selection?{name:patch?.name}:patch,
      patchKeys:record(patch)?Object.keys(patch):null,
      savedSelections:selection?(doc.selections??[]).map(item=>item.name):undefined,
      savedPaths:selection?undefined:(doc.paths??[]).map(item=>item.id)});
    if(plan.removeField)delete doc[plan.field];
    else{
      const items=doc[plan.field]??=[];
      const insert=plan.insert?[Object.assign(structuredClone(patch),plan.patch)]:[];
      items.splice(plan.index,plan.deleteCount,...insert);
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
    else Object.assign(paint.layers[plan.index],plan.patch);
    return;
  }
  const firstDab=action==='stroke'&&o.sourceLayerId!==undefined;
  if(action==='addLayer'||firstDab){
    const add=firstDab?firstBrushLayer(doc,o):o;
    const draft=createImageLayer(doc,add);
    const {index,parentId:parent,clipped}=planImageLayerInsertion(doc.layers,{...add,index:add.index??doc.layers.length});
    const layer={...draft.layer,...(parent?{parentId:parent}:{}),...(clipped?{clipped:true}:{}),...draft.patch};
    retainCoverage(layer,imageCoverageSources(o));
    if(firstDab)applyImageStroke(doc,layer,o,paint.assets);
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
    if(!exact(o,['op','action','documentId','transforms','copyIds']))throw Error('请选择要变换的图层');
    // Preview and commit use the same tree. Publish the new roots only after
    // both the copy plan and the complete transform have passed validation.
    let layers=doc.layers,transforms=o.transforms;
    if(o.copyIds!==undefined){
      if(!Array.isArray(transforms)||transforms.length!==1||!transforms[0]?.layerIds)throw Error('请选择要复制的图层');
      layers=duplicateImageLayerBatch(layers,transforms[0].layerIds,o.copyIds);
      transforms=[{...transforms[0],layerIds:o.copyIds}];
    }
    const edits=drawingLayerPlan('layoutTransforms',layers,undefined,{transforms},paint.assets);
    for(const {index,patch,stroke} of edits){
      const layer=layers[index];
      Object.assign(layer,patch);
      if(stroke){(layer.strokes??=[]).push(stroke);movedPixels(doc,layer.id,stroke.transformUV);}
    }
    doc.layers=layers;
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
  const moves=o.action==='transform'||o.action==='transformMask'||o.action==='updateLayer'&&
    ['x','y','scale','rotation','stretch','warp','maskTransform','gradientTransform'].some(k=>Object.hasOwn(o.patch??{},k));
  if(moves&&layerLockOwner(doc.layers,layer,'positionLocked'))
    throw Object.assign(Error('图层位置已锁定'),{status:423});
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
  else if(['transform','clear','cutPixels'].includes(o.action)){
    applyPixelEdit(layer,o);
    if(o.action==='transform')movedPixels(doc,layer.id,o.transform);
  }
  else throw Error('不支持的图像命令');
}
