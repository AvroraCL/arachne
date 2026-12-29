import {createImageStrokeQueue} from './image-stroke-queue.mjs';
import {createStrokeDraftJournal,unavailableStrokeJournal} from './stroke-draft-journal.mjs';

// Older drafts recorded only the layer ID. Resolve those only when unambiguous.
export function materialStrokeDestination(doc,layerId,material){
  const matches=[];
  const check=(name,stack)=>{
    if((material===undefined||material===name)&&stack.layers.some(layer=>layer.id===layerId))matches.push(name);
  };
  check(doc.source.material,doc.paint);
  for(const [name,stack] of Object.entries(doc.paint.textureSets??{}))check(name,stack);
  return matches.length===1?matches[0]:null;
}

// All viewports in this workbench share one journal. They may look at the
// model independently, but material strokes advance the same project revision.
export function createMaterialStrokeSave({workspace,project,readLatest,onSettled,onChange,onError,updatePreview}){
  let gestureOwner=null,restoredProject=null,pendingMaterial=null,previous=[],previousRevision=null;
  const document=workspace.ownerDocument;
  const recovery=document.createElement('div'),message=document.createElement('output');
  recovery.className='document-save-recovery material-stroke-recovery';recovery.hidden=true;
  message.setAttribute('role','alert');
  const button=(label,action)=>{
    const control=document.createElement('button');control.type='button';control.textContent=label;control.onclick=action;return control;
  };
  const retry=button('重试保存笔触',()=>void retrySave());
  const discard=button('放弃待保存笔触',()=>{
    const id=project.document?.id;
    if(window.confirm('放弃本窗口中待保存的材质笔触？已经写入工程的笔触仍会保留。')&&queue.discard())onSettled(id);
  });
  recovery.append(message,retry,discard);workspace.append(recovery);
  const journal=createStrokeDraftJournal(id=>'arachne-material-stroke-draft:'+id);
  function syncPreview(force=false){
    const origin=project.origin();if(!origin)return;
    const operations=(queue.size||gestureOwner!==null)&&pendingMaterial!==project.document.source.material?[]:queue.operations(origin);
    if(!operations.length&&!previous.length)return;
    if(!force&&previousRevision===origin.revision&&operations.length===previous.length&&operations.every((item,i)=>item===previous[i]))return;
    previous=operations;previousRevision=origin.revision;
    updatePreview(operations.length>1?operations:operations[0]??null);
  }
  function syncState(){
    recovery.hidden=!queue.failure;
    retry.disabled=discard.disabled=queue.saving||gestureOwner!==null;
    workspace.dataset.pendingMaterialStrokes=String(queue.size);
    if(queue.failure){
      const doc=project.document;
      const stack=pendingMaterial===doc?.source.material?doc?.paint:doc?.paint.textureSets?.[pendingMaterial];
      const layer=stack?.layers.find(item=>item.id===queue.target?.[2]);
      message.textContent=`材质笔触 · ${pendingMaterial??'原纹理集'} / ${layer?.name??'原图层'} · ${queue.size} 笔待保存。 ${queue.failure.message}${journal.unavailable?' '+unavailableStrokeJournal:''}`;
    }
    onChange();
  }
  const queue=createImageStrokeQueue({domain:'material',read:()=>project.document,readLatest,
    write:(operation,origin)=>{
      if(!pendingMaterial)throw Error('无法确认待保存笔触的原纹理集');
      // A reload normally opens the primary stack. Route the retry explicitly
      // without moving the user's current material selection.
      const edit=pendingMaterial===project.document.source.material?operation:{op:'textureSet',name:pendingMaterial,edit:operation};
      return project.commands([edit],origin);
    },
    onPreview:syncPreview,onStateChange:syncState,onError:error=>{if(!queue.failure)onError(error);},
    onDraftChange:(id,draft)=>journal.write(id,draft&&{...draft,material:pendingMaterial})
  });
  function syncProject(){
    const id=project.document?.id;
    if(id&&id!==restoredProject){
      restoredProject=id;
      const draft=journal.read(id);
      if(queue.restore(id,draft)){
        pendingMaterial=materialStrokeDestination(project.document,queue.target[2],draft.material);
        syncState();
      }
    }
    syncPreview();
  }
  const unsubscribe=project.subscribe(event=>{if(event.kind==='project')syncProject();});
  async function retrySave(){
    if(gestureOwner!==null)return false;
    const id=project.document?.id,ok=await queue.retry();
    if(ok)onSettled(id);
    return ok;
  }
  function release(owner,origin=project.origin()){
    if(gestureOwner!==owner)return false;
    gestureOwner=null;queue.preview(null,origin);
    syncState();
    return true;
  }
  return {
    accepts:(owner,origin)=>(gestureOwner===null||gestureOwner===owner)&&queue.accepts(origin),
    preview(owner,operation,origin){
      if(!operation){release(owner,origin);return;}
      if(gestureOwner!==null&&gestureOwner!==owner)return;
      if(gestureOwner===null&&!queue.size)pendingMaterial=project.document.source.material;
      gestureOwner=owner;queue.preview(operation,origin);
    },
    submit(owner,operation,origin){
      if(gestureOwner!==null&&gestureOwner!==owner)return;
      if(gestureOwner===null&&!queue.size)pendingMaterial=project.document.source.material;
      gestureOwner=null;queue.submit(operation,origin);
    },
    release,syncPreview:()=>syncPreview(true),retrySave,flush:()=>queue.flush(),
    get editing(){return gestureOwner!==null;},
    get size(){return queue.size;},get saving(){return queue.saving;},
    status:()=>({pending:queue.size,saving:queue.saving,failure:queue.failure}),
    dispose(){unsubscribe();recovery.remove();delete workspace.dataset.pendingMaterialStrokes;}
  };
}
