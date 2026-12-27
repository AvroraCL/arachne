// Dense UV selections exceed the limits of a single vector selection. Feed
// temporary mask strokes to the regular Rust mask renderer in one transaction.
// Only the named selection is saved. The transient layer never enters history.
import {documentClip} from './public/image-document-size.mjs';
import {imageDocumentOperation} from './public/image-documents.mjs';
import {validSelectionGeometry} from './public/uv-selection-geometry.mjs';

const layerId='uvSelectionMask';
export function uvSelectionDraft(doc,body,fields){
  const {operations}=body,raw=operations.at(-1);
  const {documentId,patch,parts}=fields(raw,['op','action','documentId','patch','parts']);
  const create=operations.length===3;
  if(body.strokeRequestId!==undefined||!create&&operations.length!==1||
    raw.action!=='saveUVSelection'||operations.some(op=>op?.op!=='image'||op.documentId!==documentId)||
    typeof documentId!=='string'||!Array.isArray(parts)||!parts.length||parts.length>128)
    throw Error('请单独保存 UV 选区');
  fields(patch,['name']);
  const prefix=operations.slice(0,-1);
  const paint={...doc.paint,imageDocuments:{...doc.paint.imageDocuments}};
  if(create){
    const [first,second]=prefix;
    fields(first,['op','action','documentId','patch']);
    fields(first.patch,['name','width','height']);
    fields(second,['op','action','documentId','layerId','kind']);
    if(first.action!=='create'||second.action!=='addLayer'||second.kind!=='pixel')
      throw Error('UV 新画板只允许添加空白像素层');
    for(const op of prefix)imageDocumentOperation(paint,op);
  }
  if(!Object.hasOwn(paint.imageDocuments,documentId))throw Error('目标画板不存在');
  const board=paint.imageDocuments[documentId];
  const probe={...board,selections:[...(board.selections??[])]};
  paint.imageDocuments[documentId]=probe;
  const edit={op:'image',documentId,action:'saveSelection',patch};
  imageDocumentOperation(paint,edit);
  const frame=documentClip(board);
  const maskStrokes=parts.map(part=>{
    const {rect,regions}=fields(part,['rect','regions']);
    if(!Array.isArray(regions)||!validSelectionGeometry({regions},rect)||
      rect.some((n,i)=>i<2?n<frame[i]-1e-8:n>frame[i]+1e-8))throw Error('UV 选区轮廓无效');
    return {uv:true,rect,regions,value:1,opacity:1};
  });
  const mask={id:layerId,kind:'pixel',name:'UV',visible:true,locked:false,opacity:1,
    blend:'normal',maskEnabled:true,maskBase:0,maskStrokes};
  paint.imageDocuments[documentId]={...board,layers:[mask]};
  return {prefix,edit,board,frame,draft:{...doc,paint}};
}

export async function saveUVSelection(doc,body,signal,
  {fields,sampleImageSelection,editPaint,imageExportInput,withBakedImageAsset,writePaintAsset,applyOperations}){
  const {prefix,edit,board,frame,draft}=uvSelectionDraft(doc,body,fields);
  const {documentId}=edit,{revision}=doc;
  const result=await sampleImageSelection(draft,{revision,documentId,source:'mask',layerId,operation:'replace'},{signal});
  if(!result)throw Error('所选 UV 中没有可绘制像素');
  const {rect,coverage,outline}=result;
  edit.patch={...edit.patch,rect,coverage,outline};
  const operations=[...prefix,edit];
  signal?.throwIfAborted();
  if(Math.max(board.width,board.height)<=4096&&board.bitDepth!==16)
    return editPaint(doc,{revision,operations});
  // Keep output-grid precision for later masking on 8K or 16-bit boards.
  // The 4096 brush proxy remains available to older workbenches.
  const input=await imageExportInput(draft,{revision,documentId,maskLayerId:layerId});
  delete input.exportDocument;
  input.pngDepth=16;
  input.paint.imageDocuments[documentId].bitDepth=16;
  return withBakedImageAsset(doc,input,'UV 选区',signal,png=>{
    if(png.entry.width!==board.width||png.entry.height!==board.height)throw Error('UV 选区快照尺寸无效');
    if(!png.existing)png.entry.purpose='selection';
    outline.nativeMask={asset:png.entry.id,frame,coverage};
    return writePaintAsset(doc,revision,png,'保存 UV 选区',next=>applyOperations(next,operations)).document;
  });
}
