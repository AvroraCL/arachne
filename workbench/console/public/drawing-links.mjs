// Material slots may have identically named layers. Always address a binding by
// slot, layer ID and channel, even when another slot is active in the workbench.
import {embeddedDocumentIndex,imageDocumentLimit,imageDocumentOperation} from './image-documents.mjs';
import {planSmartMaterial} from './uv-selection-geometry.mjs';
import {layerLockOwner} from './paint-layer-tree.mjs';

export function drawingLinks(doc,source){
  const {paint}=doc,documents=paint.imageDocuments??{};
  if(typeof source!=='string'||!Object.hasOwn(documents,source))throw Error('找不到图像文档');
  const bindings=[];
  for(const [slot,stack] of [[doc.source.material,paint],...Object.entries(paint.textureSets??{})]){
    for(const layer of stack.layers)for(const [channel,root] of Object.entries(layer.documentMaps??{})){
      bindings.push({slot,stack,layer,channel,root});
    }
  }
  if(!bindings.length)return [];
  const consumers=planSmartMaterial({operation:'drawingConsumers',source,
    documents:embeddedDocumentIndex(documents),roots:[...new Set(bindings.map(b=>b.root))]});
  const available=imageDocumentLimit-Object.keys(documents).length;
  return bindings.filter(b=>Object.hasOwn(consumers,b.root)).map(({slot,stack,layer,channel,root})=>{
    const branch=consumers[root],blocked=layer.instanceId?'请先解除跨纹理集实例关联':
      layerLockOwner(stack.layers,layer)?'图层或上级组已锁定':'';
    return {slot,layer,channel,root,branch,blocked,
      forkBlock:blocked||(branch.length>available?'文档空间不足，需要 '+branch.length+' 个空位':'')};
  });
}

export function drawingUsage(doc,source){
  const bindings=drawingLinks(doc,source).map(({slot,layer,channel,root,branch,forkBlock})=>({
    slot,layer:layer.id,name:layer.name,channel,via:root===source?undefined:root,
    copies:branch.length,blocked:forkBlock||undefined
  }));
  return {action:'image.users',project:doc.id,revision:doc.revision,document:source,bindings};
}

// The host commits the fork as one revision. Duplicate bottom-up, preserving
// sharing inside the copy while keeping assets and immutable stroke data intact.
export function forkDrawing(doc,{documentId,slot,materialLayerId,channel,newDocumentId},newId){
  const ref=drawingLinks(doc,documentId).find(b=>b.slot===slot&&b.layer.id===materialLayerId&&b.channel===channel);
  if(!ref)throw Error('材质引用已变化，请刷新后重试');
  if(ref.forkBlock)throw Error(ref.forkBlock);
  const paint={imageDocuments:doc.paint.imageDocuments},copies=new Map();
  for(const id of ref.branch){
    const key=id===documentId?newDocumentId:newId();
    imageDocumentOperation(paint,{op:'image',action:'duplicate',documentId:id,newDocumentId:key});
    for(const layer of paint.imageDocuments[key].layers)if(layer.embedded){
      layer.embedded.documentId=copies.get(layer.embedded.documentId);
    }
    copies.set(id,key);
  }
  doc.paint.imageDocuments=paint.imageDocuments;
  const duplicate=copies.get(ref.root);
  ref.layer.documentMaps={...ref.layer.documentMaps,[channel]:duplicate};
  // An independent copy starts with exactly the same artwork and UV space.
  // Update only this binding and only its current continuous run.
  const history=doc.paint.uvTransfers??[];
  for(let i=history.length-1;i>=0;i--){
    if(history[i].material!==slot)continue;
    const record=history[i].layers.find(l=>l.id===materialLayerId&&!l.mask_only);
    if(!record?.map_sources)continue;
    if(record.map_sources[channel]!=='@'+ref.root)break;
    record.map_sources={...record.map_sources,[channel]:'@'+duplicate};
  }
}
