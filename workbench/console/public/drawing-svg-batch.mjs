// Add-only SVG import. Never recurse into the general command interpreter.
// Stage an isolated layer array so even a late mask failure leaves the original intact.
import {checkSvgPngs} from './drawing-svg-bitmap.mjs';
import {checkedText} from './image-text-style.mjs';
import {drawingLayerLimit,editDrawingLayer,imagePlacementGeometry,planDrawingVector} from './uv-selection-geometry.mjs';
import {imageDocumentOperation} from './image-documents.mjs';
import {planImageLayerInsertion} from './image-layer-tree.mjs';

const exact=(item,keys)=>item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(k=>keys.includes(k));
const header=['op','action','documentId'];
const point=v=>Array.isArray(v)&&v.length===2&&v.every(Number.isFinite);
const attributes=['name','opacity','blendSpace'];
function checkStep(step,documentId){
  if(step?.op!=='image'||step.documentId!==documentId)return false;
  const {action,patch,kind}=step;
  if(action==='create')return exact(step,[...header,'patch'])&&exact(patch,['name','width','height']);
  if(action==='addLayer')return exact(step,[...header,'layerId','parentId','index','kind','patch'])&&
    typeof patch?.name==='string'&&(kind==='group'?exact(patch,[...attributes,'blend'])&&patch.blend==='normal':
      kind==='image'?exact(patch,[...attributes,'png','x','y','scale','stretch','rotation'])&&
        Number.isInteger(patch.png)&&patch.png>=0&&point(patch.stretch)&&
        [patch.x,patch.y,patch.scale,patch.rotation].every(Number.isFinite):
      kind==='text'?exact(patch,[...attributes,'text','anchor','units','rotation'])&&
        point(patch.anchor)&&point(patch.units)&&patch.units.every(n=>n>0)&&Number.isFinite(patch.rotation)&&
        exact(patch.text,['content','font','fontSize','align','weight','color','tracking','leading'])&&
        typeof patch.text?.content==='string'&&!/[\r\n]/.test(patch.text.content)&&patch.text.tracking===0&&patch.text.leading===0:
      kind==='shape'&&exact(patch,[...attributes,'x','y','scale','stretch','rotation','shape'])&&patch.shape?.kind==='path');
  if(action==='createMask')return exact(step,[...header,'layerId','reveal','rect','regions'])&&
    (step.reveal===false?!Object.hasOwn(step,'rect')&&!Object.hasOwn(step,'regions'):
      step.reveal===true&&Array.isArray(step.regions)&&step.regions.length&&Array.isArray(step.rect)&&
        step.rect.length===4&&step.rect.every((n,i)=>n===(i<2?0:1)));
  return false;
}

// Coordinates refer to the alphabetic baseline, not to the opaque pixels.
// Ask the same placement kernel used during editing for the actual offset.
function placedType(step,{entry,origin,baseline,style}){
  if(!point(origin)||!point(baseline))throw Error('请更新原生文字工具后重新导入 SVG');
  const {name,opacity,blendSpace,rotation,anchor:[x,y],units}=step.patch;
  const extent=Math.max(entry.width,entry.height);
  const scale=Math.max(1/4096,Math.min(4,extent*Math.max(...units),extent*Math.min(...units)/.05));
  const stretch=units.map(n=>n*extent/scale);
  if(stretch.some(n=>n<.05||n>8))throw Error('SVG 文字超出变换范围，请先转为路径');
  const shift=imagePlacementGeometry(entry,{x:0,y:0,scale,stretch,rotation})
    .toCanvas([baseline[0]/entry.width,baseline[1]/entry.height]);
  return {patch:{asset:entry.id,name,opacity,blendSpace,rotation,scale,stretch,x:x-shift[0],y:y-shift[1]},
    meta:{text:style,textOrigin:origin,textBaseline:baseline}};
}

function placedBitmap(step,{entry}){
  const {png,...patch}=step.patch;
  return {patch:{...patch,asset:entry.id}};
}

export function prepareSvgImport(paint,{documentId,steps,images=[]}){
  if(typeof documentId!=='string'||!/^[\w-]{1,100}$/.test(documentId)||!Array.isArray(steps)||
      !steps.length||steps.length>2*drawingLayerLimit()+1||!steps.every(s=>checkStep(s,documentId))||
      (steps.length<=128&&!steps.some(s=>s.kind==='text'||s.kind==='image')))
    throw Error('SVG 批量导入仅支持新增路径、文字、内嵌 PNG、图层组及裁剪蒙版，请检查图层数量和参数');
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
  const styles=new Map(),keys=new Map(),sizes=checkSvgPngs(images);
  const bitmaps=new Map();
  for(const {kind,patch,layerId} of add){
    if(kind==='image'){
      const i=patch.png;
      if(i>=images.length)throw Error('SVG 图片引用无效');
      bitmaps.set(i,{data:images[i],size:sizes[i],name:patch.name});
      keys.set(layerId,i);
      continue;
    }
    if(kind!=='text')continue;
    const style=checkedText(patch.text,paint.textFonts??{}),key=JSON.stringify(style);
    styles.set(key,style);keys.set(layerId,key);
  }
  if(bitmaps.size!==images.length)throw Error('SVG 含未使用的图片数据');
  function insert(target,rendered){
    const layers=add.map(step=>{
      const {action,layerId,kind,parentId}=step;
      const key=keys.get(layerId);
      if(key!==undefined&&!rendered?.has(key))throw Error('请在完整工作台中导入 SVG 图片和文字');
      const {patch,meta}=kind==='image'?placedBitmap(step,rendered.get(key)):
        kind==='text'?placedType(step,rendered.get(key)):{patch:step.patch};
      const draft=editDrawingLayer({action,patch,layerId,kind:kind==='text'?'image':kind,size:[doc.width,doc.height],frame:doc.frame});
      return {...draft.layer,...(parentId&&{parentId}),...draft.patch,...meta};
    });
    doc.layers.splice(index,0,...layers);
    for(const mask of masks)imageDocumentOperation(staged,mask);
    target.imageDocuments={...target.imageDocuments,[documentId]:doc};
  }
  return {styles:[...styles],bitmaps:[...bitmaps],insert};
}

export function applySvgImport(paint,batch){
  prepareSvgImport(paint,batch).insert(paint);
}
