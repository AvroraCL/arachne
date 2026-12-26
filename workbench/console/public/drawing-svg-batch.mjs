// Add-only SVG import. Never recurse into the general command interpreter.
// Stage an isolated layer array so even a late mask failure leaves the original intact.
import {drawingLayerLimit,editDrawingLayer,planDrawingVector} from './uv-selection-geometry.mjs';
import {imageDocumentOperation} from './image-documents.mjs';
import {planImageLayerInsertion} from './image-layer-tree.mjs';

const exact=(item,keys)=>item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(k=>keys.includes(k));
const header=['op','action','documentId'];
const attributes=['name','opacity','blendSpace'];
function checkStep(step,documentId){
  if(step?.op!=='image'||step.documentId!==documentId)return false;
  const {action,patch,kind}=step;
  if(action==='create')return exact(step,[...header,'patch'])&&exact(patch,['name','width','height']);
  if(action==='addLayer')return exact(step,[...header,'layerId','parentId','index','kind','patch'])&&
    typeof patch?.name==='string'&&(kind==='group'?exact(patch,[...attributes,'blend'])&&patch.blend==='normal':
      kind==='shape'&&exact(patch,[...attributes,'x','y','scale','stretch','rotation','shape'])&&patch.shape?.kind==='path');
  if(action==='createMask')return exact(step,[...header,'layerId','reveal','rect','regions'])&&
    (step.reveal===false?!Object.hasOwn(step,'rect')&&!Object.hasOwn(step,'regions'):
      step.reveal===true&&Array.isArray(step.regions)&&step.regions.length&&Array.isArray(step.rect)&&
        step.rect.length===4&&step.rect.every((n,i)=>n===(i<2?0:1)));
  return false;
}

export function applySvgImport(paint,{documentId,steps}){
  if(typeof documentId!=='string'||!/^[\w-]{1,100}$/.test(documentId)||!Array.isArray(steps)||
      steps.length<=128||steps.length>2*drawingLayerLimit()+1||!steps.every(s=>checkStep(s,documentId)))
    throw Error('SVG 批量导入仅支持新增路径、图层组及裁剪蒙版，请检查图层数量和参数');
  const staged={workingColorSpace:paint.workingColorSpace,imageDocuments:{...paint.imageDocuments}};
  const create=steps[0].action==='create';
  const exists=Object.hasOwn(staged.imageDocuments,documentId);
  if(create===exists)throw Error(create?'SVG 目标画板已存在':'SVG 目标画板不存在');
  if(create)imageDocumentOperation(staged,steps[0]);
  const original=staged.imageDocuments[documentId];
  const doc=staged.imageDocuments[documentId]={...original,layers:[...original.layers]};
  let end=Number(create);
  while(steps[end]?.action==='addLayer')end++;
  const add=steps.slice(Number(create),end),masks=steps.slice(end);
  if(masks.some(s=>s.action!=='createMask'))throw Error('SVG 裁剪必须位于新增图层之后');
  const target=planDrawingVector({action:'import',existing:doc.layers.map(l=>l.id),
    layers:add.map(({layerId:id,parentId,index,kind})=>({id,parentId,index,kind})),masks:masks.map(s=>s.layerId)});
  // Treat the entire insert as one subtree. Never split an existing clipping chain.
  const {index}=planImageLayerInsertion(doc.layers,{...target,kind:'group'});
  const layers=add.map(({action,patch,layerId,kind,parentId})=>{
    const draft=editDrawingLayer({action,patch,layerId,kind,size:[doc.width,doc.height],frame:doc.frame});
    return {...draft.layer,...(parentId&&{parentId}),...draft.patch};
  });
  doc.layers.splice(index,0,...layers);
  for(const mask of masks)imageDocumentOperation(staged,mask);
  paint.imageDocuments=staged.imageDocuments;
}
