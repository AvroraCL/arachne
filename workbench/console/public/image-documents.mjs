import {imageColorSpaces} from './image-color-spaces.mjs';
export {imageColorSpaces};
import {checkImageStyles} from './image-text-style.mjs';
import {isBrushImage} from './paint-library.mjs';
// Independent RGBA image documents. Material layers reference their composite by ID.
import {paintChannels} from './paint-channels.mjs';
import {imageSelectionFields as uvShapeFields,uvShapePayload,validSelectionOutline} from './uv-selection-region.mjs';
import {checkImageAdjustment} from './image-adjustments.mjs';
import {validImageShape} from './image-shapes.mjs';
import {layerLockOwner,layerParent} from './paint-layer-tree.mjs';
import {arrangeImageLayer,duplicateImageLayer,groupImageLayers,imageGroupBlend,
  imageStackBase,planImageLayerInsertion,previewImageLayers,removeImageLayer,setImageLayerClipping,ungroupImageLayer} from './image-layer-tree.mjs';
import {duplicateImageLayerBatch,planImageLayerDelete,planImageLayerMove} from './image-layer-batch.mjs';
import {isStrokeBlock,checkStrokeBlock} from './stroke-blocks.mjs';
import {imageLayoutTargets} from './image-layout.mjs';
import {identityImageSpace,imagePlacement,validImageWarp} from './image-warp.mjs';
import {drawingDocumentLimit,drawingLayerFields,editDrawingMask,editDrawingStroke,editImageDocument,linkedMaskTransformGeometry,mapLayoutLayers,transformImageSpaceGeometry,planSmartMaterial,validateDrawingDocuments,validateDrawingStrokes} from './uv-selection-geometry.mjs';
const record=o=>o&&typeof o==='object'&&!Array.isArray(o),id=s=>typeof s==='string'&&/^[\w-]{1,100}$/.test(s),unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
const exact=(o,keys)=>record(o)&&Object.keys(o).every(k=>keys.includes(k));
const label=s=>typeof s==='string'&&!!s.trim()&&s.length<=100;
const ink=s=>typeof s==='string'&&/^#[a-f\d]{6}$/i.test(s);
const cloneAsset=s=>typeof s==='string'&&/^[a-f\d]{64}$/.test(s);
export const imageLayerAssets=layer=>[layer.asset,layer.raster,...(layer.cloneSources??[]),...(layer.selectionSources??[]),...(layer.brushSources??[])].filter(Boolean);
const layerFields=drawingLayerFields();
const layerNames={pixel:'像素层',image:'图像层',gradient:'渐变填充',adjustment:'调整图层',shape:'形状层',group:'图层组'};
const pair=(values,check)=>Array.isArray(values)&&values.length===2&&values.every(check);
export const fullBlendRange=Object.freeze([0,0,255,255]);
export function checkImageBlendIf(value){
  if(!exact(value,['source','backdrop'])||!['source','backdrop'].every(key=>{
    const stops=value[key];
    return Array.isArray(stops)&&stops.length===4&&stops.every((n,i)=>Number.isInteger(n)&&n>=0&&n<=255&&(!i||n>=stops[i-1]));
  }))throw Error('明暗混合端点必须在 0–255 之间，并从左到右递增');
}
const maskCoordinate=n=>Number.isFinite(n)&&Math.abs(n)<=4096;
export const maskTransformIdentity=identityImageSpace;
const validMaskTransform=m=>Array.isArray(m)&&m.length===6&&m.every(n=>Number.isFinite(n)&&Math.abs(n)<=4096)&&
  Math.abs(m[0]*m[3]-m[1]*m[2])>1e-12;
const transformImageSpace=(space,transform)=>transformImageSpaceGeometry(space??maskTransformIdentity,transform);
function moveLayerMask(layer,transform){layer.maskTransform=transformImageSpace(layer.maskTransform,transform);}
function retainMaskTransform(layer,previous){
  if(layer.maskLinked===false||!hasImageLayerMask(layer)||!['image','shape'].includes(layer.kind))return;
  const next=linkedMaskTransformGeometry(layer.maskTransform??maskTransformIdentity,previous,layer);
  if(next)layer.maskTransform=next;
}
function retainMaskWarp(layer,previous,assets){
  if(layer.maskLinked===false||!['image','shape'].includes(layer.kind)||
     JSON.stringify(previous.warp)===JSON.stringify(layer.warp))return;
  const placement=imagePlacement(layer,assets);
  if(!placement)throw Error('图像素材无效');
  layer.maskWarpSteps=[...(layer.maskWarpSteps??[]),{from:previous.warp??null,to:layer.warp??null,
    space:[...(layer.maskTransform??maskTransformIdentity)],placement:placement.matrix}];
}
function validMaskWarpStep(step){
  return exact(step,['from','to','space','placement'])&&
    (step.from!==null||step.to!==null)&&[step.from,step.to].every(warp=>warp===null||validImageWarp(warp))&&
    validMaskTransform(step.space)&&Array.isArray(step.placement)&&step.placement.length===6&&
    step.placement.every(n=>Number.isFinite(n)&&Math.abs(n)<=64)&&
    step.placement[0]*step.placement[3]!==step.placement[1]*step.placement[2];
}
const validMaskWarpIndex=(index,layer)=>index===undefined||Number.isInteger(index)&&index>=0&&index<=(layer.maskWarpSteps?.length??0);
function checkGradient(gradient,checkStroke,mask=false){
  if(!exact(gradient,['kind','start','end','colors','alpha','clip',...uvShapeFields,...(mask?['maskSpace','maskWarpIndex']:[])])||
     !['linear','radial'].includes(gradient.kind)||!pair(gradient.start,maskCoordinate)||!pair(gradient.end,maskCoordinate)||
     Math.hypot(gradient.start[0]-gradient.end[0],gradient.start[1]-gradient.end[1])<1/4096||
     !pair(gradient.colors,ink)||!pair(gradient.alpha,unit)||
     mask&&(!gradient.colors.every(color=>/^#([a-f\d]{2})\1\1$/i.test(color))||
       gradient.maskSpace!==undefined&&!validMaskTransform(gradient.maskSpace)))
    throw Error('渐变方向或颜色无效');
  if(gradient.clip!==undefined||uvShapeFields.some(key=>Object.hasOwn(gradient,key)))
    checkStroke({uv:true,rect:gradient.clip,...uvShapePayload(gradient),opacity:1,value:1},true,true);
}
export const imageLayerDefaults={visible:true,locked:false,opacity:1,blend:'normal',maskEnabled:false,maskBase:1};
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
export function imageStrokeToMaterial(s,mask=false){
  if(s.transformUV||s.clearUV)return structuredClone(s);
  const {color,...stroke}=s;return mask?stroke:{...stroke,channels:{color:true,metallic:false,roughness:false},values:{color,metallic:0,roughness:.5}};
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
    // Keep raster content, stroke blocks and effect geometry out of the snapshot check.
    const {strokes,maskStrokes,maskGradient,maskWarpSteps,gradient,warp,styles,shape,adjustment,text,...head}=layer;
    remember(head.asset);remember(head.raster);
    for(const keys of [head.cloneSources,head.selectionSources,head.brushSources]){
      if(Array.isArray(keys))for(const key of keys)remember(key);
    }
    if(text!==undefined)head.text=!!text;
    return head;
  };
  const headers=Object.fromEntries(Object.entries(documents).map(([key,doc])=>{
    if(!record(doc))return [key,doc];
    const {layers,selections,...header}=doc;
    return [key,{...header,layers:Array.isArray(layers)?layers.map(layerHeader):layers}];
  }));
  const bindings=materialLayers(paint).filter(layer=>layer.documentMaps!==undefined)
    .map(({kind,documentMaps})=>({kind,documentMaps}));
  if(Object.keys(headers).length||bindings.length)
    validateDrawingDocuments({documents:headers,assets,bindings});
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
    checkStroke(imageStrokeToMaterial(inkStroke,mask),mask,true);
  }
}

export function validateImageDocuments(paint,{checkStroke,checkedUVTransform,validateText,unpackStrokeBlock,checkPending=true}){
  const documents=paint.imageDocuments??{};
  if(!record(documents)||Object.keys(documents).length>imageDocumentLimit)throw Error('工程最多包含 16 个图像文档');
  embeddedDependencies(documents,Object.values(documents).flatMap(doc=>Array.isArray(doc?.layers)?doc.layers:[]));
  validateDrawingMetadata(paint,documents);
  const strokeLayers=[],geometry=[];
  let stamps=0;
  for(const doc of Object.values(documents)){
    const checkCoverage=key=>cloneAsset(key)&&paint.assets[key]?.width===4096&&paint.assets[key]?.height===4096;
    if(doc.selections!==undefined){
      if(!Array.isArray(doc.selections))throw Error('已保存的选区无效');
      const names=new Set();
      for(const selection of doc.selections){
        if(!exact(selection,['name','rect',...uvShapeFields,'outline'])||!label(selection.name)||names.has(selection.name))
          throw Error('选区名称无效或重复');
        names.add(selection.name);
        checkStroke({uv:true,rect:selection.rect,...uvShapePayload(selection),opacity:1,value:1},true,true);
        if(selection.coverage!==undefined&&!checkCoverage(selection.coverage))throw Error('选区覆盖图不存在');
        if(selection.coverage!==undefined?!validSelectionOutline(selection.outline):selection.outline!==undefined)
          throw Error('已存选区轮廓无效');
      }
    }
    for(const layer of doc.layers){
      const ownsCoverage=value=>value===undefined||layer.selectionSources?.includes(value);
      if(!ownsCoverage(layer.gradient?.coverage)||!ownsCoverage(layer.maskGradient?.coverage))throw Error('渐变选区覆盖图不存在');
      if(layer.kind==='gradient')checkGradient(layer.gradient,checkStroke);
      else if(layer.gradient!==undefined)throw Error('请选择渐变填充层');
      if(layer.edgeDecontaminate!==undefined&&(!['image','pixel','shape'].includes(layer.kind)||
         !exact(layer.edgeDecontaminate,['color','amount'])||!ink(layer.edgeDecontaminate.color)||!unit(layer.edgeDecontaminate.amount)))
        throw Error('边缘去杂色参数无效');
      if(layer.styles!==undefined)checkImageStyles(layer);
      if(layer.blendIf!==undefined){
        if(['group','adjustment'].includes(layer.kind))throw Error('明暗混合需要图像内容图层');
        checkImageBlendIf(layer.blendIf);
      }
      if(layer.kind==='adjustment')checkImageAdjustment(layer.adjustment);
      else if(layer.adjustment!==undefined)throw Error('请选择调整图层');
      if(layer.kind==='shape'?!validImageShape(layer.shape):layer.shape!==undefined)throw Error('图像形状参数无效');
      if(layer.warp!==undefined&&(!['image','shape'].includes(layer.kind)||!validImageWarp(layer.warp)))
        throw Error('变形网格发生折叠或退化');
      if(layer.maskGradient!==undefined)checkGradient(layer.maskGradient,checkStroke,true);
      if(layer.maskWarpSteps!==undefined&&(!Array.isArray(layer.maskWarpSteps)||!layer.maskWarpSteps.every(validMaskWarpStep))||
         !validMaskWarpIndex(layer.maskGradient?.maskWarpIndex,layer))throw Error('蒙版变形参数无效');
      if(layer.text!==undefined&&(layer.kind!=='image'||!validateText?.(layer.text)))throw Error('图像文字参数无效');
      const strokesByTarget=[];
      for(const [field,mask] of [['strokes',false],['maskStrokes',true]]){
        const strokes=layer[field]??[];
        if(!Array.isArray(strokes)||!mask&&layer.kind!=='pixel'&&strokes.length)throw Error('图像笔触无效');
        const items=[];
        for(const stroke of strokes){
          if(isStrokeBlock(stroke)){
            checkStrokeBlock(stroke,{mask});
            if(unpackStrokeBlock)items.push(...unpackStrokeBlock(stroke,{mask}));
          }else{
            items.push(stroke);
            stamps+=stroke?.stamps?.length??1;
          }
        }
        geometry.push([items,mask]);
        strokesByTarget.push(items.map(drawingStrokeHeader));
      }
      const [pixels,masks]=strokesByTarget;
      if(pixels.length||masks.length)strokeLayers.push({pixels,masks,selections:layer.selectionSources??[],
        brushes:layer.brushSources??[],samples:layer.cloneSources??[],warpCount:layer.maskWarpSteps?.length??0});
    }
  }
  if(strokeLayers.length)validateDrawingStrokes({layers:strokeLayers,pending:checkPending?stamps:undefined});
  for(const [strokes,mask] of geometry)for(const stroke of strokes)validateStrokeGeometry(stroke,mask,checkStroke,checkedUVTransform);
}
function imageGroupName(layers){
  const names=new Set(layers.map(layer=>layer.name));
  let name=layerNames.group,count=1;
  while(names.has(name))name=layerNames.group+' '+(++count);
  return name;
}
export function imageCoverageSources(o){
  return [o.coverage,o.stroke?.coverage,o.transform?.coverage,o.patch?.coverage,o.patch?.gradient?.coverage,o.patch?.maskGradient?.coverage]
    .filter(value=>value!==undefined);
}
function retainCoverage(layer,sources){
  if(sources.length)layer.selectionSources=[...new Set([...(layer.selectionSources??[]),...sources])];
}
const strokeCanvas=doc=>({frame:doc.frame,size:[doc.width,doc.height]});

function clipNewPaint(doc,paint){
  if(!paint||paint.clip)return paint;
  const patch=editDrawingStroke({action:'clip',...strokeCanvas(doc),rect:paint.rect});
  return {...paint,...patch};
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
  const geometry=action==='transform'&&record(transform)?{
    rect:transform.rect,pivot:transform.pivot,offset:transform.offset,scale:transform.scale,angle:transform.angle,
    selected:!!(transform.copy||transform.coverage||transform.polygon||transform.regions||transform.feather)
  }:undefined;
  const plan=editDrawingStroke({action,kind:layer.kind,alphaLocked:!!layer.alphaLocked,
    maskLinked:layer.maskLinked!==false&&hasImageLayerMask(layer),maskSpace:layer.maskTransform,transform:geometry});
  (layer.strokes??=[]).push(plan.field==='transformUV'?{[plan.field]:structuredClone(transform)}:
    {[plan.field]:command.rect,...uvShapePayload(command),...(plan.cut?{cut:true}:{})});
  if(plan.maskTransform)layer.maskTransform=plan.maskTransform;
}
export function imageDocumentOperation(paint,o,{requireUnlocked}){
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
    if(!paintChannels.includes(o.channel))throw Error('请选择材质通道');
    let layer=paint.layers.find(l=>l.id===o.materialLayerId);
    if(o.materialLayerId&&!layer)throw Error('材质图层不存在');
    if(!layer){if(!id(o.newLayerId)||paint.layers.some(l=>l.id===o.newLayerId))throw Error('新材质图层编号无效');layer={id:o.newLayerId,kind:'fill',name:doc.name,visible:true,opacity:1,blend:'normal',channels:{color:false,metallic:false,roughness:false},values:{color:'#808080',metallic:0,roughness:.5},x:.5,y:.5,scale:1,rotation:0,mask:null};paint.layers.push(layer);}
    requireUnlocked(paint.layers,layer);if(layer.kind!=='fill')throw Error('请选择填充层');
    layer.documentMaps={...layer.documentMaps,[o.channel]:o.documentId};layer.channels[o.channel]=true;if(layer.maps)delete layer.maps[o.channel];return;
  }
  if(o.action==='addLayer'){
    if(!id(o.layerId)||doc.layers.some(l=>l.id===o.layerId)||typeof o.kind!=='string'||!Object.hasOwn(layerNames,o.kind)||!exact(o.patch??{},layerFields))
      throw Error('图像图层参数无效');
    const {index,parentId:parent,clipped}=planImageLayerInsertion(doc.layers,{...o,index:o.index??doc.layers.length});
    const defaults=['image','shape'].includes(o.kind)?{x:.5,y:.5,scale:1,rotation:0,stretch:[1,1]}:
      o.kind==='adjustment'?{maskEnabled:true}:o.kind==='group'?{blend:imageGroupBlend}:{};
    const name=o.kind==='group'?imageGroupName(doc.layers):layerNames[o.kind];
    const layer={id:o.layerId,kind:o.kind,name,...imageLayerDefaults,...defaults,
      ...(parent?{parentId:parent}:{}),...(clipped?{clipped:true}:{}),...o.patch};
    if(layer.gradient)layer.gradient=clipNewPaint(doc,layer.gradient);
    retainCoverage(layer,imageCoverageSources(o));
    doc.layers.splice(index,0,layer);
    return;
  }
  if(o.action==='groupLayers'){
    if(!id(o.layerId)||doc.layers.some(l=>l.id===o.layerId)||!exact(o.patch??{},['name']))throw Error('新图层组参数无效');
    groupImageLayers(doc,o.layerIds,{id:o.layerId,kind:'group',name:imageGroupName(doc.layers),...imageLayerDefaults,blend:imageGroupBlend,...o.patch});
    return;
  }
  const batchFields=['op','action','documentId','layerIds'];
  if(o.action==='layoutLayers'){
    if(!exact(o,['op','action','documentId','transforms'])||!Array.isArray(o.transforms)||!o.transforms.length||
       o.transforms.length>doc.layers.length)throw Error('请选择要变换的图层');
    const moved=new Set();
    for(const transform of o.transforms){
      if(!exact(transform,['layerIds','pivot','offset','scale','angle'])||
         !pair(transform.pivot,n=>Number.isFinite(n)&&Math.abs(n)<=8)||
         !pair(transform.offset,n=>Number.isFinite(n)&&Math.abs(n)<=8)||
         !Number.isFinite(transform.scale)||transform.scale<.05||transform.scale>8||
         !Number.isFinite(transform.angle)||Math.abs(transform.angle)>360)
        throw Error('图层变换参数无效');
      const {targets,masks}=imageLayoutTargets(doc.layers,transform.layerIds);
      for(const layer of new Set([...targets,...masks])){
        if(moved.has(layer.id))throw Error('同一图层只能变换一次');
        moved.add(layer.id);
      }
      for(const layer of masks)moveLayerMask(layer,transform);
      const positions=mapLayoutLayers(targets.filter(layer=>layer.kind==='image'||layer.kind==='shape'),transform);
      let placed=0;
      for(const layer of targets){
        if(layer.kind==='pixel'){
          (layer.strokes??=[]).push({transformUV:{rect:[0,0,1,1],pivot:transform.pivot,offset:transform.offset,
            scale:[transform.scale,transform.scale],angle:transform.angle,interpolation:'linear'}});
        }else if(layer.kind==='gradient'){
          layer.gradientTransform=transformImageSpace(layer.gradientTransform,transform);
        }else{
          [layer.x,layer.y,layer.scale,layer.rotation]=positions[placed++];
        }
      }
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
    if(!exact(o.patch,layerFields)||Object.hasOwn(o.patch,'clipped'))throw Error('图像图层参数无效');
    if(Object.hasOwn(o.patch,'asset')&&o.patch.asset!==layer.asset){
      delete layer.text;delete layer.textOrigin;
    }
    // An empty mask still exists after it is disabled.
    if(layer.maskEnabled&&o.patch.maskEnabled===false)layer.maskStrokes??=[];
    const previous={...layer};
    Object.assign(layer,o.patch);
    if(o.patch.gradient)layer.gradient=clipNewPaint(doc,o.patch.gradient);
    if(layer.maskGradient===null)delete layer.maskGradient;
    if(layer.warp===null)delete layer.warp;
    if(layer.styles===null)delete layer.styles;
    if(layer.edgeDecontaminate===null)delete layer.edgeDecontaminate;
    if(layer.blendIf===null)delete layer.blendIf;
    retainMaskTransform(layer,previous);
    if(Object.hasOwn(o.patch,'warp')&&(previous.maskGradient||previous.maskStrokes?.length)){
      if(layer.warp!==undefined&&!validImageWarp(layer.warp))throw Error('变形网格发生折叠或退化');
      retainMaskWarp(layer,previous,paint.assets);
    }
    if(o.patch.maskGradient&&record(layer.maskGradient)){
      const gradient={...layer.maskGradient};
      if(layer.maskTransform)gradient.maskSpace??=[...layer.maskTransform];
      if(layer.maskWarpSteps?.length)gradient.maskWarpIndex??=layer.maskWarpSteps.length;
      layer.maskGradient=gradient;
    }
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
