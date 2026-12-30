import {renderDocument} from './material-focus.mjs';
import {updateTextureUsage} from './texture-resources.mjs';
import {textureLayout} from './texture-layout.mjs';
import {reduceMaterial} from './uv-selection-geometry.mjs';
import {setupWorkbenchStatus} from './workbench-status.mjs';
import {leaseHeader,leaseLibraryHeader,chromeButton} from './area-chrome.mjs';
import {compositionKey,editingField} from './text-input.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';
import {createPaintColors,maskGray} from './paint-colors.mjs';
import {createProjectState} from './project-state.mjs';
import {createEditorRegistry} from './editor-registry.mjs';
import {createAreaWorkspace} from './area-workspace.mjs';
import {registerAreaEditors} from './area-editors.mjs';
import {materialImageSources,imageDocumentLimit,standaloneImageStroke} from './image-documents.mjs';
import {drawingCopyPlan,drawingCopySource} from './drawing-material-source.mjs';
import {createLiveView} from './paint-live-view.mjs';
import {createUVSelection} from './paint-uv-selection.mjs';
import {createMaterialStrokeSave} from './material-stroke-save.mjs';
import {addImageAsset as addImageAssetToDocument,imageSelectionOrigin} from './image-document-editors.mjs';
import {imageCombineLabels} from './image-layer-combine.mjs';
const $=id=>document.getElementById(id);
export function setupPaintAreas(hooks){
  const workspace=$('workspace'),parking=document.createElement('div');parking.id='editor-parking';parking.setAttribute('aria-hidden','true');
  const panels=Object.fromEntries([...workspace.querySelectorAll('[data-panel]')].map(p=>[p.dataset.panel,p]));
  const rail=workspace.querySelector('.tool-rail'),viewTools=workspace.querySelector('.view-tools'),surfaceTools=$('surface-tools'),status=workspace.querySelector('.view-status');
  const uv=$('uv-view');
  for(const id of ['drawing-layer-settings','drawing-layer-actions','uv-add-image'])$(id).removeAttribute('data-drawing-only');
  const layerActions=$('drawing-layer-actions');
  const channelControl=$('layer-channel').closest('.custom-select')||$('layer-channel');
  layerActions.prepend(channelControl);
  for(const id of ['paint-layer','fill','marking','add-folder'])layerActions.append($(id));
  chromeButton($('add-folder'),'folder','新建文件夹');
  $('add-folder').title='新建文件夹 · ⌘G';
  $('apply-asset').textContent='应用到材质图层';
  for(const child of [...workspace.children])parking.append(child);workspace.append(parking);
  let applying=false,lastProject=null,preferredViewport=null,preferredCanvas=null,preferredLayers=null;
  let materialVisible=false,materialDetail=false,visibleEditors=[],inspection=null,inspectionFrame=null,inspectionStatus=null;
  let adjustmentPreview=null;
  let materialStrokes,sourcePaint,mainSources,mainDraft=false;
  const write=async(action,errorOutput,options)=>{
    let value,failure;const ok=await hooks.run(async()=>{try{value=await action();return value;}catch(error){failure=error;throw error;}},errorOutput,options);
    if(ok!==true)throw failure||Error('操作未完成，请结束当前编辑后重试');return value;
  };
  async function flushMaterialChanges(){
    await Promise.all(areas.editors().map(editor=>editor.flushUdim?.()));
    if(materialStrokes.editing)throw Error('请先完成当前材质笔触');
    if(materialStrokes.size&&!await materialStrokes.flush())throw Error('请先保存或放弃待保存的材质笔触');
  }
  const project=createProjectState({
    focusMaterial:(...args)=>hooks.focusMaterial?.(...args),
    pendingImageStrokes:()=>{
      const pending=areas.editors().map(editor=>editor.pendingStrokeWrite?.()).filter(Boolean);
      if(pending.length)return {ids:pending.flatMap(write=>write.ids),
        saved:Promise.all(pending.map(write=>write.saved)).then(results=>results.every(Boolean))};
    },
    write:(operations,origin)=>{
      const operation=operations.length===1?operations[0]:null;
      const isBake=operation?.op==='image'&&Object.hasOwn(imageCombineLabels,operation.action);
      const isBgStroke=!!origin.strokeRequestId&&operations.every(op=>op.op==='image');
      return write(()=>{
        const endpoint='/api/projects/'+origin.id+'/paint/';
        if(isBake){
          const {documentId,action,layerIds,newLayerId}=operation;
          return hooks.api(endpoint+'image-layer-bake',{revision:origin.revision,documentId,action,layerIds,newLayerId});
        }
        return hooks.api(endpoint+'commands',{revision:origin.revision,operations,
          ...(origin.strokeRequestId?{strokeRequestId:origin.strokeRequestId}:{})});
      },origin.strokeRequestId?false:undefined,{backgroundStroke:isBgStroke,lightweight:!isBake&&!isBgStroke,
        imageLayout:operation?.op==='image'&&operation.action==='layoutLayers'&&!operation.copyIds,
        // Check at receipt time: a save can finish after a workspace switch.
        localStroke:isBgStroke&&operation?next=>areas.name==='drawing'&&
          project.document?.id===origin.id&&project.document.revision===origin.revision&&
          project.imageContext?.documentId===operation.documentId&&
          next.strokeSaveReceipts?.some(r=>r.id===origin.strokeRequestId&&r.revision===next.revision)&&
          visibleEditors.some(e=>e.type==='image')&&
          visibleEditors.every(e=>['image','library','imageLayers','imageProperties'].includes(e.type))&&
          standaloneImageStroke(next.paint,operation):null});
    },
    beforeTravel:async()=>{
      await Promise.all(areas.editors().map(editor=>editor.finishWeld?.()));
      await flushMaterialChanges();
    },
    travel:async(direction,origin)=>{
      const until=Date.now()+30000;
      while(hooks.busy()&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
      const doc=hooks.read();
      if(doc?.id!==origin?.id)throw Error('工程已切换，撤销未执行');
      return hooks.travelWithLayerSelection(()=>write(()=>hooks.api('/api/projects/'+doc.id+'/paint/'+direction,{revision:doc.revision})));
    },
    draft:op=>{
      const edit=Array.isArray(op)?op[0]:op,doc=project.document;
      if(!doc)return;
      if(sourcePaint!==doc.paint){
        sourcePaint=doc.paint;mainSources=materialImageSources(sourcePaint.imageDocuments,sourcePaint.layers);
      }
      const slotDraft=['image','textureSet'].includes(edit?.op)?op:null;
      for(const editor of visibleEditors){
        if(editor.kind==='viewport'&&editor.isReady())editor.viewport.previewSlotEdit(edit?.op==='shader'?edit:slotDraft);
        if(editor.kind==='uv')editor.previewSlotEdit?.(slotDraft);
      }
      if(edit?.op==='textureSet'||edit?.op==='image'&&!Object.hasOwn(mainSources,edit.documentId)){
        if(!mainDraft)return;
        op=null;
      }
      if(!op&&!mainDraft)return;
      mainDraft=!!op;activePreview().update(op);hooks.draft(op);
    },
    selectLayer:id=>{if(applying)return;applying=true;try{hooks.selectLayer(id);}finally{applying=false;}},
    selectResource:t=>{if(applying)return;applying=true;try{if(t?.library==='materials'||t?.library==='brushes')hooks.selectResource(t);}finally{applying=false;}}
  });
  project.subscribe(event=>{if(['editorDomain','imageSelection'].includes(event.kind))hooks.contextChanged?.();});
  let renderEdit=null;
  function sizedFrame(frame,owner){
    updateTextureUsage(owner,frame?.pixels?{sources:[frame.pixels],textures:[]}:null);
    const doc=renderDocument(project.document);
    if(!doc||frame?.request.size!==4096)return frame;
    const size=textureLayout(doc,doc.source.material).size;
    if(size>=4096)return frame;
    return {...frame,pixels:reduceMaterial(frame.pixels,4096,size),request:{...frame.request,size}};
  }
  function previewContext(target=null){
    const doc=renderDocument(project.document);if(!doc)return null;
    const prefs=hooks.preferences(),inspectMask=target?.kind==='mask'?target.id:undefined,isolatedLayer=target?.kind==='layer'?target.id:undefined;
    return {id:doc.id,revision:doc.revision,textureSet:doc.textureSetName,inspectMask,isolatedLayer,modeling:!!doc.modeling?.steps?.length,
      textureLimit:textureLayout(doc,doc.source.material).size,
      materialLayers:!target?doc.paint.layers:null,
      eagerViewportDetail:!target&&visibleEditors.some(editor=>editor.kind==='viewport'),
      sizedMaterial:textureLayout(doc,doc.source.material).size===512,fastSize:512,detail:prefs.autoDetail&&textureLayout(doc,doc.source.material).size>512&&(!!target||materialDetail),detailDelay:prefs.detailDelay,key:JSON.stringify([doc.id,doc.revision,doc.source.material,inspectMask,isolatedLayer]),
      reuseKey:renderEdit?.id===doc.id&&renderEdit.to===doc.revision?JSON.stringify([doc.id,renderEdit.from,doc.source.material,inspectMask,isolatedLayer]):undefined};
  }
  const offscreen=()=>({viewport:{showLivePaint(){}},canvas:document.createElement('canvas'),guide:document.createElement('canvas'),renderCanvas:false});
  const sharedPreview=createLiveView({...offscreen(),context:previewContext,
    onInterim(pixels,revision){
      if(inspection||project.document?.revision!==revision)return;
      const restore=visibleEditors.filter(e=>e.kind==='viewport'&&e.isReady())
        .map(e=>e.viewport.showInterimPaint(pixels,revision));
      return ()=>{for(const reset of restore)reset?.();};
    },
    onFrame:frame=>project.publishFrame(sizedFrame(frame,sharedPreview)),onStatus:(text,error,detail)=>{if(detail?.phase==='hidden')updateTextureUsage(sharedPreview,null);if(detail)workspace.dataset.previewResolution=String(detail.size||0);project.publishPreviewStatus({...detail,error:!!error,message:detail?.message||text});}
  });
  const inspectionPreview=createLiveView({...offscreen(),context:()=>inspection&&previewContext(inspection),
    onFrame(frame){inspectionFrame=sizedFrame(frame,inspectionPreview);project.notifyView('materialInspection');},
    onStatus(text,error,detail){
      if(detail?.phase==='hidden')updateTextureUsage(inspectionPreview,null);
      if(!inspection||!detail||detail.phase==='hidden')return;
      inspectionStatus={...detail,error:!!error,message:detail.message||text};
      project.notifyView('materialInspection');
    }
  });
  const activePreview=()=>inspection?inspectionPreview:sharedPreview;
  materialStrokes=createMaterialStrokeSave({workspace,project,readLatest:hooks.readStrokeProject,
    onSettled:hooks.strokeSaveSettled,onChange:()=>{hooks.saveStateChanged();project.notifyView('materialStrokeSave');},onError:error=>hooks.error(error.message),
    updatePreview:operation=>project.draft(operation)});
  let releaseTimer;
  function syncPreviews(detailChanged=false){
    const next=hooks.materialInspection();
    const changed=next?.kind!==inspection?.kind||next?.id!==inspection?.id||next?.projectId!==inspection?.projectId;
    if(changed){
      inspection=next;inspectionFrame=null;inspectionStatus=null;inspectionPreview.clear();
    }
    if(materialVisible&&!inspection){clearTimeout(releaseTimer);releaseTimer=null;}
    else if(!releaseTimer&&sharedPreview.getFrame()){
      releaseTimer=setTimeout(()=>{
        releaseTimer=null;
        if(materialVisible&&!inspection||materialStrokes.size)return;
        sharedPreview.clear();project.releasePreview();
      },3000);
    }
    sharedPreview.setVisible(materialVisible&&!inspection);
    inspectionPreview.setVisible(materialVisible&&!!inspection);
    if(changed)materialStrokes.syncPreview();
    if(changed)project.notifyView('materialInspection');
    if(detailChanged&&!inspection)sharedPreview.preferencesChanged();
    activePreview().refresh();
  }
  function updateMaterialDemand(){
    materialVisible=visibleEditors.some(editor=>editor.kind==='viewport'||editor.kind==='texturePaint'||editor.kind==='uv'&&editor.wantsMainMaterial?.()!==false);
    const detail=visibleEditors.some(editor=>editor.kind==='texturePaint'||editor.kind==='uv'&&editor.wantsMainMaterial?.()!==false||editor.kind==='viewport'&&editor.wantsLiveDetail?.()!==false);
    const changed=detail!==materialDetail;materialDetail=detail;syncPreviews(changed);
  }
  let savedColors;try{savedColors=JSON.parse(localStorage.getItem('arachne-image-colors-v1'));}catch{}
  const imagePalette=createPaintColors(savedColors);
  function changeImageColors(change){change();try{localStorage.setItem('arachne-image-colors-v1',JSON.stringify(imagePalette.snapshot()));}catch{}project.notifyView('imageColors');}
  const imageColors={foreground:()=>imagePalette.pair('paint').foreground,maskInk:()=>maskGray(imagePalette.pair('mask').foreground),colorPair:target=>imagePalette.pair(target),
    setForeground:value=>changeImageColors(()=>imagePalette.set('paint','foreground',value)),setColor:(target,slot,value)=>changeImageColors(()=>imagePalette.set(target,slot,value)),
    colorKey:(key,target)=>changeImageColors(()=>key==='x'?imagePalette.swap(target):imagePalette.reset(target))};
  const registry=createEditorRegistry({decorate:ctx=>{ctx.root.querySelectorAll('select').forEach(select=>{enhanceSelectMenu(select);if(select.hidden)select.closest('.custom-select').hidden=true;});for(const input of ctx.root.querySelectorAll('input[type=number]')){input.dataset.scrubNumber='';input.dataset.scrubSpeed??=input.max==='1'?'.01':'1';}}});
  function openImage(documentId,layerId=null,{uvBoard=false,selectionName}={}){
    if(documentId&&!areas.switchWorkspace('drawing')){
      if(uvBoard)throw Error('已新建 UV 画板，请结束当前操作后到绘制工作区查看');
      return;
    }
    areas.openEditor('image');
    if(uvBoard){
      const editor=imageEditor();
      if(!editor)throw Error('已新建 UV 画板，请在二维图像编辑器中查看');
      editor.openUVBoard(documentId,layerId,selectionName);
    }
    else if(documentId)project.selectImage({documentId,layerId,target:'pixels'});
    project.setEditorDomain('image');
  }
  function confirmUVBoard(){
    return !areas.editors().some(e=>e.hasDrawingSelection?.())||
      confirm('切换画板会清除当前临时绘制选区。继续新建画板？');
  }
  const bridge={openImage,confirmUVBoard,openTexturePaint:()=>areas.openEditor('texturePaint',{placement:'beside'}),film:hooks.film,imageColors,materialStrokes,readStrokeProject:hooks.readStrokeProject,strokeSaveSettled:hooks.strokeSaveSettled,
    flushMaterialChanges,
    pickedSurface:()=>preferredViewport?.pickedSurface()||null,
    beginSourcePreview:name=>{
      const previews=visibleEditors.filter(editor=>editor.kind==='viewport'&&editor.isReady())
        .map(editor=>editor.viewport.beginSourcePreview(name));
      return patch=>{for(const preview of previews)preview(patch);};
    },
    selectShaderSurface:(picked,name)=>{
      if(preferredViewport?.inspectModelSurface(name,picked.sourceLabel,picked.objectId))project.notifyView('surfacePick');
    },
    inspectSource:target=>{
      const view=visibleEditors.includes(preferredViewport)&&preferredViewport.isReady()?preferredViewport:
        visibleEditors.find(editor=>editor.kind==='viewport'&&editor.isReady());
      return view?.viewport.sourceMaterial(target)||null;
    },
    saveStateChanged:hooks.saveStateChanged,legacyCameraProject:hooks.legacyCameraProject,renderSettings:hooks.renderSettings,renderResults:hooks.renderResults,
    openMaterial(layerId,slot){
      if(layerId==null){switchWorkspace('material');return;}
      if(!areas.switchWorkspace('material'))return;
      if(slot&&slot!==project.document.source.material&&project.selectTextureSet(slot,layerId)===false)return;
      if(!slot||project.document.source.material===slot)project.selectLayer(layerId);
    },
    renderProperties:hooks.renderProperties,propertyKey:hooks.propertyKey,propertyTarget:hooks.propertyTarget,parking,busy:hooks.busy,foreground:hooks.foreground,setForeground:hooks.setForeground,maskInk:hooks.maskInk,setMaskInk:hooks.setMaskInk,colorKey:hooks.colorKey,colorPair:hooks.colorPair,setColor:hooks.setColor,preferences:hooks.preferences,viewAsset:hooks.viewAsset,
    importPersonal:async(item,libraryRevision,placement,textureSet)=>{const origin=project.origin();if(!origin)throw Error('请先打开工程');const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/library-import',{revision:origin.revision,libraryRevision,id:item.id,placement,textureSet,maskTarget:item.kind==='smartMasks'&&hooks.layerSelection().length===1?hooks.layerId():undefined}));if(project.document?.id!==origin.id)throw Error('资源已导入原工程，请打开原工程查看');project.publish(result.document);return result;},
    createSelection:createUVSelection,openImageText:hooks.openImageText,
    editCanvasText:(origin,id)=>imageEditor()?.editCanvasText(origin,id),
    commitCanvasText:()=>imageEditor()?.commitCanvasText(),
    imageSwitchReason:()=>imageEditor()?.imageSwitchReason?.(),
    async saveImageText(origin,layer,placement,text){
      const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/text',{
        revision:origin.revision,documentId:origin.documentId,layerId:layer?.id,placement,text
      }));
      project.publish(result.document);
      return result;
    },
    imageSelection(origin,options){
      const editors=areas.editors();
      const editor=preferredCanvas?.kind==='image'&&editors.includes(preferredCanvas)?preferredCanvas:editors.find(item=>item.kind==='image');
      return editor?.getSelection?.(origin,options)||null;
    },
    sampleLayerSelection(origin,layerId,source,operation){
      const editors=areas.editors();
      const editor=preferredCanvas?.kind==='image'&&editors.includes(preferredCanvas)?preferredCanvas:editors.find(item=>item.kind==='image');
      if(!editor)throw Error('请先打开图像编辑器');
      return editor.sampleLayerSelection(origin,layerId,source,operation);
    },
    pickAdjustmentColor(origin,apply){
      if(!imageEditor()?.pickAdjustmentColor(origin,apply))
        throw Error('请打开同一贴图的图像编辑器，并结束当前操作');
    },
    imageAdjustment(owner,origin,operation){
      if(operation){
        if(project.document?.id!==origin.id||project.document.revision!==origin.revision)return;
        adjustmentPreview={owner,origin};
      }else{
        if(adjustmentPreview?.owner!==owner)return;
        origin=adjustmentPreview.origin;
        adjustmentPreview=null;
      }
      for(const editor of areas.editors())editor.previewAdjustment?.(origin,operation);
      project.draft(operation);
    },
    animationPreviewPending:()=>activePreview().pendingFrame(),
    animationViewport:()=>visibleEditors.find(e=>e.kind==='viewport'&&e.isReady())?.viewport,
    layerSelection:hooks.layerSelection,selectMaterialLayer:hooks.selectMaterialLayer,openMaterialLayerMenu:hooks.openMaterialLayerMenu,materialLayerCommands:hooks.materialLayerCommands,bindMaterialLayerDrag:hooks.bindMaterialLayerDrag,bindMaterialStackEnd:hooks.bindMaterialStackEnd,cameraChanged:hooks.cameraChanged,viewportDisplayChanged:updateMaterialDemand,
    selectSurfaceTarget:hooks.selectSurfaceTarget,
    materialPreview:()=>({inspection,frame:inspectionFrame||project.frame,status:inspection?inspectionStatus:project.previewStatus}),
    clearMaterialInspection:hooks.clearMaterialInspection,toggleMaterialIsolation:hooks.toggleMaterialIsolation,
    clearLayerIsolation:hooks.clearLayerIsolation,
    retryPreview:async()=>{const doc=project.document;if(doc.modeling?.steps?.length)await write(()=>hooks.api('/api/projects/'+doc.id+'/paint/model-prepare',{revision:doc.revision}));activePreview().retryDetail();},
    applyLibraryFill:hooks.applyLibraryFill,fillDestination:hooks.fillDestination,prepareSmartApply:hooks.prepareSmartApply,materialLayerOperation:hooks.materialLayerOperation,canAddMaterialLayer:hooks.canAddMaterialLayer,
    openMarking:hooks.openMarking,
    placeSourceMark:(origin,name,image,projector)=>write(()=>hooks.api('/api/projects/'+origin.id+'/paint/source-mark',{revision:origin.revision,name,image,projector})),
    validateSurface:async(hit,origin)=>{const material=project.document.source.material;const r=await fetch('/api/projects/'+origin.id+'/paint/live',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:origin.revision,textureSet:project.document.textureSetName,pickUv:[hit.u,hit.v]})});if(!r.ok)throw Error('工程表面已变化，请重新放置贴花');const [code]=new Uint8Array(await r.arrayBuffer());if(code!==0)throw Error('此落点属于保护区、共享 UV 或不可写区域');if(material!==project.document?.source.material)throw Error('材质已切换，请重新放置贴花');},
    saveModel:(modeling,origin)=>write(()=>hooks.api('/api/projects/'+origin.id+'/paint/model',{revision:origin.revision,modeling})),
    editMesh:(origin,body,committed)=>{
      const action=async()=>{
        const result=await hooks.api('/api/projects/'+origin.id+'/paint/mesh-edit',{...body,gpuInstances:body.preview,previewEncoding:body.preview?'binary32':undefined,revision:origin.revision});
        if(result.meshSelection||!body.preview&&['uvEdit','uvAtlas','uvCopy'].includes(body.operation?.type))committed?.(result);
        return result;
      };
      return body.preview||body.history?action():write(action);
    },
    importNode:async(file,nodeId,origin)=>{
      await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,nodeId,...(origin.target?{materialId:origin.target.id}:{}),textureSet:origin.textureSet,name:file.name,data:file}));return true;
    },
    async savePoster(origin,poster){
      const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/photo-poster',{
        revision:origin.revision,...poster
      }));
      if(project.document?.id===origin.id)project.publish(result.document);
      return result;
    },
    async placeCandidate(file,origin,placement={x:.5,y:.5,scale:.25}){
      const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/assets',{
        revision:origin.revision,textureSet:origin.textureSet,name:file.name,data:file,placement
      }));
      if(project.document?.id===origin.id)project.publish(result.document);
    },
    async replaceDecalMaster(file,origin,decalTarget){
      const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/assets',{
        revision:origin.revision,textureSet:origin.textureSet,decalTarget,name:file.name,data:file
      }));
      if(project.document?.id===origin.id)project.publish(result.document);
    },
    importAsset:file=>write(()=>hooks.importAsset(file,file.name)),
    async importBrushImage(file,origin){
      const result=await write(()=>hooks.api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,name:file.name,data:file}));
      if(project.document?.id===origin.id)project.publish(result.document);
      return result.asset;
    },
    importProjectMaps:hooks.importProjectMaps,
    async drawRender({id,revision},jobId,target,signal){
      const result=await write(async()=>{
        if(project.document?.id!==id||project.document.revision!==revision)throw Error('工程已变化，请重新选择渲染结果');
        try{return await hooks.api('/api/projects/'+id+'/paint/render-to-image',{revision,jobId,...target},signal);}
        catch(error){
          // The request may already have committed. A void return makes
          // runNow refresh the current revision without opening a stale layer.
          if(!signal?.aborted)throw error;
        }
      });
      if(result&&project.document?.id===id)openImage(result.documentId,result.layerId);
    },
    async openLayeredAsset(file,{id,revision},format,composite=false){
      let receipt;
      await write(async()=>{
        if(project.document?.id!==id||project.document.revision!==revision)throw Error('工程已变化，请重新打开分层文件');
        receipt=await hooks.api('/api/projects/'+id+'/paint/image-layered',{revision,name:file.name,format,composite,data:file});
        return receipt.compositeOption ? project.document : receipt.document;
      });
      return receipt;
    },
    openDocumentAsset:async(file,origin,inputFormat,{openWorkingSpace,sourceSpace,profile})=>{
      const png=inputFormat==='png';
      const payload=png?{data:profile?new Blob([file,profile]):file,imageBytes:file.size,profileBytes:profile?.size}
        :{data:await hooks.pngData(file),sourceProfile:profile?await hooks.pngData(profile):undefined};
      return write(()=>{
        if(project.document?.id!==origin.id||project.document.revision!==origin.revision)throw Error('工程已变化，请重新打开图片');
        return hooks.api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,name:file.name,...payload,inputFormat,openWorkingSpace,sourceSpace});
      });
    },
    importDocumentAsset:async(file,origin,layerId,position,inputFormat,pixelSize)=>{
      const data=inputFormat?await hooks.pngData(file):file;
      const check=()=>{
        if(project.document?.id!==origin.id)throw Error('工程已切换，未导入图片');
        if(project.document.revision!==origin.revision)throw Error('工程修订已变化，请重新导入图片');
      };
      check();return write(()=>{check();return hooks.api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,name:file.name||'粘贴图像',data,...(inputFormat?{inputFormat,pixelSize}:{}),imageLayer:{documentId:origin.documentId,layerId,...position}});});
    },
    legacy:{
      image:ctx=>{
        const top=document.createElement('div');top.className='legacy-editor-tools';top.dataset.legacyImage='';parking.append(top);top.append(viewTools,surfaceTools);
        const restore=leaseHeader(ctx,viewTools);ctx.host.dataset.legacyCanvas='';const nodes=[top,rail,uv,status];uv.hidden=false;
        let restoredProject=null;return {nodes,kind:'image',activate:()=>{hooks.activateImage();uv.hidden=false;},sync(){uv.hidden=false;if(uv.isConnected&&hooks.read()?.id&&restoredProject!==hooks.read().id){if(hooks.activateImage()){restoredProject=hooks.read().id;hooks.restoreImageState(ctx.state);}}},
          isEditing:hooks.imageEditing,getState:hooks.getImageState,
          dispose(){restore();hooks.releaseImage();for(const node of [viewTools,surfaceTools])parking.append(node);top.remove();},
          restored:false,
          setVisible(visible){uv.hidden=!visible;}
        };
      },
      properties:()=>({nodes:[panels.properties],kind:'properties'}),
      layers:ctx=>{
        const controls=panels.layers.querySelector('.layer-heading'),restore=leaseHeader(ctx,controls);
        return {nodes:[panels.layers],kind:'layers',placementView:hooks.layerPlacementView,
          ...hooks.mountLayerList(ctx.state),dispose:restore};
      },
      library:ctx=>{
        const restore=leaseLibraryHeader(ctx,panels.assets);
        const view=hooks.mountLibraryView(ctx,ctx.workspaceName==='drawing'?'assets':'materials');
        return {nodes:[panels.assets],container:view.container,kind:'library',getState:hooks.libraryView,dispose(){view.dispose();restore();}};
      }
    }
  };
  project.subscribe(event=>{
    if(event.kind==='selection'||event.kind==='resource')preferredViewport?.clearSurfacePick(event.force);
  });
  registerAreaEditors(registry,bridge);
  const activateStatus=setupWorkbenchStatus(workspace,project,hooks.preferences);
  const areas=createAreaWorkspace({host:workspace,registry,project,initial:hooks.initial,restoreActive:hooks.restoreActive!==false,desktopWorkspace:hooks.desktopWorkspace,
    onSaveState:hooks.saveStateChanged,
    canChange:()=>!hooks.busy()&&!materialStrokes.size&&!document.querySelector('dialog[open]')&&!hooks.imageEditing(),
    onVisibleEditors:editors=>{
      visibleEditors=editors;
      if(!editors.includes(preferredLayers))preferredLayers=null;
      updateMaterialDemand();
    },
    onActivate:instance=>{
      activateStatus();
      if(instance?.kind==='layers')preferredLayers=instance;
      if(instance?.domain)project.setEditorDomain(instance.domain);
      if(instance?.kind==='viewport'){
        const changed=preferredViewport!==instance;
        preferredViewport=instance;project.setEditorDomain('material');
        if(changed)project.notifyView('surfacePick');
      }
      if(['viewport','image','uv','texturePaint'].includes(instance?.kind))preferredCanvas=instance;
      syncWorkspaceButtons();hooks.cameraChanged?.();
    },onWorkspace:()=>{project.setEditorDomain(areas.name==='drawing'?'image':'material');syncWorkspaceButtons();hooks.workspaceChanged?.(areas.name);hooks.remember();}
  });
  // 内置智能体的浏览器执行器在需要时取用当前页面的 UI 脚本宿主依赖。
  bridge.agentUiContext=()=>({
    areas,
    read:hooks.read,
    busy:hooks.busy,
    previewPending:()=>activePreview().pendingFrame(),
    queue:hooks.flowQueue??(()=>Promise.resolve()),
    project,
    layerSelection:hooks.layerSelection,
    editing:()=>[...areas.editors()].some(editor=>editor.isEditing?.())||Boolean(hooks.imageEditing?.()),
  });
  function syncWorkspaceButtons(){for(const b of document.querySelectorAll('[data-area-mode]'))b.setAttribute('aria-pressed',String(b.dataset.areaMode===areas.name));}
  function switchWorkspace(next){
    if(next!==areas.name&&areas.editors().some(editor=>editor.pendingPose?.())){
      hooks.error('还有未插帧的修改，请在时间轴底部选择插帧或还原');
      return;
    }
    const scene=project.scene;
    const drawing=areas.name==='material'&&next==='drawing'
      ?project.drawingSource(hooks.propertyTarget(),$('layer-channel').value||hooks.getImageState().channel):null;
    const surface=areas.name==='material'&&next==='modeling'?bridge.pickedSurface():null;
    let material=null;
    if(areas.name==='modeling'&&next==='material'&&scene?.mode==='object'&&scene.selectedIds.length===1){
      const object=scene.inspectObject(scene.activeId);
      material=object?.materialSlot||(object?.materials.length===1?object.materials[0].name:null);
    }
    if(!areas.switchWorkspace(next))return;
    const view=areas.active?.kind==='viewport'?areas.active:visibleEditors.find(editor=>editor.kind==='viewport');
    if(material&&view){
      preferredViewport=view;
      view.setPaintMode('view');
      view.inspectModelSurface(material,scene.activeLabel,scene.activeId);
      project.notifyView('surfacePick');
      const {activeLabel,activeId}=scene;
      void project.focusSurface(material).then(ok=>{
        if(ok&&preferredViewport===view&&project.document?.source.material===material&&view.inspectModelSurface(material,activeLabel,activeId))
          project.notifyView('surfacePick');
      }).catch(error=>hooks.error(error.message));
    }
    // An unpainted slot is a temporary layer target. Restore the original
    // stack on return so the object inspector keeps its source parameters.
    if(next==='modeling'&&project.document?.pendingTextureSet)
      project.selectTextureSet(project.document.primaryMaterial);
    if(surface?.objectId!=null)void view?.selectPickedObject(surface);
    if(drawing?.kind==='document')imageEditor()?.followMaterial?.(drawing);
    syncWorkspaceButtons();hooks.remember();
  }
  const buttons=[...document.querySelectorAll('[data-area-mode]')];
  buttons.forEach((button,index)=>{
    button.onclick=()=>switchWorkspace(button.dataset.areaMode);
    button.onkeydown=event=>{
      if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
      const target={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:buttons.length-1}[event.key];
      if(target==null)return;
      event.preventDefault();event.stopPropagation();
      const next=buttons[(target+buttons.length)%buttons.length];
      if(!next.disabled&&!event.repeat){next.click();buttons.find(b=>b.dataset.areaMode===areas.name)?.focus({preventScroll:true});}
    };
  });
  $('open-render-settings').onclick=()=>areas.openEditor('renderSettings',{placement:'sidebar'});
  $('open-render-results').onclick=()=>areas.openEditor('renderResult');
  $('open-texture-sets').onclick=()=>{areas.openEditor('textureSets',{placement:'sidebar'});$('window-menu').open=false;};
  $('reset-docks').onclick=()=>areas.reset();for(const label of $('window-menu').querySelectorAll('label'))label.hidden=true;
  const imageMenuActions=[
    [$('cut-image-selection'),'canCut','cutSelection'],
    [$('copy-merged-image'),'canCopyMerged','copyMerged'],
    [$('paste-image-in-place'),'canPasteInPlace','pasteInPlace']
  ];
  function imageEditor(){
    const editors=areas.editors();
    return preferredCanvas?.kind==='image'&&editors.includes(preferredCanvas)?preferredCanvas:editors.find(item=>item.kind==='image');
  }
  $('open-image-file').onclick=()=>{
    if(!project.document)return;
    if(areas.name!=='drawing')switchWorkspace('drawing');
    if(areas.name!=='drawing')return;
    if(!imageEditor())areas.openEditor('image');
    imageEditor()?.openPhotoFile?.();
  };
  function focusedImageEditor(focused){
    if(project.editorDomain!=='image')return null;
    const editor=areas.editorFor(focused)??areas.active;
    if(editor?.kind==='image')return editor;
    return !editor||['imageLayers','imageProperties'].includes(editor.kind)?imageEditor():null;
  }
  for(const [control,,action] of imageMenuActions)control.onclick=()=>{
    focusedImageEditor()?.[action]?.();
  };
  imageMenuActions[0][0].closest('details').addEventListener('toggle',event=>{
    if(!event.currentTarget.open)return;
    const editor=focusedImageEditor();
    for(const [control,enabled,action] of imageMenuActions){
      control.hidden=!editor?.[action];
      control.disabled=!editor?.[enabled]?.();
    }
  });
  workspace.addEventListener('keydown',event=>{
    if(event.defaultPrevented||compositionKey(event)||editingField(event)||areas.active?.legacy&&areas.active.kind==='image')return;
    if(project.editorDomain==='image'&&imageEditor()?.handleKey?.(event))return;
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.stopPropagation();void project.travel(event.shiftKey?'redo':'undo').catch(error=>hooks.error(error.message));}
  });
  syncWorkspaceButtons();hooks.workspaceChanged?.(areas.name,false);
  function materialViewport(){const editors=areas.editors();return preferredViewport&&editors.includes(preferredViewport)?preferredViewport:editors.find(e=>e.kind==='viewport');}
  function targetViewport(){const target=materialViewport();return target?.isReady()?target:areas.editors().find(e=>e.kind==='viewport'&&e.isReady());}
  function brushEditor(){
    const editors=areas.editors();
    return editors.includes(preferredCanvas)&&preferredCanvas.getBrushSettings?preferredCanvas:editors.find(editor=>editor.getBrushSettings);
  }
  // Search can navigate to a tool, but must not perform an edit on a guessed selection.
  function guideCommands(){
    if(!project.document||hooks.busy())return [];
    const guides=[];
    function guide(name,keys,reason,invoke){
      guides.push({id:'guide/'+name,name,reason,search:name+' '+keys,invoke});
    }
    for(const name of ['自动展开','自动打包']){
      guide(name,name==='自动展开'?'UV unwrap':'UV pack islands','打开 UV 编辑器，再按 '+(name==='自动展开'?'U':'Ctrl P'),()=>areas.openEditor('uv'));
    }
    for(const [name,keys] of [['新建图像','new image'],['画笔','笔刷 brush']]){
      guide(name,keys,'切换至绘制工作区',()=>{switchWorkspace('drawing');if(areas.name==='drawing')areas.openEditor('image');});
    }
    if(areas.name!=='material')guide('添加黑色蒙版','black mask','切换至材质，选择目标图层',()=>switchWorkspace('material'));
    if(areas.name!=='modeling'){
      for(const [name,keys] of [['挤出面区域','extrude'],['边倒角','bevel'],['环切并滑移','loop cut']]){
        guide(name,keys,'切换至建模，选中物体后按 Tab',()=>switchWorkspace('modeling'));
      }
    }
    guide('二维材质绘制','paint uv texture 贴图绘制','并排打开当前材质',bridge.openTexturePaint);
    return guides;
  }
  return {project,areas,guideCommands,previewPending:()=>activePreview().pendingFrame(),
    layerPlacementView:()=>(preferredLayers??visibleEditors.find(editor=>editor.kind==='layers'))?.placementView,
    editorCommand(action,focused){
      const editor=areas.editorFor(focused)??areas.active;
      const handled=editor?.editCommand?.(action);
      if(handled!==undefined)return handled;
      if(editor?.kind==='imageLayers'&&action==='selectAll')return false;
      if(!['image','imageLayers','imageProperties'].includes(editor?.kind))return undefined;
      return imageEditor()?.editCommand?.(action);
    },
    imageCommand(action,focused){
      return focusedImageEditor(focused)?.[action]?.()??false;
    },
    travelHistory(direction){
      const editor=project.editorDomain==='image'&&imageEditor();
      if(editor?.travelHistory)return editor.travelHistory(direction);
      void project.travel(direction).catch(error=>hooks.error(error.message));
      return true;
    },
    materialSelectionChanged(){project.selectedLayer(hooks.layerId(),undefined,{force:true});},
    brushSettings:()=>brushEditor()?.getBrushSettings()||null,
    importToolSettings(tools){
      if(tools.brush)brushEditor()?.setBrushSettings?.(tools.brush);
      if(tools.display)materialViewport()?.setSceneSettings?.(tools.display);
    },
    maskTarget({openViewport=true,mode='mask'}={}){if(openViewport&&!materialViewport())areas.openEditor('viewport');materialViewport()?.setPaintMode(mode);project.setEditorDomain('material');},
    reproject(layerId){const target=targetViewport();if(!target)throw Error('请先打开三维视口');target.reproject(layerId);},
    openImage,
    drawingCopyAction(layer,target){
      const source=drawingCopySource(project,layer,target,$('layer-channel').value);
      const full=Object.keys(project.document.paint.imageDocuments??{}).length>=imageDocumentLimit;
      return {
        enabled:!!source&&!full,
        title:!source?'当前图层没有可复制的原图':full?'图像文档已达上限':
          (source.kind==='mask'?'复制蒙版原图':source.kind==='document'?'复制关联图像文档':'复制通道原图')+'，保留原材质',
        async run(){
          const doc=project.document;
          if(doc.source.material!==source.material)throw Error('材质已切换，请重新打开图层菜单');
          const {documentId,layerId,operations}=drawingCopyPlan(doc.paint,source);
          await project.commands(operations,project.origin());
          if(project.document?.id===doc.id&&project.document.paint.imageDocuments?.[documentId])
            openImage(documentId,layerId);
        }
      };
    },
    async followCli(target,current,automatic){
      if(!current()||!areas.switchWorkspace(target.area))return false;
      if(target.area==='animation'){
        if(hooks.film?.editingScene)hooks.film.toggle();
        return hooks.film?.active?'视频序列':false;
      }
      if(target.area==='modeling'){
        const view=areas.active?.kind==='viewport'?areas.active:areas.editors().find(e=>e.followObjects);
        return view?.followObjects(target.nodes,current);
      }
      if(target.area==='drawing'){
        const {documentId,layerId}=target;
        const image=project.document.paint.imageDocuments?.[documentId];
        const layer=image?.layers.find(l=>l.id===layerId);
        if(!image||!imageEditor()||layerId&&!layer)return false;
        project.selectImage({documentId,layerId:layerId??null,layerIds:layerId?[layerId]:[],target:'pixels'},
          undefined,{force:true,reveal:true});
        project.setEditorDomain('image');
        return image.name+(layer?' / '+layer.name:'');
      }
      const {slot,layerId}=target,doc=project.document;
      const stack=slot===doc.source.material?doc.paint:doc.paint.textureSets?.[slot];
      const layer=stack?.layers?.find(item=>item.id===layerId);
      if(!stack||layerId&&!layer)return false;
      if(!automatic){
        if(!this.revealMaterialLayer(slot,layerId))return false;
      }else{
        if(project.selectTextureSet(slot,layerId)===false)return false;
        if(layerId)project.selectLayer(layerId);
      }
      return slot+(layer?' / '+layer.name:'');
    },
    revealMaterialLayer(slot,id){
      if(!areas.switchWorkspace('material'))return false;
      areas.openEditor('properties',{placement:'sidebar'});
      const editor=areas.active?.revealMaterialLayer?areas.active:areas.editors().find(e=>e.revealMaterialLayer);
      if(!editor?.revealMaterialLayer(slot,id))return false;
      if(slot===project.document.source.material)project.selectLayer(id);
      return true;
    },
    observeMaterialFrame(receipt,update){
      const editor=visibleEditors.find(e=>e===preferredViewport&&e.isReady?.())??visibleEditors.find(e=>e.kind==='viewport'&&e.isReady());
      if(!editor){update('');return;}
      editor.viewport.observeMaterialFrame(receipt,update);
    },
    openMaterialPainting(){areas.openEditor('viewport');materialViewport()?.setPaintMode('paint');project.setEditorDomain('material');},
    async addImageAsset(asset){const origin=imageSelectionOrigin(project),item=project.document?.paint.assets?.[asset];if(!project.document?.paint.imageDocuments?.[origin.documentId])throw Error('请先新建或打开图像文档');if(!item)throw Error('图片素材不存在');await addImageAssetToDocument(project,origin,asset,item.name);},
    sync(){
      const doc=hooks.read();if(!doc)return;
      const opening=lastProject!==doc.id;
      if(opening||renderDocument(doc).source.material!==renderDocument(project.document)?.source.material){
        lastProject=doc.id;sharedPreview.clear();inspectionFrame=null;inspectionPreview.clear();mainDraft=false;
      }
      project.publish(doc);
      if(opening&&(areas.active?.kind==='image'||areas.name==='drawing'))project.setEditorDomain('image');
      project.selectedLayer(hooks.layerId());
      const t=hooks.resource();project.selectedResource(t?{library:t.library,id:t.id}:null);
      syncPreviews();areas.sync();
    },
    syncImageLayout(doc){
      project.publishImageLayout(doc);
      syncPreviews();
    },
    retainMaterialForRenderEdit(id,from,to){renderEdit={id,from,to};},
    materialDraftContext:()=>materialVisible?previewContext(inspection):null,
    acceptExternalDraft:operation=>project.acceptExternalDraft(operation),draftPreview:operation=>activePreview().update(operation),
    busyChanged(){
      for(const editor of areas.editors()){
        if(editor.busyChanged)editor.busyChanged();
        else if(['imageLayers','imageProperties','shader','layers'].includes(editor.kind))editor.sync?.();
      }
    },
    resourceChanged(options){if(applying)return;const t=hooks.resource();project.selectedResource(t?{library:t.library,id:t.id}:null,undefined,options);},
    preferencesChanged(){activePreview().preferencesChanged();for(const editor of areas.editors())editor.preferencesChanged?.();},
    imageActivate(){hooks.activateImage();syncWorkspaceButtons();},
    isEditing:()=>hooks.imageEditing()||areas.editors().some(editor=>editor.isEditing?.()),
    pendingPose:()=>areas.editors().some(editor=>editor.pendingPose?.()),
    strokeSaveStatus:()=>[materialStrokes.status(),...areas.editors().flatMap(editor=>editor.strokeSaveStatus?[editor.strokeSaveStatus()]:[])],
    async saveStrokes({retry}){
      if(materialStrokes.size&&!await (retry&&materialStrokes.status().failure?materialStrokes.retrySave():materialStrokes.flush()))
        return false;
      for(const editor of areas.editors()){
        const state=editor.strokeSaveStatus?.();
        if(state?.pending&&!await (retry&&state.failure?editor.retryStrokeSave():editor.flushStrokeSave()))return false;
      }
      return true;
    },
    deliveryViewport:()=>targetViewport()?.viewport,
    showRenderCamera:(camera,followProject=true)=>targetViewport()?.showRenderCamera(camera,followProject)??false,
    drawRenderRegion:camera=>targetViewport()?.drawRenderRegion(camera)??false,
    pickRenderFocus:(camera,bookmarkId)=>targetViewport()?.pickRenderFocus(camera,bookmarkId)??false,
    get workspace(){return areas.name;},
    legacyKeyboard:event=>!!event.target.closest('#uv-view,#uv-transform-options,#surface-tools,.tool-rail')&&!!areas.active?.legacy,
    dispose(){clearTimeout(releaseTimer);areas.dispose();materialStrokes.dispose();registry.dispose();sharedPreview.dispose();inspectionPreview.dispose();}
  };
}
