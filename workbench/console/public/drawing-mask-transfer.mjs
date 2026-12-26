import {hasImageLayerMask} from './image-documents.mjs';

// Private to the open project. The Rust transfer command needs the original
// layer, so refuse a changed source rather than silently pasting newer edits.
// Only serialize mask commands on explicit copy/paste, never on dragover.
const copies=new WeakMap();
function maskSnapshot(layer){
  return JSON.stringify(Object.keys(layer).filter(key=>key.startsWith('mask')).sort().map(key=>[key,layer[key]]));
}
export function copyDrawingMask(project,origin,source){
  if(!hasImageLayerMask(source))throw Error('请先选择已有蒙版的图层');
  copies.set(project,{id:origin.id,documentId:origin.documentId,sourceId:source.id,snapshot:maskSnapshot(source)});
}
export function copiedDrawingMask(project,origin){
  const entry=copies.get(project);
  return entry?.id===origin.id&&entry.documentId===origin.documentId?entry.sourceId:null;
}
export function pastedDrawingMask(project,origin,layers){
  const id=copiedDrawingMask(project,origin);
  const source=id&&layers.find(layer=>layer.id===id);
  if(!hasImageLayerMask(source)||maskSnapshot(source)!==copies.get(project).snapshot)
    throw Error('源蒙版已修改或删除，请重新复制');
  return source.id;
}
export function maskDropTarget(source,target,sourceLock,targetLock,altKey){
  if(!hasImageLayerMask(source)||source.id===target.id)return null;
  if(targetLock)return {blocked:true,note:'「'+targetLock.name+'」已锁定'};
  const copy=!!(altKey||sourceLock);
  const note=(copy?'复制':'移动')+'蒙版到「'+target.name+'」'+(hasImageLayerMask(target)?'，需确认替换':'');
  return {edge:'mask',copy,note};
}
