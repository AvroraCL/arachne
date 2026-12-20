import {createImageEditorSelectionKernel} from './uv-selection-geometry.mjs';

// Each image canvas owns its view selection; panels follow the last active canvas.
export function createImageEditorSelection(shared,{areaId,saved,onChange=()=>{}}){
  const store=createImageEditorSelectionKernel(saved),listeners=new Set();
  let projectId=null,selection=null,disposed=false;
  function publishInitial(){
    if(!selection||shared.imageEditor||shared.imageContext)return false;
    const documents=shared.document?.paint?.imageDocuments,image=documents&&Object.hasOwn(documents,selection.documentId)?documents[selection.documentId]:null;
    if(!Array.isArray(image?.layers))return false;
    const cleared=selection.layerId===null&&selection.layerIds?.length===0;
    if(!cleared&&!store.apply({action:'canPublishInitial',layers:image.layers.map(layer=>layer.id)}))return false;
    shared.selectImage(selection,areaId);return true;
  }
  function ensure(){
    const id=shared.document?.id||null;if(disposed||id===projectId)return;
    projectId=id;
    apply(store.apply({action:'visit',project:id,shared:shared.imageContext}));
    if(id)publishInitial();
  }
  function apply(result){
    if(!result)return false;
    selection=result.selection;if(result.dirty)onChange();
    return true;
  }
  const remember=(next,force=false)=>apply(store.apply({action:'remember',selection:next,force}));
  const emit=event=>{for(const listener of [...listeners])listener(event);};
  const unsubscribe=shared.subscribe(event=>{
    if(disposed)return;const previous=projectId;ensure();
    if(event.kind==='project'&&previous!==projectId&&shared.imageEditor===areaId&&selection)shared.selectImage(selection,areaId);
    if(event.kind==='imageSelection'&&shared.imageEditor===areaId&&event.source!==areaId)remember(shared.imageContext);
    emit(event);
  });
  function select(next,source,{force=false,reveal=false}={}){
    if(disposed)return;ensure();if(!projectId||!remember(next,force))return;
    if(shared.imageEditor===areaId)shared.selectImage(selection,areaId,{force,reveal});else if(!publishInitial())emit({kind:'imageSelection',source:areaId,force,reveal});
  }
  function subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
  const project=new Proxy(shared,{get(target,key){if(key==='imageContext'){ensure();return selection;}if(key==='selectImage')return select;if(key==='subscribe')return subscribe;if(key==='isImageEditorActive')return ()=>!disposed&&shared.imageEditor===areaId&&shared.editorDomain==='image';return Reflect.get(target,key,target);}});
  return {project,planTabs:request=>store.apply({...request,action:'tabs'}),activate(){if(disposed)return;ensure();shared.activateImageEditor(areaId,selection);},isActive:()=>!disposed&&shared.imageEditor===areaId,
    getState:()=>disposed?{}:store.apply({action:'snapshot'}),dispose(){if(disposed)return;disposed=true;unsubscribe();listeners.clear();store.close();shared.releaseImageEditor(areaId);}};
}
