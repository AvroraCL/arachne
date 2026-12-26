// Keep the CLI on the same planners as the editor. The service only accepts
// IDs and editing intent. No project paths, scripts or arbitrary layer data.
import {randomUUID} from 'node:crypto';
import {anchorPlan,booleanActions,booleanPlan,vectorPaths} from './public/drawing-vector.mjs';
import {imageBatchSelection} from './public/image-layer-batch.mjs';
import {drawingCompStatus} from './public/image-documents.mjs';
import {boardExportPlan} from './public/drawing-board-export.mjs';

function checkRevision(doc,revision){
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
}
export function drawingIndex(doc,{boards,comps=false,revision}){
  const documents=doc.paint.imageDocuments??{},project=doc.id;
  if(revision!==undefined)checkRevision(doc,revision);
  if(boards!==undefined){
    if(!Array.isArray(boards)||boards.some(id=>typeof id!=='string'||!Object.hasOwn(documents,id)))
      throw Error('请选择有效画板');
    const items=[];
    for(const documentId of boards.length?new Set(boards):Object.keys(documents)){
      const {name,layerComps}=documents[documentId];
      items.push({name,documentId});
      if(comps)for(const {name:comp} of layerComps??[])items.push({name,documentId,comp});
    }
    if(!items.length)throw Error('没有可导出的画板');
    return {project,revision:doc.revision,files:boardExportPlan(items)};
  }
  return {action:'image.layers',project,revision:doc.revision,documents:Object.entries(documents).map(([id,image])=>({
    id,name:image.name,width:image.width,height:image.height,bitDepth:image.bitDepth??8,
    layers:image.layers.map(({id,name,kind,visible,parentId,renderLink,locked})=>({
      id,name,kind,visible,parentId,renderLink,locked:locked||undefined})),
    comps:image.layerComps?.map(({name})=>({name,status:drawingCompStatus(image,name)||'一致'}))
  }))};
}

let importing=false;
async function importSVG(origin,signal,doc,{svg,name,documentId}){
  if(typeof svg!=='string'||!svg.trim()||Buffer.byteLength(svg)>24*1024*1024||typeof name!=='string')
    throw Error('请提供不超过 24 MiB 的 SVG');
  const image=documentId===undefined?null:doc.paint.imageDocuments?.[documentId];
  if(documentId!==undefined&&!Object.hasOwn(doc.paint.imageDocuments??{},documentId))throw Error('图像文档不存在');
  // Use the editor’s inert SVG parser. Never navigate to an SVG or execute
  // anything in it. Only send canvas geometry, not project content.
  const options=image?{documentId,image:{width:image.width,height:image.height,frame:image.frame,
    colorSpace:image.colorSpace,compositionColorSpace:image.compositionColorSpace,
    layers:image.layers.map(({id})=>({id}))}}:{workingSpace:doc.paint.workingColorSpace};
  if(doc.paint.textFonts)options.fonts=Object.fromEntries(Object.entries(doc.paint.textFonts)
    .map(([id,{family,weights,italic}])=>[id,{family,weights,italic}]));
  if(importing)throw Error('正在导入其他 SVG，请稍后重试');
  importing=true;
  try{
    const {withWorkbenchPage}=await import('./extension-textures.mjs');
    return await withWorkbenchPage(origin,signal,page=>page.evaluate(async({svg,name,options})=>{
      const {svgPlan}=await import('/drawing-svg.mjs');
      return svgPlan(svg,name,options);
    },{svg,name,options}),{staticOnly:true});
  }finally{importing=false;}
}

export async function drawingPlan(doc,b,origin,signal){
  const {action,documentId,layerId,layerIds,revision}=b;
  if(revision!==undefined||!['path','svg'].includes(action))checkRevision(doc,revision);
  if(action==='import')return importSVG(origin,signal,doc,b);
  if(!Object.hasOwn(doc.paint.imageDocuments??{},documentId))throw Error('图像文档不存在');
  const image=doc.paint.imageDocuments[documentId],{layers}=image;
  if(layerIds!==undefined&&(!Array.isArray(layerIds)||!layerIds.length||
     layerIds.some(id=>typeof id!=='string')||new Set(layerIds).size!==layerIds.length))
    throw Error('请指定不重复的图层 ID');
  switch(action){
    case 'path': {
      const layer=layers.find(item=>item.id===layerId);
      if(!layer?.shape)throw Error('请选择形状图层');
      return {contours:vectorPaths(layer,{outside:true})};
    }
    case 'svg': {
      const {exportDrawingSVG}=await import('./public/drawing-svg-export.mjs');
      if(layerIds?.some(id=>!layers.some(l=>l.id===id)))throw Error('找不到指定的矢量图层');
      return {svg:exportDrawingSVG(image,layerIds,doc.paint)};
    }
    case 'anchor':
      return anchorPlan(documentId,layers,layerId,{index:b.index,action:b.edit,contour:b.contour,point:b.point});
    case 'boolean':
      if(layerIds?.length!==2||!booleanActions.some(([rule])=>rule===b.rule))throw Error('请指定两个形状和有效布尔运算');
      return booleanPlan(documentId,layers,layerIds,b.rule);
    case 'copy': {
      if(!layerIds)throw Error('请选择图层或组');
      const ids=imageBatchSelection(layers,layerIds).roots.map(()=>randomUUID());
      return {ids,operations:[{op:'image',action:'copyToDocument',documentId,target:b.target,layerIds,copyIds:ids}]};
    }
    default:throw Error('图像编辑操作无效');
  }
}
