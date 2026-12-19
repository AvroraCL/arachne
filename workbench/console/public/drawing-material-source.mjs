import {documentFrame,editingSide} from './image-document-size.mjs';
import {channelSpecs,paintChannels} from './paint-channels.mjs';

// A mask thumbnail is an explicit target, even when a different row was active.
// For "all channels" prefer color, then another mapped channel, then the mask.
export function drawingCopySource(project,layer,target,channel){
  const key=channel||(target!=='mask'&&paintChannels.find(k=>
    layer.documentMaps?.[k]||layer.maps?.[k]||(k==='color'&&layer.image)))||'color';
  const source=project.drawingSource({layerId:layer.id,target},key);
  return source?.kind==='layer'?null:source;
}

// Stored assets are immutable. Reuse their original pixels and put edits on
// a fresh layer, in one undoable transaction with no material binding.
export function drawingCopyPlan(paint,source){
  const documentId=crypto.randomUUID();
  if(source.kind==='document'){
    const doc=paint.imageDocuments?.[source.id];
    if(!doc)throw Error('关联图像已不存在');
    return {documentId,layerId:doc.layers.at(-1)?.id??null,operations:[
      {op:'image',action:'duplicate',documentId:source.id,newDocumentId:documentId}
    ]};
  }
  const asset=paint.assets?.[source.id];
  if(!asset)throw Error('找不到可复制的原图');
  const {width,height}=asset;
  const mask=source.kind==='mask',spec=channelSpecs[source.channel];
  const colorSpace=mask||spec.type!=='color'?'linear':paint.workingColorSpace||'srgb';
  const name=source.name.slice(0,80)+' '+(mask?'蒙版':spec.name)+' 副本';
  const patch={name,width,height,colorSpace,...(asset.bitDepth===16?{bitDepth:16}:{})};
  const [left,top,w,h]=documentFrame(patch),layerId=crypto.randomUUID();
  return {documentId,layerId,operations:[
    {op:'image',action:'create',documentId,patch},
    {op:'image',action:'addLayer',documentId,layerId:crypto.randomUUID(),kind:'image',
      patch:{name,asset:source.id,x:(left+w/2)/editingSide,y:(top+h/2)/editingSide,scale:Math.max(w,h)/editingSide}},
    {op:'image',action:'addLayer',documentId,layerId,kind:'pixel'}
  ]};
}
