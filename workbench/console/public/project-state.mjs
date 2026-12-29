import {createEditorProjectKernel} from './uv-selection-geometry.mjs';
import {projectDocument,renderDocument,readTextureCatalogue,registeredSlot} from './material-focus.mjs';
import {cameraGuideMode} from './render-camera-frame.mjs';

const revision=doc=>doc?{id:doc.id,revision:doc.revision}:null;

// Shared authoritative project and change notifications. Editor view state lives elsewhere.
export function createProjectState({write,travel,draft,selectLayer,selectResource,beforeTravel,pendingImageStrokes,focusMaterial}){
  let imageContext=null,imageEditor=null,editorDomain='material';
  let textureSelection=null,pendingSurface=null;
  let textureView={hidden:new Set()};
  let doc=null,layerId=null,resource=null,frame=null,scene=null,sceneElement=null,previewStatus=null,brushDraft=null;
  const guideKey='arachne-camera-guides-v1';
  let guideMode='thirds';
  try{guideMode=cameraGuideMode(localStorage.getItem(guideKey)).id;}catch{}
  const project=createEditorProjectKernel();
  const choose=(kind,fields)=>project.apply({action:'select',edit:{kind,...fields}});
  let pending=Promise.resolve(),travelling=null;
  const enqueue=task=>{const result=pending.then(task);pending=result.catch(()=>{});return result;};
  const listeners=new Set();
  const emit=(kind,source,details={})=>{for(const listener of [...listeners])listener({kind,source,...details});};
  function document(next,visit,imageLayout=false){
    if(!next)return;
    const plan=project.apply({action:'publish',next:revision(next),visit});
    if(!plan)return;
    const {switched,clearBrush,clearNode}=plan;
    if(switched){pendingSurface=null;imageContext=null;textureSelection=null;textureView={hidden:new Set()};editorDomain='material';layerId=null;resource=null;frame=null;scene=null;sceneElement=null;previewStatus=null;}
    if(clearBrush)brushDraft=null;
    if(!switched&&renderDocument(doc)?.source?.material!==renderDocument(next).source?.material){
      frame=null;previewStatus=null;
    }
    if(!switched&&doc?.source?.material!==next.source?.material){
      if(textureSelection?.name!==next.source?.material)textureSelection=null;
    }
    const changed=doc!==next;doc=next;if(clearNode)draft(null);if(changed||clearBrush)emit('project',undefined,imageLayout?{imageLayout:true}:{});
  }
  function updateDraft(kind,owner,origin,preview,operation){
    const target=origin?.target,libraries=kind==='brush'?doc?.paint.brushes:doc?.paint.materials;
    return project.apply({action:'draft',kind,owner,origin,preview:!!preview,
      targetExists:!!target&&Object.hasOwn(libraries||{},target.id),operation});
  }
  const acceptDraft=operation=>project.apply({action:'externalDraft',preview:!!operation});
  return {
    get pendingSurface(){return pendingSurface?.name;},
    async focusSurface(name){
      pendingSurface=null;
      if(!doc||!name)return false;
      if(name===doc.source.material)return true;
      const root=projectDocument(doc),request={name};
      pendingSurface=request;
      try{
        let slot=registeredSlot(root,name);
        if(!slot&&root.source.material!==name&&!Object.hasOwn(root.paint.textureSets??{},name)){
          const {textureSlots}=await readTextureCatalogue(root);
          if(Object.hasOwn(textureSlots,name))slot=textureSlots[name];
        }
        if(request!==pendingSurface||root!==projectDocument(doc))return false;
        return this.selectTextureSet(name,null,'content',slot)!==false&&doc.source.material===name;
      }finally{if(request===pendingSurface)pendingSurface=null;}
    },
    brushBlock(input){return project.apply({...input,action:'brushBlocked',active:doc.source.material});},
    drawingSource(target,channel){
      const layer=!target.multiple&&doc?.paint.layers.find(item=>item.id===target.layerId);
      if(!layer)return null;
      const document=layer.documentMaps?.[channel],map=layer.maps?.[channel]??(channel==='color'?layer.image:null),mask=layer.mask;
      const source=project.apply({action:'drawingSource',maskTarget:target.target==='mask',
        document:doc.paint.imageDocuments?.[document]?document:null,map:doc.paint.assets?.[map]?map:null,
        mask:doc.paint.assets?.[mask]?mask:null});
      if(!source&&(layer.kind==='group'||target.target==='mask'))return null;
      return {...(source??{kind:'layer'}),material:doc.source.material,channel,layerId:layer.id,name:layer.name};
    },
    get textureSelection(){return textureSelection;},
    get textureView(){return textureView;},
    toggleTextureVisibility(name){
      if(!doc||!name)return;
      const hidden=new Set(textureView.hidden);
      if(hidden.has(name))hidden.delete(name);else hidden.add(name);
      textureView={hidden};
      emit('textureView');
    },
    selectTextureSet(name,layerId=null,target='content',slot){
      pendingSurface=null;
      if(!doc||!name||textureSelection?.name===name&&textureSelection.layerId===layerId&&textureSelection.target===target)return;
      const previous=textureSelection;
      textureSelection={name,layerId,target};
      if(focusMaterial?.(name,layerId,target,slot)===false){textureSelection=previous;return false;}
      emit('textureSelection');
      return true;
    },
    get imageContext(){return imageContext;},get imageEditor(){return imageEditor;},get editorDomain(){return editorDomain;},
    setEditorDomain(next){if(!choose('domain',{next}))return;editorDomain=next;emit('editorDomain');},
    selectImage(next,source,{force=false,reveal=false}={}){if(!choose('image',{next,force}))return;imageContext=next;emit('imageSelection',source,{force,reveal});},
    activateImageEditor(id,selection){if(choose('activateImage',{id})){imageEditor=id;this.selectImage(selection,id);}},
    releaseImageEditor(id){if(choose('releaseImage',{id}))imageEditor=null;},
    get document(){return doc;},get layerId(){return layerId;},get resource(){return resource;},get frame(){return frame;},get scene(){return scene;},get sceneElement(){return sceneElement;},get previewStatus(){return previewStatus;},get brushDraft(){return brushDraft;},
    get cameraGuideMode(){return guideMode;},
    get cameraGuides(){return guideMode!=='none';},
    setCameraGuides(next){
      const value=cameraGuideMode(next).id;
      if(guideMode===value)return;
      guideMode=value;
      try{localStorage.setItem(guideKey,value);}catch{}
      emit('view','cameraGuides');
    },
    selectSceneElement(next,source){
      const normalized=next&&(next.kind==='light'||next.kind==='camera')&&typeof next.id==='string'&&next.id?{kind:next.kind,id:next.id}:null;
      if(JSON.stringify(sceneElement)===JSON.stringify(normalized))return;
      sceneElement=normalized;
      emit('sceneElement',source);
    },
    origin:()=>revision(doc),
    publish:next=>document(next),
    publishImageLayout:next=>document(next,undefined,true),
    notifyView(source){emit('view',source);},
    subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);},
    releasePreview(){frame=null;previewStatus=null;},
    publishFrame(next){if(next?.request?.textureSet!==renderDocument(doc)?.textureSetName||!project.apply({action:'frame',origin:revision(next?.request)}))return;frame=next;emit('frame');},
    publishPreviewStatus(next){previewStatus=next;emit('preview');},
    publishScene(next){scene=next;emit('scene');},
    selectedLayer(id,source,{force=false}={}){if(!choose('layer',{next:id,force}))return;layerId=id;emit('selection',source,{force});},
    selectedResource(next,source,{force=false}={}){if(!choose('resource',{next,force}))return;resource=next;emit('resource',source,{force});},
    selectLayer(id,source){this.setEditorDomain('material');selectLayer(id);this.selectedLayer(id,source,{force:true});},
    selectResource(next,source){selectResource(next);this.selectedResource(next,source,{force:true});},
    setBrushDraft(owner,origin,graph){
      if(!updateDraft('brush',owner,origin,graph))return false;
      brushDraft=graph?{owner,origin:structuredClone(origin),graph:structuredClone(graph)}:null;
      emit('brushDraft',owner);return true;
    },
    setNodeDraft(owner,origin,operation){
      const {op,library,id}=operation?.op==='textureSet'?operation.edit:operation??{};
      if(!updateDraft('node',owner,origin,operation,{op,library,id}))return false;
      draft(operation||null);return true;
    },
    acceptExternalDraft:acceptDraft,
    async commands(operations,origin,{rebase=false,after}={}){
      origin={...(origin??this.origin())};
      const material=doc?.source?.material;
      let source=revision(origin);
      const visit=project.apply({action:'write',origin:source});
      if(visit===null)throw Error('工程修订已变化，请重新编辑');
      // Drain before entering the write queue. Each pending stroke needs the
      // same queue to obtain its own revision and undo entry.
      if(!origin.strokeRequestId&&operations.every(op=>op.op==='image')){
        const pending=pendingImageStrokes?.();
        if(pending){
          if(!await pending.saved)throw Error('请先保存或恢复待处理的笔触');
          const next=project.apply({action:'afterStrokes',origin:source,visit,ids:pending.ids,receipts:doc?.strokeSaveReceipts??[]});
          if(next===null)throw Error('工程修订已变化，请重新编辑');
          origin.revision=next;source=revision(origin);
        }
      }
      return enqueue(async()=>{
        if(after){
          // A dependent edit is already in the queue ahead of a subsequent
          // Undo. Advance only to its exact predecessor, never past other work.
          const prior=await after;
          if(!prior||origin.id!==prior.id||doc?.id!==prior.id||doc.revision!==prior.revision)
            throw Error('上一条修改已变化，请重新编辑');
          origin.revision=prior.revision;source=revision(origin);
        }else if(rebase&&!origin.strokeRequestId&&doc&&doc.id===origin.id&&project.visit()===visit&&doc.revision>origin.revision){
          origin.revision=doc.revision;source=revision(origin);
        }
        if(project.apply({action:'write',origin:source,visit})===null)throw Error('工程修订已变化，请重新编辑');
        if(material!==doc?.source?.material&&operations.some(op=>!['image','library','textureSet'].includes(op.op)))
          throw Error('材质已切换，请在原材质上重新操作');
        const result=await write(operations,origin);
        if(result===false)throw Error('工程修改未保存');
        document(result,visit);
        return result;
      });
    },
    // The write bridge may publish before returning. Expose the direction
    // only during this queued travel, never to a different project visit.
    get historyDirection(){
      return travelling&&travelling.visit===project.visit()&&travelling.id===doc?.id?travelling.direction:null;
    },
    async travel(direction){
      const origin=this.origin(),visit=project.visit();
      // Wait before taking the shared write queue: a stroke save may still
      // need to enqueue another command before undo can target its revision.
      if(beforeTravel)await beforeTravel(origin);
      return enqueue(async()=>{
        const nextRevision=project.apply({action:'history',origin,visit});
        if(nextRevision===null)throw Error('工程已切换，撤销未执行');
        travelling={id:origin.id,visit,direction};
        try{
          const result=await travel(direction,{...origin,revision:nextRevision});
          document(result,visit);
          return result;
        }finally{travelling=null;}
      });
    },
    draft(operation){if(acceptDraft(operation))draft(operation);},
    listenerCount:()=>listeners.size
  };
}
