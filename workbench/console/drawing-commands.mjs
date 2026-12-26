// Keep the CLI on the same planners as the editor. The service only accepts
// IDs and editing intent. No project paths, scripts or arbitrary layer data.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {projectDir} from './store.mjs';
import {checkSvgPngs,svgBytes} from './public/drawing-svg-bitmap.mjs';
import {createHash,randomUUID} from 'node:crypto';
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
  // Use the editor’s inert parser with only geometry and available font names.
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

async function writeSVG(doc,image,ids,signal){
  const {exportDrawingSVG}=await import('./public/drawing-svg-export.mjs');
  // NUL never occurs in legal XML and is stripped from all authored strings.
  // Count the exact encoded output before allocating the final SVG.
  const slots=[];
  const template=exportDrawingSVG(image,ids,doc.paint,entry=>{slots.push(entry);return '\0';});
  if(!slots.length)return template;
  const over='内嵌图片后 SVG 将超过 24 MiB，请缩小图片或分组导出';
  const invalid='SVG 图片必须是工程内完整且未更改的 PNG';
  let remaining=svgBytes-Buffer.byteLength(template)+slots.length;
  const images=new Map();
  for(const {id,file} of slots){
    signal?.throwIfAborted();
    if(!/^[a-f0-9]{64}$/.test(id)||file!=='paint-'+id+'.png')throw Error(invalid);
    if(!images.has(id)){
      const handle=await open(path.join(projectDir(doc.id),'assets',file),constants.O_RDONLY|constants.O_NOFOLLOW);
      try{
        const stat=await handle.stat();
        if(!stat.isFile()||!stat.size)throw Error(invalid);
        if(4*Math.ceil(stat.size/3)>remaining)throw Error(over);
        const bytes=await handle.readFile({signal});
        if(bytes.length!==stat.size||createHash('sha256').update(bytes).digest('hex')!==id)throw Error(invalid);
        images.set(id,bytes.toString('base64'));
      }finally{await handle.close();}
    }
    if((remaining-=images.get(id).length)<0)throw Error(over);
  }
  checkSvgPngs([...images.values()]);
  let index=0;
  return template.replaceAll('\0',()=>images.get(slots[index++].id));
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
      if(layerIds?.some(id=>!layers.some(l=>l.id===id)))throw Error('找不到指定的矢量图层');
      return {svg:await writeSVG(doc,image,layerIds,signal)};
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
