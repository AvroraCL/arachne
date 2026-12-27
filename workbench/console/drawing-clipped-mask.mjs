// Selection-time placement is immutable. When part of the original image
// falls outside the artboard the regular mask reference would reveal it on
// the next move. Capture only that case, using the ordinary 16-bit grayscale
// export in one transaction. No extra asset is made by just selecting.
import {documentClip} from './public/image-document-size.mjs';
import {hasImageLayerMask} from './public/image-documents.mjs';

// Preserve the existing editing-grid coverage for older readers. The outline
// additionally points at a self-contained 16-bit snapshot in the asset store.
// Only a named save materializes it. No new file is created on selection.
export function saveNativeSelection(doc,operation,signal,
  {fields,applyImageDrafts,withBakedImageAsset,writePaintAsset,applyOperations,selectionStackInput}){
  const {documentId,patch,nativeStack}=fields(operation,['op','action','documentId','patch','nativeStack']);
  const edit={op:'image',action:'saveSelection',documentId,patch};
  if(!patch?.coverage||!patch.outline||patch.outline.nativeMask!==undefined)throw Error('高精度选区快照无效');
  const draft=applyImageDrafts(doc,documentId,[edit]);
  const board=draft.paint.imageDocuments[documentId];
  const combined=selectionStackInput(doc,documentId,nativeStack,{snapshot:true});
  const input={...combined.input,nativeMaskStack:combined.stack,maskLayerId:combined.stack?'combinedSelection':'source0',pngDepth:16};
  input.paint.imageDocuments[documentId].bitDepth=16;
  return withBakedImageAsset(doc,input,'已存选区',signal,png=>{
    if(png.entry.width!==board.width||png.entry.height!==board.height)throw Error('选区快照尺寸无效');
    if(!png.existing)png.entry.purpose='selection';
    const nativeMask={asset:png.entry.id,frame:documentClip(board),coverage:patch.coverage};
    edit.patch={...patch,outline:{...patch.outline,nativeMask}};
    return writePaintAsset(doc,doc.revision,png,'保存选区',next=>applyOperations(next,[edit])).document;
  });
}

export async function captureClippedMask(doc,body,operation,signal,
  {fields,applyImageDrafts,imageExportInput,withBakedImageAsset,writePaintAsset,applyOperations,selectionStackInput}){
  const {documentId,layerId,patch,nativeStack}=fields(operation,['op','action','documentId','layerId','patch','nativeStack']);
  fields(patch,['maskEnabled','maskBase','maskRaster','maskTransform','maskFeather']);
  const {maskFeather,...rawMask}=patch;
  if(maskFeather!==undefined&&(!Number.isFinite(maskFeather)||maskFeather<0||maskFeather>256))
    throw Error('蒙版羽化无效');
  const {operations,revision}=body;
  // The UI may first remove the old mask or add an adjustment or fill, and may
  // restore an unlinked mask after the change. Never run unrelated edits.
  const at=operations.indexOf(operation),after=operations[at+1];
  if(body.strokeRequestId!==undefined||at>1||operations.length>at+2||
    operations.some(o=>o?.op!=='image'||o.documentId!==documentId||o.layerId!==layerId)||
    at===1&&operations[0].action!=='removeMask'&&
      !(operations[0].action==='addLayer'&&['adjustment','shape'].includes(operations[0].kind)&&!hasImageLayerMask(operations[0].patch))||
    after&&(after.action!=='updateLayer'||fields(after.patch,['maskLinked']).maskLinked!==false)||
    !patch.maskRaster||patch.maskEnabled!==true)throw Error('请单独从选区创建蒙版');
  const original=doc.paint.imageDocuments?.[documentId]?.layers?.find(layer=>layer.id===layerId);
  if(at===0&&hasImageLayerMask(original))
    throw Error('请先移除已有蒙版');
  const replace=patch=>operations.map(o=>o===operation?{op:'image',documentId,layerId,action:'updateLayer',patch}:o);
  // Reuse the normal draft and mask validators, locks, asset lookup and
  // render path. No incoming filename or arbitrary export options are used.
  // Capture the original hard edge, not an already blurred bitmap.
  const draft=applyImageDrafts(doc,documentId,replace(rawMask));
  const combined=nativeStack!==undefined&&selectionStackInput(doc,documentId,nativeStack);
  // An older native binary must fail with “missing mask” rather than
  // silently saving only the first source of a multi-layer selection.
  const input=combined?{...combined.input,nativeMaskStack:combined.stack,maskLayerId:'combinedSelection'}:
    await imageExportInput(draft,{revision,documentId,maskLayerId:layerId});
  delete input.exportDocument;
  input.pngDepth=16;
  input.paint.imageDocuments[documentId].bitDepth=16;
  const board=draft.paint.imageDocuments[documentId];
  return withBakedImageAsset(doc,input,'选区蒙版',signal,png=>{
    if(png.entry.width!==board.width||png.entry.height!==board.height)throw Error('蒙版快照尺寸无效');
    const maskRaster={asset:png.entry.id,channel:'gray',rect:documentClip(board)};
    const edits=replace({maskEnabled:true,maskBase:combined?0:patch.maskBase,maskRaster,...(maskFeather&&{maskFeather})});
    return writePaintAsset(doc,revision,png,'从选区创建蒙版',next=>applyOperations(next,edits)).document;
  });
}
