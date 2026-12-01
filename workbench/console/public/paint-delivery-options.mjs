import {renderOptionsCatalog} from './cycles-limits.mjs';
import {processRenderOptions} from './uv-selection-geometry.mjs';

const delivery=request=>processRenderOptions({operation:'delivery',request,catalog:renderOptionsCatalog});
export const {sizes:deliverySizes,quality:deliveryQuality,bookmarkLimit:renderBookmarkLimit}=delivery({action:'catalog'});

// JSON normally omits undefined fields and turns non-finite numbers into null.
// Preserve explicit clears and keep invalid patch values distinct from null.
function wireFields(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return value??null;
  return Object.fromEntries(Object.entries(value).map(([key,entry])=>{
    if(entry===undefined)return [key,key==='lightPaths'?null:key==='renderPasses'?[]:{}];
    return [key,typeof entry==='number'&&!Number.isFinite(entry)?{}:entry];
  }));
}

export const normalizeDeliveryOptions=raw=>delivery({action:'normalize',raw:raw??null});
export const deliveryEditorValues=raw=>delivery({action:'editor',raw:raw??null});
export const updateDeliveryOptions=(raw,patch)=>delivery({action:'update',raw:raw??null,patch:wireFields(patch)});
export const captureDeliverySettings=(raw,camera,savedCamera)=>
  delivery({action:'capture',raw:raw??null,camera:camera||null,savedCamera:savedCamera||null});
export const captureRenderPreset=raw=>delivery({action:'capturePreset',raw:raw??null});
export const checkRenderPreset=raw=>delivery({action:'checkPreset',raw:wireFields(raw)});
export const renderPresetPreferences=(raw,device='auto')=>delivery({action:'loadPreset',raw:wireFields(raw),device});

export function createRenderPreferences(initial){
  let local=normalizeDeliveryOptions(initial);
  const drafts=new Map();
  function read(doc){
    const preset=doc?.paint.renderPreset;
    if(!preset)return local;
    const draft=drafts.get(doc.id);
    const base=JSON.stringify(preset);
    if(draft?.base===base)return {...draft.options,device:local.device};
    if(draft)drafts.delete(doc.id);
    return renderPresetPreferences(preset,local.device??'auto');
  }
  return {
    read,local:()=>local,
    setLocal(value){local=normalizeDeliveryOptions(value);},
    set(doc,value){
      const options=normalizeDeliveryOptions(value),preset=doc?.paint.renderPreset;
      if(!preset){local=options;return;}
      drafts.set(doc.id,{base:JSON.stringify(preset),options});
      local=normalizeDeliveryOptions({...local,device:options.device});
    },
    reset(doc){if(doc)drafts.delete(doc.id);}
  };
}

const bookmarks=request=>processRenderOptions({operation:'bookmarks',request});
function encodeBookmark(entry){
  if(!entry||typeof entry!=='object'||Array.isArray(entry)||!Object.hasOwn(entry,'name'))return entry;
  const {name}=entry;
  return {...entry,name:typeof name==='string'?Array.from({length:name.length},(_,i)=>name.charCodeAt(i)):null};
}
const encodeBookmarks=entries=>Array.isArray(entries)?entries.map(encodeBookmark):entries;
const decodeBookmarks=entries=>entries?.map(entry=>({...entry,name:String.fromCharCode(...entry.name)}));
export const checkedRenderCamera=value=>bookmarks({action:'camera',value});
export const checkedRenderBookmarks=entries=>decodeBookmarks(bookmarks({action:'check',entries:encodeBookmarks(entries)}));
export const editRenderBookmarks=(entries,command)=>decodeBookmarks(bookmarks({action:'edit',
  entries:encodeBookmarks(entries),command:{...command,patch:encodeBookmark(command.patch)}}));
export function sameDeliveryCamera(a,b){
  if(!a||!b)return a===b;
  return bookmarks({action:'sameCamera',a,b});
}
