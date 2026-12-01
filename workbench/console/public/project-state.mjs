import {createEditorProjectKernel} from './uv-selection-geometry.mjs';

const revision=doc=>doc?{id:doc.id,revision:doc.revision}:null;
const sameDraft=(active,owner,origin)=>active?.owner===owner&&(!origin||JSON.stringify(active.origin)===JSON.stringify(origin));

// Shared authoritative project and change notifications. Editor view state lives elsewhere.
export function createProjectState({write,travel,draft,selectLayer,selectResource,beforeTravel}){
  let imageContext=null,imageEditor=null,editorDomain='material';
  let doc=null,layerId=null,resource=null,frame=null,scene=null,previewStatus=null,brushDraft=null,nodeDraft=null;
  const project=createEditorProjectKernel();
  let pending=Promise.resolve();
  const enqueue=task=>{const result=pending.then(task);pending=result.catch(()=>{});return result;};
  const listeners=new Set();
  const emit=(kind,source,details={})=>{for(const listener of [...listeners])listener({kind,source,...details});};
  function document(next,visit){
    if(!next)return;
    const plan=project.apply({action:'publish',next:revision(next),visit,
      brush:revision(brushDraft?.origin),node:revision(nodeDraft?.origin)});
    if(!plan)return;
    const {switched,clearBrush,clearNode}=plan;
    if(switched){imageContext=null;editorDomain='material';layerId=null;resource=null;frame=null;scene=null;previewStatus=null;}
    if(clearBrush)brushDraft=null;
    if(clearNode)nodeDraft=null;
    const changed=doc!==next;doc=next;if(clearNode)draft(null);if(changed||clearBrush)emit('project');
  }
  function canDraft(kind,origin,operation){
    const target=origin?.target,libraries=kind==='brush'?doc?.paint.brushes:doc?.paint.materials;
    return project.apply({action:'draft',origin:revision(origin),kind,
      target:target?{id:target.id,library:target.library}:null,targetExists:!!target&&Object.hasOwn(libraries||{},target.id),operation});
  }
  return {
    get imageContext(){return imageContext;},get imageEditor(){return imageEditor;},get editorDomain(){return editorDomain;},
    setEditorDomain(next){if(!['image','material'].includes(next)||next===editorDomain)return;editorDomain=next;emit('editorDomain');},
    selectImage(next,source,{force=false,reveal=false}={}){if(!force&&JSON.stringify(next)===JSON.stringify(imageContext))return;imageContext=next;emit('imageSelection',source,{force,reveal});},
    activateImageEditor(id,selection){imageEditor=id;this.selectImage(selection,id);},
    releaseImageEditor(id){if(imageEditor===id)imageEditor=null;},
    get document(){return doc;},get layerId(){return layerId;},get resource(){return resource;},get frame(){return frame;},get scene(){return scene;},get previewStatus(){return previewStatus;},get brushDraft(){return brushDraft;},
    origin:()=>revision(doc),
    publish:next=>document(next),
    notifyView(source){emit('view',source);},
    subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);},
    publishFrame(next){if(!project.apply({action:'frame',origin:revision(next?.request)}))return;frame=next;emit('frame');},
    publishPreviewStatus(next){previewStatus=next;emit('preview');},
    publishScene(next){scene=next;emit('scene');},
    selectedLayer(id,source,{force=false}={}){if(!force&&layerId===id)return;layerId=id;emit('selection',source,{force});},
    selectedResource(next,source,{force=false}={}){if(!force&&JSON.stringify(resource)===JSON.stringify(next))return;resource=next;emit('resource',source,{force});},
    selectLayer(id,source){this.setEditorDomain('material');selectLayer(id);layerId=id;emit('selection',source,{force:true});},
    selectResource(next,source){selectResource(next);resource=next;emit('resource',source,{force:true});},
    setBrushDraft(owner,origin,graph){
      if(!graph){if(!sameDraft(brushDraft,owner,origin))return false;brushDraft=null;emit('brushDraft',owner);return true;}
      if(!canDraft('brush',origin))return false;
      brushDraft={owner,origin:structuredClone(origin),graph:structuredClone(graph)};emit('brushDraft',owner);return true;
    },
    setNodeDraft(owner,origin,operation){
      if(!operation){if(!sameDraft(nodeDraft,owner,origin))return false;nodeDraft=null;draft(null);return true;}
      const {op,library,id}=operation;
      if(!canDraft('node',origin,{op,library,id}))return false;
      nodeDraft={owner,origin:structuredClone(origin)};draft(operation);return true;
    },
    acceptExternalDraft(operation){if(operation)nodeDraft=null;return !!operation||!nodeDraft;},
    async commands(operations,origin){
      origin={...(origin??this.origin())};
      const source=revision(origin),visit=project.apply({action:'write',origin:source});
      if(visit===null)throw Error('工程修订已变化，请重新编辑');
      return enqueue(async()=>{
        if(project.apply({action:'write',origin:source,visit})===null)throw Error('工程修订已变化，请重新编辑');
        const result=await write(operations,origin);
        if(result===false)throw Error('工程修改未保存');
        document(result,visit);
        return result;
      });
    },
    async travel(direction){
      const origin=this.origin(),visit=project.visit();
      // Wait before taking the shared write queue: a stroke save may still
      // need to enqueue another command before undo can target its revision.
      if(beforeTravel)await beforeTravel(origin);
      return enqueue(async()=>{
        const nextRevision=project.apply({action:'history',origin,visit});
        if(nextRevision===null)throw Error('工程已切换，撤销未执行');
        const result=await travel(direction,{...origin,revision:nextRevision});
        document(result,visit);
        return result;
      });
    },
    draft(operation){if(operation)nodeDraft=null;if(operation||!nodeDraft)draft(operation);},
    listenerCount:()=>listeners.size
  };
}
