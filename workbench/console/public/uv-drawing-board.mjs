import {imageDocumentLimit} from './image-documents.mjs';
import {validDimensions} from './image-document-size.mjs';

export function uvDrawingName(slot,set,page,used){
  const suffix=' UV '+(set+1)+'  '+page;
  const label=(n='')=>slot.slice(0,100-suffix.length-n.length).replace(/[\uD800-\uDBFF]$/,'')+suffix+n;
  let name=label();
  for(let i=2;used.has(name);i++)name=label(' ('+i+')');
  return name;
}

// The board and initial layer are normal document commands in one undo step.
// The guide, like pins, is a local view. Project files contain no new fields.
export function drawingBoardPlan(doc,{slot,set,page,size:[width,height]},id=()=>crypto.randomUUID()){
  const documents=doc.paint.imageDocuments??{};
  if(Object.keys(documents).length>=imageDocumentLimit)throw Error('工程最多包含 '+imageDocumentLimit+' 个图像文档');
  if(!validDimensions(width,height))throw Error('画板宽高须为 1 至 8192 的整数像素');
  const documentId=id(),layerId=id(),used=new Set(Object.values(documents).map(d=>d.name));
  const name=uvDrawingName(slot,set,page,used);
  return {documentId,layerId,operations:[
    {op:'image',action:'create',documentId,patch:{name,width,height}},
    {op:'image',action:'addLayer',documentId,layerId,kind:'pixel'}
  ]};
}

const memory=new Map();
const key=scope=>'arachne-uv-board-v1:'+scope;
export function rememberBoardGuide(scope,prefs){
  const entry={...prefs,scope};
  try{
    localStorage.setItem(key(scope),JSON.stringify(entry));
    memory.delete(scope);
    return true;
  }catch{
    // Keep the current window usable with private browsing / a full quota.
    if(memory.size>=imageDocumentLimit)memory.delete(memory.keys().next().value);
    memory.set(scope,entry);
    return false;
  }
}
export function boardGuide(scope){
  if(memory.has(scope))return memory.get(scope);
  try{
    const prefs=JSON.parse(localStorage.getItem(key(scope)));
    if(prefs?.scope===scope&&typeof prefs.material==='string'&&prefs.material)return prefs;
  }catch{}
  return null;
}

// Share the UV editor's exact wire only while it synchronously opens this
// new board. Never leave a second mesh in the workspace or saved preferences.
const opening=new WeakMap();
export function openWithWire(board,wire,open){
  if(!board||!wire.lines?.length)return open();
  opening.set(board,wire);
  try{return open();}
  finally{opening.delete(board);}
}
export function openingWire(source){
  const board=source.doc.paint.imageDocuments?.[source.documentId];
  const wire=opening.get(board);
  if(!wire||!source.current||source.id!==wire.id||source.revision!==wire.revision||
      source.documentId!==wire.documentId||source.name!==wire.slot||source.page!==wire.page||
      source.set!==wire.set||source.size[0]!==wire.size[0]||source.size[1]!==wire.size[1])return;
  return wire;
}
