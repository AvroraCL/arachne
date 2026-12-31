import {createMeshRedo} from './mesh-redo.mjs';
import {modelRecoveryNotice} from './model-compatibility.mjs';
import {layerRail,libraryRail} from './property-rail.mjs';
import {openInlineForm} from './popup-position.mjs';
import {actionHints,modelAction} from './action-hints.mjs';
import {brushPalette} from './brush-palette.mjs';
import {adjustmentKeys,relativeMotion} from './adjustment-gesture.mjs';
import {readTextureCatalogue,renderDocument,textureModelKey} from './material-focus.mjs';
import {mountSurfaceTools} from './surface-editor.mjs';
import {retopoTool} from './retopology.mjs';
import {bindGesture} from './ui-gesture.mjs';
import {registerAnimation} from './animation-editor.mjs';
import {textureUsage,updateTextureUsage} from './texture-resources.mjs';
import {textureLayout} from './texture-layout.mjs';
import {materialPaintPlane,reduceMaterial} from './uv-selection-geometry.mjs';
import {createUVEditor} from './uv-editor.mjs';
import {pageDimensions} from './uv-page-navigation.mjs';
import {registerEditorCommands} from './editor-commands.mjs';
import {createSourceMaterialFields} from './object-property-editor.mjs';
import {shadingMenu} from './object-shading.mjs';
import {axisField,formatTransformField} from './workspace-range.mjs';
import {enableResourceGridKeys,enableResourceSearchKeys,revealSelectedResource,resourcePreview} from './paint-library-preview.mjs';
import {filterSearch,searchTerms} from './search-picker.mjs';
import {surfaceControls,selectionControls} from './area-paint-controls.mjs';
import {createDocumentEditor,createImagePanel} from './image-document-editors.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';
import {mountTextureSets,mountTextureLayerProperties} from './texture-set-editor.mjs';
import {createMaterialLayerEditor} from './material-layer-editor.mjs';
import {bindMaterialTile,syncFillAction} from './smart-material-placement.mjs';
import {paintChannels,channelSpecs} from './paint-channels.mjs';
import {renderChannel} from './paint-live-raster.mjs';
import {headerControls,libraryBrowseControls,chromeButton,chromeMenu,areaIcons,createContextActions,setShortcutHints} from './area-chrome.mjs';
import {projectionIsCurrent} from './paint-surface-state.mjs';
import {studio as studioSettings} from './studio-runtime.mjs';
import {resourceBudget} from './resource-budget.mjs';
import {createViewport} from './viewport3d.mjs';
import {workspaceViewportCache} from './viewport-model-loader.mjs';
import {modelPivotLabels,orientationOptions,orientationLabels} from './paint-model-transform.mjs';
import {createPaintModeling} from './paint-modeling.mjs';
import {createModelProportional} from './model-proportional.mjs';
import {createModelSnapping} from './model-snapping.mjs';
import {createObjectActions} from './model-object-actions.mjs';
import {createMeshSmoothingDialog} from './mesh-smoothing-dialog.mjs';
import {mountAgentExtension,activeExtension} from './extension-center.mjs';
import {modelTemplates} from './model-templates.mjs';
import {createWeldPanel} from './mesh-weld-panel.mjs';
import {createMeshInteraction} from './mesh-interactive.mjs';
import {createModifierStack} from './modifier-stack.mjs';
import {createMeshOperationDialog,meshLabels} from './mesh-operation-dialog.mjs';
import {createModelToolbar,createViewMarks,mountModelRail} from './viewport-model-toolbar.mjs';
import {createViewportMarquee} from './paint-model-marquee.mjs';
import {createViewportDisplayControls} from './viewport-display-controls.mjs';
import {createModelViewportSidebar} from './model-viewport-sidebar.mjs';
import {createViewportSidebar} from './viewport-sidebar.mjs';
import {bindViewportViewPie} from './viewport-view-pie.mjs';
import {transformPanel} from './last-transform.mjs';
import {paintObstruction} from './paint-obstruction.mjs';
import {createSurfaceTools} from './paint-tools.mjs';
import {createShaderEditor} from './paint-shader-editor.mjs';
import {createMaterialMapDialog} from './material-map-dialog.mjs';
import {defaultLibraryMaterial,defaultBrushGraph} from './paint-library.mjs';
import {createBrushBinding} from './paint-brush-binding.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {viewIcons} from './viewport-navigation-icons.mjs';
import {sameDeliveryCamera,activeRenderBookmark,bookmarkOpticsCommands,renderBookmarkCommands} from './paint-delivery-options.mjs';
import {navigateView,navigationCommand} from './viewport-navigation.mjs';
import {createViewportNavigation} from './viewport-navigation-bar.mjs';
import {createViewportProjectViews} from './viewport-project-views.mjs';
import {layerIsVisible,layerLockOwner,hasMaterialMask} from './paint-layer-tree.mjs';
import {workspaceIcons,optionIcons,channelMenuIcon} from './workspace-icons.mjs';
import {collectionSwitches,outlineCollectionSelection,outlineDropDestination,outlineSelectable,outlineSelectionReady,outlineAncestors,outlineBranches,outlineFoldLevel,outlineNameMatches,outlineRows,outlineStep} from './scene-outline.mjs';
import {createSceneContextMenu} from './scene-context-menu.mjs';
import {objectClickSelection} from './paint-object-selection.mjs';
import {createPersonalShelf} from './personal-library-client.mjs';
import {startAssetDrag,endAssetDrag,hasAssetDrag,readAssetDrag,assetDropHint,currentAssetDrag} from './paint-asset-drag.mjs';
import {createShaderTargets} from './shader-targets.mjs';
import {compositionKey} from './text-input.mjs';
import {canvasDragPan,canvasWheelFactor,zoomCanvasPose} from './uv-selection-geometry.mjs';
import {createRenderSettingsEditor} from './render-settings-editor.mjs';
import {createLiveView,detailProgressText,sampleMaterialFrame} from './paint-live-view.mjs';
import {materialImageSources} from './image-documents.mjs';
import {viewportSamplingDefaults} from './viewport-sampling.mjs';
import {cameraFrameSize,cameraGuideMode,cameraGuideSelect,cameraGuideIcon} from './render-camera-frame.mjs';
import {createCameraPicker,createResolutionPicker} from './camera-hud.mjs';
import {renderObjectVisible,renderVisibilityPatch} from './render-visibility.mjs';
import {createRenderRegionGesture} from './render-region-gesture.mjs';
import {createCameraFocusGesture} from './camera-focus-gesture.mjs';
import {renderOpticsDefaults} from './render-optics.mjs';
import {createRenderResultEditor} from './render-result-editor.mjs';
import {checkRenderLighting,presetRenderLights,renderLightingDefaults,renderLightingLimits,renderLightLimit,resolvedLightKind} from './render-lighting.mjs';
import {renderBookmarkLimit} from './paint-delivery-options.mjs';
import {normalizeSceneCollections,collectionObjectIds,collectionSubtreeIds,collectionEffectiveFlags,sceneRestrictionIndex} from './scene-collections.mjs';
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
function visible(control,on){control.hidden=!on;(control.closest('.custom-select')||control).hidden=!on;}
function button(text,action,title=text){const b=el('button','',text);b.type='button';b.title=title;b.onclick=action;return b;}
function choice(label,values,value,change){const s=el('select');s.setAttribute('aria-label',label);for(const [id,name] of values)s.append(new Option(name,id));s.value=value;s.onchange=()=>change(s.value);return s;}
function paintPlane(project,bridge){
  const layer=selectedLayer(project);
  return materialPaintPlane(bridge.propertyTarget(),layer,!!layer&&hasMaterialMask(layer));
}
function selectedLayer(project){return project.document?.paint.layers.find(l=>l.id===project.layerId);}
function operation(graph,origin,basePatch){
  if(origin?.target)return {op:'library',library:origin.target.library,id:origin.target.id,action:'update',patch:{graph}};
  const edit=basePatch?{op:'base',patch:basePatch}:{op:'shader',graph};
  return origin?.textureSet?{op:'textureSet',name:origin.textureSet,edit}:edit;
}
function getResource(project,state){const t=state.pin||project.resource;if(!t)return null;const entries=project.document?.paint[t.library],item=entries&&Object.hasOwn(entries,t.id)?entries[t.id]:null;return item?{...t,...item}:null;}
function syncInspectionControl(control,inspection,doc){
  control.hidden=!inspection;
  if(!inspection)return;
  control.textContent=inspection.kind==='mask'?'退出蒙版查看':'退出图层独显';
  control.title=doc?.paint.layers.find(layer=>layer.id===inspection.id)?.name||control.textContent;
}
function materialPreviewText(frame,inspection,preview,revision){
  const request=frame?.request,size=request?.size;
  const actual=size?`预览 ${size} × ${size}${request.cached?' 缓存':''}`:'等待实时预览';
  const pending=inspection&&(inspection.kind==='mask'?request?.inspectMask:request?.isolatedLayer)!==inspection.id;
  const label=pending?'正在准备临时预览…':request?.inspectMask?'蒙版 ':request?.isolatedLayer?'独显 ':'';
  const state=preview?.error||preview?.phase==='error'?'　更新失败':preview?.phase==='retrying'?'　正在重试…':preview?.phase==='refining'?'　'+detailProgressText(preview):
    request&&request.revision!==revision?'　上一修订':'';
  return (pending?label:label+actual)+state;
}

// Moving to another editor leaves DOM focus on the old canvas or object
// row. Never delete or duplicate that stale target. Explicit keyboard focus
// still works when the mouse is parked elsewhere.
function modelShortcutGuard(host,{signal,restoringFocus}={}){
  let left=false;
  host.addEventListener('focusin',()=>{if(!restoringFocus?.())left=false;},{signal});
  host.addEventListener('pointerleave',()=>{left=true;},{signal});
  return event=>{
    if(!left||event.altKey||event.target.closest('input,select,textarea,[contenteditable]'))return false;
    const key=event.key.toLowerCase();
    if(!['x','delete','backspace'].includes(key)&&!(event.shiftKey&&event.code==='KeyD'))return false;
    const hovered=document.querySelector('.editor-area:hover');
    if(!hovered||hovered.contains(event.target))return false;
    event.preventDefault();event.stopPropagation();
    return true;
  };
}

// Scoped controls let the existing surface painter serve independent editor instances.
export function registerAreaEditors(registry,bridge){
  const animation=registerAnimation(registry,bridge);
  for(const kind of ['composite','sequence'])registry.register(kind,ctx=>bridge.film.mount(ctx,kind));
  const viewportControllers=new Map();
  const viewportCache=workspaceViewportCache();
  registry.register('viewport',ctx=>{
    const {host,project,state,onChange}=ctx,lifecycle=new AbortController(),signal=lifecycle.signal;
    let mode=state.mode||'object',disposed=false,parked=false,shown=true,loading=null,projectId=null,modelSource=null,revision=-1,activeSlot=null,frame=null,modelState=null,lastScene=null,placement=null,lastPointer=null,layerGeneration=0,modeGeneration=0;
    let restrictionSource,restrictionRevision,restrictionLists;
    let rightGesture=null,suppressContextUntil=0;
    let picking=false,sampledBrush=null,pickerMessage='',navigating=false,wheelTimer=null,display,sidebar,textureMessage='';
    const projectViews=createViewportProjectViews(state,bridge.legacyCameraProject);
    let cameraFrame=false,returnCamera=null,renderPaused=false,projectCameraView=false,projectCameraKey='';
    let surfaceToRestore=null,cameraLocked=false,framePan=[0,0],frameZoom=1,frameAspect=null;
    function rememberView(){
      if(projectId&&view.dataset.state==='ready')projectViews.remember(projectId,{
        camera:viewport.readCamera(),cameraFrame,returnCamera,projectCameraView,renderPaused,
        surface:mode==='view'?viewport.pickedSurface():null
      });
    }
    const inModeling=()=>mode==='object'||mode==='edit';
    const toolbar=el('div','editor-toolbar'),view=el('div','editor-viewport'),axis=el('div','vp-axis'),status=el('output','editor-message editor-status-text');axis.dataset.axisSpace='blender';
    const stage=el('div','editor-viewport-stage'),frameCaption=el('span','camera-frame-caption');
    const cameraHud=el('div','camera-frame-hud');cameraHud.hidden=true;
    const cameraHudPrev=button('◀',()=>void cycleCamera(-1).catch(ctx.error),'上一个摄像机 · [');
    cameraHudPrev.className='camera-hud-step';cameraHudPrev.setAttribute('aria-label','上一个摄像机');
    const cameraHudPick=el('select','camera-hud-picker');
    const cameraHudNext=button('▶',()=>void cycleCamera(1).catch(ctx.error),'下一个摄像机 · ]');
    cameraHudNext.className='camera-hud-step';cameraHudNext.setAttribute('aria-label','下一个摄像机');
    const cameraHudLock=button('锁定跟随',()=>{cameraLocked=!cameraLocked;syncCameraFrame();},'拖动视口直接调整此相机视角');
    cameraHudLock.className='camera-hud-lock';
    const cameraHudGuide=cameraGuideSelect(project,'构图参考线',true);
    const cameraHudSize=button('',null);
    cameraHudSize.className='camera-hud-size';
    const cameraHudExit=button('✕',()=>toggleProjectFrame(),'退出相机视图 · 小键盘 0');
    cameraHudExit.className='camera-hud-exit';cameraHudExit.setAttribute('aria-label','退出相机视图');
    cameraHud.append(cameraHudPrev,cameraHudPick,cameraHudNext,el('span','camera-hud-sep'),cameraHudLock,cameraHudGuide,cameraHudSize,cameraHudExit);
    const syncCameraPicker=createCameraPicker(cameraHudPick,id=>activateCamera(id,{enterView:true,toggleIfActive:false}),ctx.error);
    enhanceSelectMenu(cameraHudGuide,{optionIcon:cameraGuideIcon});
    const cameraGuidesOverlay=el('div','camera-frame-guides');
    cameraGuidesOverlay.innerHTML='<svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none"><path vector-effect="non-scaling-stroke" fill="none"/></svg>';
    const guideLines=cameraGuidesOverlay.querySelector('path');
    cameraGuidesOverlay.setAttribute('aria-hidden','true');cameraGuidesOverlay.hidden=true;
    view.append(cameraGuidesOverlay);
    const recovery=el('div','viewport-recovery'),problem=el('span');
    recovery.hidden=true;problem.setAttribute('role','alert');
    const settings=button(studioSettings.locale==='en'?'Open Save & Recovery':'打开保存与恢复',()=>{
      document.dispatchEvent(new CustomEvent('arachne:model-recovery'));
    });
    recovery.append(problem,settings);
    stage.append(view,frameCaption,cameraHud,axis,recovery);frameCaption.hidden=true;
    const syncResolutionPicker=createResolutionPicker(cameraHudSize,bridge.renderSettings,signal);
    const controls=surfaceControls(view),elements=controls.elements;elements['brush-uv-radius'].closest('label').hidden=true;
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture']){
      view.addEventListener(type,event=>{
        if(!bridge.textureSetBrush?.pointer(event,view,viewport))return;
        event.preventDefault();event.stopImmediatePropagation();
      },{capture:true,signal});
    }
    view.addEventListener('pointermove',event=>{
      if(event.target.tagName==='CANVAS'){
        lastPointer={clientX:event.clientX,clientY:event.clientY};
        if((mode==='object'||mode==='view')&&!navigating&&!modeler.isDragging()&&!marquee.isDragging()&&!painter.isEditing())
          viewport.hoverSceneHelper(event);
      }
    },{signal});
    view.addEventListener('pointerleave',()=>{lastPointer=null;viewport.hoverSceneHelper(null);},{signal});
    assetDropHint(view,signal,event=>{
      if(!hasAssetDrag(event.dataTransfer))return;
      const drag=currentAssetDrag(),doc=project.document;
      if(!doc||drag&&(doc.id!==drag.projectId||doc.revision!==drag.revision))
        return {valid:false,message:'工程已变化，请重新拖动'};
      if(modeler.isDragging()||painter.isEditing()||bridge.busy())return {valid:false,message:'请先结束当前操作'};
      const hit=viewport.pickTargetUV(event.clientX,event.clientY,true);
      if(!hit)return {valid:false,message:'请移到模型表面'};
      const slot=blockedSlot(doc,hit);
      return slot?{valid:false,message:'请先选择纹理集 '+slot}:{valid:true,message:'松开以放置贴花'};
    });
    function blockedSlot(doc,hit){
      if(!hit.sourceMaterial)return doc.pendingTextureSet?doc.primaryMaterial:null;
      const original=doc.pendingTextureSet&&hit.sourceMaterial===doc.source.material;
      return (doc.textureSetName&&!original)||Object.hasOwn(doc.paint.textureSets??{},hit.sourceMaterial)?hit.sourceMaterial:null;
    }
    view.addEventListener('drop',event=>{
      if(!hasAssetDrag(event.dataTransfer))return;event.preventDefault();
      const dragged=readAssetDrag(event.dataTransfer,project.document);if(!dragged){ctx.error(Error('素材所属工程或修订已变化，请重新拖动'));return;}
      if(modeler.isDragging()||painter.isEditing()||bridge.busy()){ctx.error(Error('请先结束当前操作'));return;}
      const hit=viewport.pickTargetUV(event.clientX,event.clientY,true);if(!hit){ctx.error(Error('请把贴花放在目标材质的可见表面'));return;}
      const slot=blockedSlot(project.document,hit);
      if(slot){ctx.error(Error('请先在纹理集中选择「'+slot+'」'));return;}
      const origin=project.origin(),selected=project.layerId,name=project.document.paint.assets[dragged.id].name,projector=painter.projectorAt(hit);setMode('view');
      if(hit.sourceMaterial){
        void bridge.placeSourceMark(origin,hit.sourceMaterial,dragged.id,projector).catch(ctx.error);return;
      }
      void bridge.validateSurface(hit,origin).then(()=>project.commands([{op:'add',kind:'decal',patch:{image:dragged.id,name,projector}}],origin)).then(doc=>{
        const added=doc.paint.layers.at(-1);if(!disposed&&project.document?.id===origin.id&&project.layerId===selected&&project.document.paint.layers.some(l=>l.id===added?.id))project.selectLayer(added.id);
      }).catch(ctx.error);
    },{signal});
    const modes=choice('交互模式',[['object','物体模式'],['edit','编辑模式'],['sculpt','雕刻模式'],['retopo','重拓扑'],['paint','材质绘制'],['mask','蒙版绘制'],['fill','蒙版填充'],['place','贴花放置'],['view','查看']],mode,next=>void chooseMode(next));
    const elementModes=[['vertex','顶点','1'],['edge','边','2'],['face','面','3']];
    let selectedElement=state.element||'vertex';
    const component=el('div','mesh-element-modes');
    component.setAttribute('role','group');
    component.setAttribute('aria-label','选择类型');
    function chooseElement(value,event){
      if(mode!=='edit'||view.dataset.state!=='ready'||modeler.isDragging())return;
      const previous=selectedElement;
      modeler.setElement(value,event?.shiftKey,event?.ctrlKey||event?.metaKey);
      if(selectedElement!==previous)onChange();
    }
    for(const [value,label,key] of elementModes){
      const control=button('',event=>{
        chooseElement(value,event);
        view.querySelector('canvas')?.focus({preventScroll:true});
      },'选择'+label+' '+key+'　Shift 多选模式　Ctrl 扩展或收缩');
      chromeButton(control,value+'Select','选择'+label);
      control.dataset.element=value;
      control.setAttribute('aria-keyshortcuts',key);
      control.setAttribute('aria-pressed',String(value===selectedElement));
      control.disabled=true;
      component.append(control);
    }
    function resetNumeric(){for(const i of axes){formatTransformField(i,tool.value,['glb','gltf'].includes(project.document?.source.format)?' m':'');i.value=tool.value==='scale'?'1':'0';}}
    let viewportTool=state.viewportTool||'select',boxOperation=state.boxOperation||'replace',railHidden=false;
    const isTransformTool=value=>['translate','rotate','scale'].includes(value);
    let toolOverlays=true,transformHandles=true;
    const selectionInfo=el('span','model-selection-readout');
    const meshFeedback=el('output','mesh-feedback editor-status-text');meshFeedback.hidden=true;
    let meshAction='';
    const shortcutHints=el('span','editor-shortcut-hints');shortcutHints.setAttribute('aria-hidden','true');
    const modelTools=createModelToolbar(activateTool,operation=>{
      boxOperation=operation;syncToolUI();view.querySelector('canvas')?.focus({preventScroll:true});onChange();
    },type=>{
      if(!inModeling()||mode!=='edit'||bridge.busy()||modeler.isDragging())return;
      if(type==='extrude'&&selectedElement==='edge'){void startMesh(type).catch(ctx.error);return;}
      const op=modeler.meshOperation(type);
      if(type==='loop'||type==='bevel'||op&&type!=='weld'){void startMesh(type);return;}
      if(op){void openMesh(op).catch(ctx.error);return;}
      const targetElement={extrude:'face',inset:'face',bevel:'edge',loop:'edge',weld:'vertex'}[type];
      const elementLabel={face:'面',edge:'边',vertex:'点'}[targetElement];
      const actionLabel={extrude:'挤出 (E)',inset:'内插 (I)',bevel:'倒角 (Ctrl+B)',loop:'环切 (Ctrl+R)',weld:'合并顶点'}[type];
      if(targetElement&&selectedElement!==targetElement)chooseElement(targetElement);
      status.textContent=`已切到${elementLabel}选择：选中${elementLabel}后即可${actionLabel}`;
      view.querySelector('canvas')?.focus({preventScroll:true});
    });
    const modelRail=mountModelRail(stage,modelTools.rail,state.modelRailLayout,signal,onChange);
    stage.append(selectionInfo);
    function syncToolUI(){
      const modeling=inModeling(),ready=view.dataset.state==='ready';
      stage.toggleAttribute('data-model-tools',modeling&&ready&&!railHidden);
      modelTools.rail.hidden=!modeling||!ready||railHidden;
      numeric.hidden=!modeling||!ready;
      modelTools.options.hidden=!modeling||viewportTool!=='select';
      view.dataset.modelTool=modeling?viewportTool:'';
      const statusTool=modeling&&viewportTool!=='select'?viewportTool:mode;
      if(ctx.root.dataset.statusTool!==statusTool)ctx.root.dataset.statusTool=statusTool;
      numeric.toggleAttribute('data-selection-tool',modeling&&!isTransformTool(viewportTool));
      markOptions.hidden=!modeling||!['annotate','measure'].includes(viewportTool);
      clearMarks.textContent=viewportTool==='measure'?'清除测量':'清除标注';
      cursorOptions.hidden=!modeling||viewportTool!=='cursor';
      selectionInfo.hidden=!modeling||!ready||!modelState?.selectedIds.length;
      if(!selectionInfo.hidden){
        const name=modelState.sceneItems.find(o=>o.id===modelState.activeId)?.label;
        selectionInfo.textContent='('+modelState.selectedIds.length+') 场景集合'+(name?' | '+(project.document?.paint.objectNames?.[name]||name):'');
      }
      modelTools.sync(viewportTool,boxOperation,ready&&!modelState?.dragging,{
        visible:modeling&&mode==='edit',
        available:type=>!bridge.busy()&&(type==='extrude'&&selectedElement==='edge'?!!modelState?.elementCount:type==='loop'?modelState?.topologyState==='ready':!!modeler?.meshToolAvailable?.(type))
      });
      sidebar?.refresh();
      const toolWrap=tool?.closest('.custom-select');
      if(toolWrap){
        const inactive=modeling&&!isTransformTool(viewportTool);
        toolWrap.toggleAttribute('data-tool-inactive',inactive);
        tool.title=inactive?'默认变换工具 · 当前为'+({select:'框选',cursor:'游标',annotate:'标注',measure:'测量'}[viewportTool]||'其他')+'工具，点击可切回变换':'变换工具 · G / R / S';
        syncSelectMenu(tool);
      }
      syncActionHints();
    }
    function syncActionHints(){
      const action=meshAction||(rightGesture?.kind==='brush'?'adjust':picking?'sample':
        inModeling()?marquee.kind()==='circle'?'circleSelect':marquee.kind()==='lasso'?'lassoSelect':modelAction(mode,modelState,marquee.isArmed()):mode);
      if(ctx.root.dataset.statusAction===action)return;
      ctx.root.dataset.statusAction=action;
      setShortcutHints(shortcutHints,actionHints(action));
    }
    function syncHandles(){
      modeler.setDisplayHelpers({overlays:toolOverlays,transform:transformHandles&&isTransformTool(viewportTool),wire:display?.mode==='wire'});
    }
    function activateTool(value,focusViewport=true){
      if(!inModeling()||modeler.isDragging()||marquee.isDragging())return;
      marquee.cancel();marks.cancel();viewportTool=value;
      if(isTransformTool(value)){
        tool.value=value;syncSelectMenu(tool);modeler.setTool(value);resetNumeric();
      }
      syncHandles();syncToolUI();syncViewportSceneHelpers();
      if(focusViewport)view.querySelector('canvas')?.focus({preventScroll:true});
      onChange();
    }
    const tool=choice('变换工具',[['translate','移动'],['rotate','旋转'],['scale','缩放']],state.tool||'translate',value=>activateTool(value,false));
    for(const option of tool.options)option.dataset.shortcut={translate:'G',rotate:'R',scale:'S'}[option.value];
    function setOrientation(value){
      const ok=modeler.setOrientation(value);
      orientation.value=modelState?.orientation||'global';syncSelectMenu(orientation);
      if(!ok){status.textContent='请先选择物体或网格元素';sidebar?.sync();return;}
      resetNumeric();sidebar?.sync();onChange();
    }
    const orientation=choice('变换坐标系',orientationOptions,Object.hasOwn(orientationLabels,state.orientation)?state.orientation:'global',setOrientation);
    const transformPivot=choice('变换枢轴',Object.entries(modelPivotLabels),Object.hasOwn(modelPivotLabels,state.pivot)?state.pivot:'median',value=>{
      if(!modeler.setPivot(value)){transformPivot.value=modelState?.pivotMode||'median';syncSelectMenu(transformPivot);return;}
      resetNumeric();syncSceneCursor();onChange();
    });
    const cursorMenu=createContextActions('三维游标',ctx.error);
    const selectionMenu=createContextActions('建模选择',ctx.error,'model-command-list');
    let selectionShape='box',holdTimer,held=false;
    const shapeTools=[['box','框选','boxTool','B'],['circle','圆形刷选','circle','C'],['lasso','套索选择','lasso','']];
    const selectTool=modelTools.rail.querySelector('[data-value=select]');
    const shapeMenu=createContextActions('选择工具',ctx.error);
    function openShapes(e){
      e.preventDefault();clearTimeout(holdTimer);
      const rect=selectTool.getBoundingClientRect();
      shapeMenu.open({clientX:rect.right,clientY:rect.top},null,shapeTools.map(([kind,label,icon,shortcut])=>({
        label,icon,shortcut,checked:kind===selectionShape,run:()=>{
          selectionShape=kind;selectTool.dataset.label=label;selectTool.innerHTML=workspaceIcons[icon];
          selectTool.setAttribute('aria-label',label+'工具');selectTool.title=label+'工具（长按切换）';
          activateTool('select');
        }
      })));
    }
    selectTool.title='框选工具（长按切换）';
    selectTool.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();if(!e.target.matches(':active')&&!shapeMenu.isOpen()&&!e.buttons)openShapes(e);},{signal});
    selectTool.addEventListener('pointerup',e=>{if(e.button===2)openShapes(e);},{signal});
    selectTool.addEventListener('pointerdown',e=>{
      held=false;
      if(e.button===0)holdTimer=setTimeout(()=>{held=true;openShapes(e);},330);
    },{signal});
    selectTool.addEventListener('click',e=>{
      if(!held||!e.detail)return;
      held=false;e.stopImmediatePropagation();
      // Some browsers dismiss an auto popover on the release of the original press.
      if(!shapeMenu.isOpen())openShapes(e);
    },{capture:true,signal});
    for(const type of ['pointerleave','pointerup','pointercancel'])selectTool.addEventListener(type,()=>clearTimeout(holdTimer),{signal});
    signal.addEventListener('abort',()=>{clearTimeout(holdTimer);shapeMenu.dispose();},{once:true});
    const viewportMenu=createContextActions('视口操作',ctx.error);
    const variants={
      extrude:[['挤出面区域',{method:'region'}],['沿各顶点法线挤出',{method:'normals'}],['逐面挤出',{method:'individual'}]],
      inset:[['区域内插',{}],['逐面内插',{individual:true}],['向外内插',{outset:true}]],
      bevel:[['边倒角',{}],['顶点倒角',null]]
    };
    for(const button of modelTools.rail.querySelectorAll('[data-mesh-tool]')){
      const type=button.dataset.meshTool;
      if(!variants[type])continue;
      button.classList.add('has-variants');button.setAttribute('aria-haspopup','menu');
      let longPress=false,timer;
      function openVariants(){
        clearTimeout(timer);
        const r=button.getBoundingClientRect();
        viewportMenu.open({clientX:r.right,clientY:r.top},null,variants[type].map(([label,options])=>({
          label,icon:type,run:()=>{
            if(!options){
              const op=modeler.meshOperation('vertexBevel');
              if(op)return openMesh(op);
              chooseElement('vertex');status.textContent='请先选择需要倒角的顶点';return;
            }
            if(type!=='bevel'&&selectedElement!=='face')chooseElement('face');
            meshHooks.focus();return startMesh(type,options);
          }
        })));
      }
      button.addEventListener('pointerdown',e=>{
        longPress=false;
        if(e.button===0)timer=setTimeout(()=>{longPress=true;openVariants();},330);
      },{signal});
      for(const name of ['pointerleave','pointerup','pointercancel'])button.addEventListener(name,()=>clearTimeout(timer),{signal});
      signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
      button.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();openVariants();},{signal});
      button.addEventListener('click',e=>{
        if(!longPress||!e.detail)return;
        longPress=false;e.stopImmediatePropagation();if(!viewportMenu.isOpen())openVariants();
      },{capture:true,signal});
    }
    const meshMenu=createContextActions('建模操作',ctx.error,'model-command-list');
    const viewMenu=createContextActions('视图',ctx.error,'model-command-list');
    const addMenu=createContextActions('添加',ctx.error,'model-command-list');
    function commandHeading(label,menu,items){
      const trigger=button(label,()=>{
        const rect=trigger.getBoundingClientRect();
        menu.open({clientX:rect.left,clientY:rect.bottom},null,items());
      });
      menu.bindTrigger(trigger);
      return trigger;
    }
    function viewItems(){
      const doc=project.document,list=doc?.paint.renderBookmarks||[],mainCam=doc?.paint.renderCamera;
      const activeBm=activeRenderBookmark(doc?.paint);
      const selCam=project.sceneElement?.kind==='camera'?project.sceneElement.id:null;
      const cameraChildren=[
        {label:cameraFrame?'退出相机视图':'进入活动相机视图',icon:'renderCamera',shortcut:'小键盘 0',enabled:!frameButton.disabled,run:()=>toggleProjectFrame()},
        {label:'将所选相机设为活动摄像机',icon:'renderCamera',shortcut:'Ctrl+0',enabled:!!selCam&&!bridge.busy(),run:()=>activateCamera(selCam,{enterView:true,toggleIfActive:false})},
        {label:'将活动摄像机对齐到当前视角',icon:'focus',shortcut:'Ctrl+Alt+0',enabled:view.dataset.state==='ready'&&!bridge.busy(),run:()=>alignActiveCameraToView()}
      ];
      if(list.length||(mainCam&&!activeBm)){
        cameraChildren.push(null);
        if(mainCam&&!activeBm){
          cameraChildren.push({label:'摄像机（当前活动）',icon:'renderCamera',run:()=>activateCamera('main',{enterView:true,toggleIfActive:false})});
        }
        for(const entry of list){
          cameraChildren.push({
            label:entry.name+(activeBm?.id===entry.id?'（活动）':''),
            icon:'renderCamera',
            run:()=>activateCamera(entry.id,{enterView:true,toggleIfActive:false})
          });
        }
      }
      return [
        {label:'适应整个模型',icon:'fit',run:()=>navigate('fit')},
        {label:'聚焦所选',icon:'focus',shortcut:'.',enabled:!!modelState?.hasTransformTarget,run:()=>navigate('focus')},null,
        {label:'前视图',icon:'axes',run:()=>navigate('front')},{label:'右视图',icon:'axes',run:()=>navigate('right')},{label:'顶视图',icon:'axes',run:()=>navigate('top')},null,
        {label:'透视／正交',icon:'world',run:()=>navigate('projection')},
        {label:'摄像机',icon:'renderCamera',children:cameraChildren},null,
        {label:sidebar?.isOpen()?'隐藏侧边栏':'显示侧边栏',icon:'axes',shortcut:'N',run:()=>sidebar?.toggle()}
      ];
    }
    const viewButton=commandHeading('视图',viewMenu,viewItems);
    const surfaceMenu=ctx.workspaceName==='material'?createContextActions('表面工具',ctx.error):null;
    let surfaceTools=null;
    viewButton.title='视图 · 按数字 1 左侧的键打开视角轮盘';
    function canAddPrimitive(){
      const doc=project.document;
      return inModeling()&&doc?.source.format==='glb'&&!doc.source.preservedSurface&&view.dataset.state==='ready'&&
        !modelState?.dragging&&(mode==='object'||Number.isInteger(modelState?.activeId)&&modelState.activeId>=0);
    }
    async function addPrimitive(shape){
      await weld.finish();
      const origin=project.origin(),position=project.document.paint.sceneCursor??[0,0,0];
      const node=mode==='edit'?modelState.activeId:null;
      return bridge.editMesh(origin,{operation:{type:'addPrimitive',shape,position,node}},doc=>{
        if(project.document?.id!==origin.id)return;
        modeler.reselectMesh(doc);
        view.querySelector('canvas')?.focus({preventScroll:true});
      });
    }
    const blenderLightTemplates=[
      {kind:'point',label:'点光',icon:'lightPoint',width:.14,height:.14,intensity:4.5,color:'#fffaf2'},
      {kind:'sun',label:'日光',icon:'lightSun',width:.45,height:.45,intensity:5.5,color:'#fff4de',position:[3.2,-2.4,4.8]},
      {kind:'spot',label:'聚光',icon:'lightSpot',width:.35,height:.35,intensity:3.8,color:'#ffffff',position:[1.2,-2.2,2.8]},
      {kind:'area',label:'面光',icon:'lightArea',width:1.6,height:1.2,intensity:1.8,color:'#ffffff'}
    ];
    async function addSceneLight(spec){
      const origin=project.origin();if(!origin||bridge.busy())return;
      const current=project.document?.paint.renderLighting||renderLightingDefaults;
      const base=current.preset==='custom'?[...(current.lights||[])]:(current.preset!=='source'?presetRenderLights(current.preset):[]);
      if(base.length>=renderLightLimit)throw Error('最多可添加 '+renderLightLimit+' 盏灯光');
      const taken=new Set(base.map(l=>l.name));
      let n=1;while(taken.has(spec.label+' '+n))n++;
      const name=spec.label+' '+n;
      const cursor=project.document?.paint.sceneCursor;
      const fallbackPos=[[1.8,-1.6,2.2],[-1.9,-1.2,1.5],[-.8,2.0,2.0],[2.2,1.4,1.8],[-2.2,1.6,2.4],[0,-2.4,2.6],[1.6,2.2,1.4],[-1.4,-2.2,2.4]];
      let position=spec.position?[...spec.position]:[...fallbackPos[base.length%fallbackPos.length]];
      if(Array.isArray(cursor)&&Math.hypot(...cursor)>=.1){
        position=cursor.map(v=>Math.max(-12,Math.min(12,Number(v.toFixed(3)))));
      }
      const nextLight={id:crypto.randomUUID(),name,kind:spec.kind,enabled:true,color:spec.color,position,intensity:spec.intensity,width:spec.width,height:spec.height,
        ...(spec.kind==='spot'?{spotAngle:45,spotBlend:.15}:{})};
      const lighting={...current,preset:'custom',lights:[...base,nextLight]};
      await project.commands([{op:'renderLighting',lighting}],origin);
      project.selectSceneElement?.({kind:'light',id:nextLight.id},'add');
      status.textContent='已添加'+name+'（共 '+lighting.lights.length+' 盏），已在三维视口与属性面板选中';
    }
    async function applyLightPreset(preset,label){
      const origin=project.origin();if(!origin||bridge.busy())return;
      const current=project.document?.paint.renderLighting||renderLightingDefaults;
      await project.commands([{op:'renderLighting',lighting:{...current,preset,lights:undefined}}],origin);
      status.textContent='已切换布光为「'+label+'」';
    }
    async function addOrUpdateCamera(asBookmark=false){
      const origin=project.origin();if(!origin||bridge.busy())return;
      const camera=viewport.readCamera();if(!camera)return;
      if(asBookmark){
        const existing=project.document?.paint.renderBookmarks||[];
        if(existing.length>=renderBookmarkLimit)throw Error('最多可保存 '+renderBookmarkLimit+' 个机位');
        const taken=new Set(existing.map(b=>b.name));
        let n=1;while(taken.has('相机 '+n))n++;
        const name='相机 '+n,id=crypto.randomUUID();
        await project.commands([{op:'renderBookmark',action:'add',id,patch:{name,camera}}],origin);
        project.selectSceneElement?.({kind:'camera',id},'add');
        status.textContent='已新建机位「'+name+'」· 可在三维视口与属性面板调整';
      }else{
        const had=!!project.document?.paint.renderCamera;
        await project.commands([{op:'renderCamera',camera}],origin);
        project.selectSceneElement?.({kind:'camera',id:'main'},'add');
        status.textContent=had?'已更新主摄像机到当前视角，按小键盘 0 切换':'已创建摄像机，按小键盘 0 进入相机视图';
      }
    }
    const addItems=()=>{
      const hasCam=!!project.document?.paint.renderCamera;
      const currentLights=project.document?.paint.renderLighting?.preset==='custom'?(project.document.paint.renderLighting.lights||[]).length:0;
      const canAddLight=!!project.document&&!bridge.busy()&&currentLights<renderLightLimit;
      const bookmarkCount=project.document?.paint.renderBookmarks?.length||0;
      return [
        {label:'网格',icon:'object',children:Object.entries(modelTemplates).map(([shape,label])=>({
          label,icon:shape==='cube'?'object':shape,
          enabled:canAddPrimitive()&&!bridge.busy(),
          run:()=>addPrimitive(shape)
        }))},
        {label:'曲线放样',icon:'loft',enabled:canAddPrimitive()&&!bridge.busy()&&mode==='object',
          run:()=>openMesh({type:'loft',position:project.document.paint.sceneCursor??[0,0,0]})},
        {label:'灯光',icon:'lightSun',children:[
          ...blenderLightTemplates.map(spec=>({
            label:spec.label,icon:spec.icon,enabled:canAddLight,
            run:()=>addSceneLight(spec)
          })),null,
          {label:'摄影棚三点布光',icon:'lightArea',enabled:!!project.document&&!bridge.busy(),run:()=>applyLightPreset('studio','摄影棚')},
          {label:'柔光箱布光',icon:'lightArea',enabled:!!project.document&&!bridge.busy(),run:()=>applyLightPreset('soft','柔光')},
          {label:'日光环境',icon:'lightSun',enabled:!!project.document&&!bridge.busy(),run:()=>applyLightPreset('daylight','日光')}
        ]},
        {label:'摄像机',icon:'renderCamera',children:[
          {label:hasCam?'更新主摄像机到当前视角':'摄像机（当前视角）',icon:'renderCamera',enabled:!!project.document&&!bridge.busy(),run:()=>addOrUpdateCamera(false)},
          {label:'添加新机位（多相机）',icon:'plus',enabled:!!project.document&&!bridge.busy()&&bookmarkCount<renderBookmarkLimit,run:()=>addOrUpdateCamera(true)},null,
          {label:cameraFrame?'退出相机视图':'进入相机视图',icon:'renderCamera',shortcut:'小键盘 0',enabled:!frameButton.disabled,run:()=>toggleProjectFrame()}
        ]},null,
        {label:'材质绘制层',icon:'layers',enabled:!createPaintLayer.disabled&&!bridge.busy(),run:addPaintLayer},
        {label:'参数化图形',icon:'marking',enabled:!!project.document&&!bridge.busy(),
          run:()=>bridge.openMarking({slot:project.textureSelection?.name})}
      ];
    };
    const addButton=commandHeading('添加',addMenu,addItems);
    addButton.title='添加网格、灯光与摄像机 · Shift A';addButton.setAttribute('aria-keyshortcuts','Shift+A');
    function openAdd(at){
      if(!inModeling()||addButton.disabled||bridge.busy())return false;
      const anchor=addButton.getBoundingClientRect();
      addMenu.open(at??{clientX:anchor.left,clientY:anchor.bottom},null,addItems());
      return true;
    }
    let previewingMesh=false;
    const meshHooks={materials:()=>[...new Set(modeler.viewportRows().flatMap(item=>item.materials))],
      request:(origin,body)=>bridge.editMesh(origin,body,doc=>{
        if(body.operation&&!body.preview)remember(body.operation,doc);
        if(body.operation?.type==='loop'&&mode==='edit')chooseElement('edge');
        modeler.reselectMesh(doc);
      }),
      preview:(op,parts)=>{
        const clear=modeler.previewMesh(op,parts);
        previewingMesh=true;syncRenderPreview();
        return Object.assign(()=>{clear();previewingMesh=false;syncRenderPreview();},{update:clear.update});
      },
      focus:()=>view.querySelector('canvas')?.focus({preventScroll:true})};
    const meshDialog=createMeshOperationDialog(meshHooks);
    const modifierStack=createModifierStack({...meshHooks,signal,origin:project.origin,
      edit:(context,items,index)=>meshDialog.open(null,context,items,index)});
    let previousMesh;
    function remember(op,result){
      previousMesh=null;
      if(!['extrude','inset','bevel'].includes(op.type))return;
      const fields=['type','mm','axis','method','individual','depth','outset','segments','profile','clampOverlap'];
      previousMesh={id:result.id,options:Object.fromEntries(fields.filter(k=>op[k]!=null).map(k=>[k,op[k]]))};
    }
    async function repeatMesh(){
      const previous=previousMesh;
      await weld.finish();
      const origin=project.origin();
      if(!previous||previous.id!==origin?.id||bridge.busy()||disposed||mode!=='edit')return;
      const seed=modeler.meshOperation(previous.options.type,true);
      if(!seed){status.textContent='请选择适合'+meshLabels[previous.options.type]+'的网格元素';return;}
      const operation={...seed,...previous.options};
      const result=await meshHooks.request(origin,{operation});
      if(!disposed)redoPanel.show(operation,result);
    }
    const redoPanel=createMeshRedo(stage,signal,{...meshHooks,origin:project.origin},adjustLast);
    const meshGesture=createMeshInteraction({...meshHooks,onApplied:redoPanel.show,tools:ctx.tools,view,origin:project.origin,
      hoverEdge:event=>modeler.hoverEdge(event),frame:op=>modeler.gestureFrame(op),
      onAction(action){if(action!==meshAction){meshAction=action;syncActionHints();}},
      feedback:meshFeedback});
    async function startMesh(type,options){
      await weld.finish();
      if(disposed||bridge.busy()||mode!=='edit')return;
      if(type==='extrude'&&selectedElement==='edge')return objectActions.extrudeEdge().run();
      const op=modeler.meshOperation(type,true);
      if(type!=='loop'&&!op){
        status.textContent=type==='bevel'?'请先选择边、面或相连的顶点':'请先选择要编辑的面';
        return;
      }
      redoPanel.close();lastPanel.close();meshGesture.start(type,options?{...op,...options}:op,lastPointer);
    }
    stage.addEventListener('pointerdown',event=>{
      if(mode!=='edit'||event.button!==0||!event.altKey||!event.target.matches('canvas')||bridge.busy())return;
      if(meshGesture.active()||!modeler.pickLoop(event))return;
      event.stopImmediatePropagation();event.preventDefault();
      event.target.focus({preventScroll:true});
    },{capture:true,signal});
    const weld=createWeldPanel(stage,{origin:project.origin,preview:(op,parts)=>modeler.previewMesh(op,parts),
      request:(origin,body,ack)=>bridge.editMesh(origin,body,doc=>{ack(doc);modeler.reselectMesh(doc);}),
      undo:direction=>project.travel(direction).catch(ctx.error)});
    const lastPanel=transformPanel(stage,signal,()=>meshHooks.focus());
    function adjustLast(){
      const operation=!project.sceneElement&&modeler.editableTransform();
      if(operation){redoPanel.close();lastPanel.open(operation);}
      else if(redoPanel.expand())return;
      else void openMesh(null);
    }
    const openMesh=async op=>{
      await weld.finish();
      if(op?.type==='weld'){
        if(selectedElement!=='vertex')chooseElement('vertex');
        weld.open(op);
      }
      else await meshDialog.open(op,project.origin(),modelState?.sceneItems??[]);
    };
    const smoothing=createMeshSmoothingDialog({smooth:options=>modeler.smooth(options),
      focus:()=>view.querySelector('canvas')?.focus({preventScroll:true})});
    function meshActions(types){
      return types.map(type=>{
        const op=modeler.meshOperation(type);
        return {icon:['geometryNodes','curveDeform','decimate','shrinkwrap'].includes(type)?'smooth':['autoBevel','vertexBevel'].includes(type)?'bevel':type==='gridFill'?'meshObject':['solidify','voxel','autoQuad','quadPatch','subdivide','weightedNormals','setNormals'].includes(type)?'smooth':['union','intersection'].includes(type)?'difference':type==='weld'?'vertex':type==='mirror'?'mirrorView':type,label:meshLabels[type],enabled:!!op,
          shortcut:{extrude:'E',inset:'I',bevel:'Ctrl B',vertexBevel:'Ctrl Shift B',loop:'Ctrl R',weld:'M'}[type],run:()=>openMesh(op)};
      });
    }
    function revealAction(){
      return {label:'显示隐藏的物体',icon:'eye',shortcut:'Alt H',
        enabled:!!modelState&&[...modelState.visibility.values()].includes('hidden'),run:()=>modeler.revealHidden()};
    }
    function deletionAction(ids,kind,onlyFaces=false){
      const objects=!!ids||mode==='object',count=ids?.length??(objects?modelState?.selectedIds.length:modelState?.elementCount);
      const label=objects?'物体':elementModes.find(([key])=>key===(kind??selectedElement))[1];
      const origin=project.origin(),binding=modelState?.binding,key=modelState?.selectionKey,initialMode=mode,element=selectedElement;
      const enabled=!!count&&!!origin&&inModeling()&&!!modelState&&!bridge.busy()&&!modelState.dragging&&view.dataset.state==='ready'&&
        project.document?.source.format==='glb'&&!project.document.source.preservedSurface&&(ids||!project.sceneElement);
      return {label:onlyFaces?'仅面（保留边）':kind?label:'删除所选'+label,icon:'trash',shortcut:kind?'':'Delete',enabled:!!enabled,count,run:async()=>{
        await weld.finish();
        if(!enabled||disposed||bridge.busy()||view.dataset.state!=='ready'||binding!==modelState.binding||
           origin?.id!==project.document?.id||origin.revision!==project.document.revision||
           (mode!==initialMode||!ids&&(key!==modelState.selectionKey||project.sceneElement||element!==selectedElement)))throw Error('删除目标已变化，请重新选择');
        const operation=modeler.deletion(ids,kind);
        if(operation&&onlyFaces)operation.keepEdges=true;
        if(!operation&&!objects&&modelState.selectedIds.length>1)throw Error('请在单个物体上选择要删除的元素');
        if(!operation)throw Error('请先选择可编辑的'+label);
        await bridge.editMesh(origin,{operation},doc=>{
          if(project.document?.id!==origin.id)return;
          if(doc.meshSelection.deleted&&mode==='edit')setMode('object');
          modeler.reselectMesh(doc);
          view.querySelector('canvas')?.focus({preventScroll:true});
        });
      }};
    }
    function requestDeletion(ids,at){
      const action=deletionAction(ids);
      if(!action.enabled)return;
      const editing=mode==='edit'&&!ids;
      if(editing&&!at&&modelState.elements.length>1)at=lastPointer??view.getBoundingClientRect();
      if(at){
        const items=editing?[...elementModes.map(([kind])=>deletionAction(null,kind)),
          deletionAction(null,'face',true),null,...objectActions.dissolveChoices()]:[action];
        viewportMenu.open(at,'删除　已选 '+action.count,[...items,{label:'取消',shortcut:'Esc',run:meshHooks.focus}]);
      }
      else return action.run();
    }
    const objectActions=createObjectActions({openMesh,
      read:()=>({modelState,modeler,mode,selectedElement,weld,disposed,lastPointer}),
      project,bridge,view,menu:viewportMenu,setMode,signal,onError:ctx.error,focus:()=>view.querySelector('canvas')?.focus({preventScroll:true})
    });
    let moveMenu;
    signal.addEventListener('abort',()=>moveMenu?.dispose(),{once:true});
    function canMoveToCollection(){
      return mode==='object'&&shown&&!disposed&&view.dataset.state==='ready'&&
        !project.sceneElement&&!!modelState?.selectedIds.length&&!modelState.dragging&&!modelState.modal&&
        !navigating&&!marquee.isArmed()&&!regionGesture.armed()&&!focusGesture.armed()&&!bridge.busy();
    }
    function moveToCollection(){
      if(!canMoveToCollection())return false;
      const rect=view.getBoundingClientRect();
      moveMenu??=createSceneContextMenu({host,project,ctx,readScene:()=>modelState});
      moveMenu.openMove(lastPointer??{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2},modelState.selectedIds);
      return true;
    }
    const moveItem=()=>({label:'移至集合',icon:'collection',shortcut:'M',enabled:canMoveToCollection(),run:moveToCollection});
    function mergeOrMove(){
      if(mode!=='edit')return moveToCollection();
      if(bridge.busy()||navigating||marquee.isArmed()||regionGesture.armed()||focusGesture.armed())return true;
      const rect=view.getBoundingClientRect();
      const at=lastPointer??{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2};
      const [item]=meshActions(['weld']);
      item.shortcut=studioSettings.weld/1000+' m';
      const hint=modelState.topologyState==='loading'?'正在读取原拓扑':'请先选择网格元素';
      viewportMenu.open(at,item.enabled?'合并':'合并 · '+hint,[item]);
      return true;
    }
    async function checkTopology(){
      try{
        const node=modelState?.selectedIds?.[0];
        if(!Number.isInteger(node))throw Error('请先选择一个网格物体');
        const origin=project.origin();
        const {audit:a}=await meshHooks.request(origin,{operation:{type:'inspectTopology',node},preview:true});
        if(disposed)return;
        const dialog=el('dialog','paint-form-dialog mesh-smoothing-dialog');
        dialog.setAttribute('aria-label','拓扑检查');
        const form=el('form'),header=el('header'),body=el('div','paint-form-content'),footer=el('footer','paint-form-footer');
        header.append(el('h2','','拓扑检查　'+a.triangles+' 个三角面'));
        for(const [key,title] of Object.entries({duplicate:'同位置重复面',degenerate:'退化面',nonManifold:'多面共用边',winding:'绕序冲突边',boundary:'开放边',isolated:'孤立顶点'}))
        {
          const row=el('div','mesh-inspect-count');
          row.append(el('span','',title),el('strong','',String(a[key])));
          if(a[key])row.append(button('定位',async event=>{
            const control=event.currentTarget;
            if(control.disabled)return;
            control.disabled=true;
            try{
              const {audit}=await meshHooks.request(origin,{operation:{type:'inspectTopology',node,issue:key},preview:true});
              if(disposed||!dialog.open)return;
              await modeler.prepareEditTopology();
              if(disposed||!dialog.open)return;
              if(project.origin()?.id!==origin.id||project.origin()?.revision!==origin.revision)throw Error('工程已变化，请重新检查');
              if(!audit?.parts?.length)throw Error('没有可定位的元素，请重新检查');
              if(mode!=='edit')setMode('edit');
              if(!modeler.selectComponents(audit))throw Error('当前网格无法定位，请检查可见性与拓扑');
              dialog.close();selectedElement=audit.mode;onChange();modeler.frameSelection(undefined,true);meshHooks.focus();
            }catch(e){ctx.error(e);}
            finally{control.disabled=false;}
          },'选择并聚焦'+title));
          body.append(row);
        }
        body.append(el('small','','按重合位置检查，薄片允许存在开放边。'));
        if(a.duplicate||a.degenerate||a.isolated){
          body.append(el('small','','清理同材质、同向且属性一致的重复三角面、退化三角面与孤立顶点。保留开口和材质边界，可撤销。'));
          footer.append(button('批量清理',async()=>{
            dialog.close();
            try{await meshHooks.request(origin,{operation:{type:'cleanTopology',node}});}
            catch(e){ctx.error(e);}
          }));
        }
        footer.append(button('关闭',()=>dialog.close()));
        form.append(header,body,footer);dialog.append(form);dialog.addEventListener('close',()=>dialog.remove(),{once:true});
        document.body.append(dialog);dialog.showModal();
      }catch(e){ctx.error(e);}
    }
    const meshItems=()=>[
      ...objectActions.items(),null,
      ...(mode==='edit'?[...meshActions([...(selectedElement==='edge'?[]:['extrude']),'inset','bevel','vertexBevel','gridFill','loop','weld','subdivide','setNormals','quadPatch']),
        {label:'平滑顶点',icon:'smooth',enabled:modeler.canSmooth(),run:()=>smoothing.open()}]:[
        moveItem(),
        ...(activeExtension('physics')?[{label:'物理模拟',icon:'smooth',run:async()=>{
          try{
            const {openPhysics}=await import('./physics-lab.mjs');
            if(!signal.aborted&&activeExtension('physics'))openPhysics(viewport,signal,project);
          }catch(e){ctx.error(e);}
        }}]:[]),
        {label:'隐藏所选物体',icon:'hidden',shortcut:'H',enabled:!!modelState?.selectedIds.length,run:()=>modeler.hideSelection()},
        {label:'隐藏未选物体',icon:'hidden',shortcut:'Shift H',enabled:!!modelState?.selectedIds.length,run:()=>modeler.hideUnselected()},
        revealAction(),null,
        {label:'形变与简化',icon:'smooth',children:meshActions(['geometryNodes','autoBevel','decimate','curveDeform','shrinkwrap'])},
        ...meshActions(['bisect','knifeProject','solidify','mirror','array','difference','union','intersection','subdivide','weightedNormals','voxel','autoQuad'])
      ]),null,{label:'拓扑检查',icon:'search',enabled:modelState?.selectedIds?.length===1&&!bridge.busy(),run:checkTopology},
      deletionAction(),null,{label:'调整上次操作',icon:'lastOperation',shortcut:'F9',enabled:redoPanel.available()||!!modeler.editableTransform(),run:adjustLast},
      {label:'修改器堆栈',icon:'layers',enabled:project.document?.source.format==='glb'&&modelState?.activeId>=0&&modelState?.activeId!=null&&!bridge.busy(),
        run:()=>modifierStack.open(modelState.activeId,modelState.sceneItems)},
      {label:'建模操作栈',icon:'layers',enabled:project.document?.source.format==='glb',run:()=>openMesh(null)}
    ];
    const meshButton=commandHeading('物体',meshMenu,meshItems);
    const selectButton=button('选择',openSelectionMenu,'建模选择');
    selectButton.setAttribute('aria-label','建模选择');
    selectionMenu.bindTrigger(selectButton);
    const proportional=createModelProportional({saved:state.proportional,onChange,error:ctx.error,
      focus:()=>view.querySelector('canvas')?.focus({preventScroll:true})});
    const snapping=createModelSnapping({saved:state.transformSnap,onChange,error:ctx.error,
      onTarget:()=>modeler.prepareSnap(),
      focus:()=>view.querySelector('canvas')?.focus({preventScroll:true})});
    const cursorButton=chromeButton(button('三维游标',openCursorMenu),'pivot');
    cursorButton.title='三维游标 · Shift + S · Shift + 右键放置';
    cursorMenu.bindTrigger(cursorButton);
    let cursorPointer=null,cursorKey='';
    const foreground=el('input');foreground.type='color';foreground.value=bridge.foreground();foreground.setAttribute('aria-label','前景色');
    foreground.oninput=()=>{sampledBrush=null;bridge.setForeground(foreground.value);syncPicker();};
    const materialPicker=button('材质取样',()=>setPicking(!picking),'材质取样 · I');
    chromeButton(materialPicker,'eyedropper');materialPicker.setAttribute('aria-keyshortcuts','I');
    const clearSample=button('清除材质取样',()=>{sampledBrush=null;syncPicker();});
    chromeButton(clearSample,'close');
    const maskInk=choice('蒙版画笔颜色',[['0','黑色（遮盖）'],['1','白色（恢复）'],['custom','灰度']],'0',value=>{
      if(value==='custom')return;
      bridge.setMaskInk(Number(value));
      project.notifyView('paintColors');
    });
    const customInk=maskInk.options[2];
    function syncMaskInk(){
      const gray=bridge.maskInk(),binary=gray===0||gray===1;
      if(customInk.hidden!==binary)customInk.hidden=binary;
      const label='灰度 '+Math.round(gray*100)+'%';
      if(!binary&&customInk.textContent!==label)customInk.textContent=label;
      maskInk.value=binary?String(gray):'custom';
      syncSelectMenu(maskInk);
    }
    syncMaskInk();
    async function addPaintLayer(){
      if(bridge.busy()||!bridge.canAddMaterialLayer())return;
      try{
        const surface=mode==='view'&&viewport.pickedSurface();
        const name=project.pendingSurface||surface?.name;
        if(name&&name!==project.document.source.material){
          if(!await project.focusSurface(name)||disposed||bridge.busy())return;
        }
        const origin=project.origin(),before=new Set(project.document.paint.layers.map(l=>l.id)),selection=layerGeneration,interaction=modeGeneration;
        const result=await project.commands([bridge.materialLayerOperation('paint')],origin),added=result.paint.layers.findLast(l=>!before.has(l.id));
        if(disposed||project.document?.id!==origin?.id||!added||!project.document.paint.layers.some(l=>l.id===added.id))return;
        if(selection!==layerGeneration){status.textContent='已新建材质绘制层，保留当前选择';return;}
        project.selectLayer(added.id);if(interaction===modeGeneration)setMode('paint');
      }catch(error){ctx.error(error);}
    }
    const openTexture=chromeButton(button('二维材质绘制',bridge.openTexturePaint,'并排绘制当前材质和蒙版'),'texturePaint');
    const createPaintLayer=button('＋ 材质绘制层',addPaintLayer);
    createPaintLayer.dataset.flow='viewport.paintLayer';
    modes.dataset.flow='viewport.mode';foreground.dataset.flow='viewport.ink';
    for(const key of ['radius','opacity','hardness'])elements['brush-'+key].dataset.flow='viewport.'+key;
    const boxSelect=button('框选',()=>marquee.toggle(),'框选 · B · Shift 或中键减选');
    chromeButton(boxSelect,'marquee','框选');boxSelect.setAttribute('aria-keyshortcuts','B');boxSelect.setAttribute('aria-pressed','false');
    const canDragView=()=>view.dataset.state==='ready'&&!modeler.isDragging()&&!painter.isEditing()&&!marquee.isDragging()&&!focusGesture.armed()&&!regionGesture.armed()&&!viewport.isElementGizmoBusy?.();
    function moveView(command,amount){
      if(cameraFrame&&!cameraLocked){
        if(command==='pan')framePan=framePan.map((v,i)=>v+amount[i]);
        else frameZoom=Math.min(6,Math.max(.1,frameZoom/amount));
        updateFramePlacement();
      }else viewport.navigate(command,amount);
    }
    function updateFramePlacement(){
      view.style.transform=cameraFrame?`translate(${framePan[0]}px,${framePan[1]}px) scale(${frameZoom})`:'';
    }
    const panFrame=event=>event.target.tagName==='CANVAS'&&event.shiftKey&&
      (event.button===1||event.button===0&&event.altKey)&&cameraFrame&&!cameraLocked;
    stage.addEventListener('wheel',event=>{
      if(!cameraFrame||cameraLocked||event.target.tagName!=='CANVAS'||!canDragView())return;
      event.preventDefault();event.stopPropagation();
      moveView('zoom',canvasWheelFactor(-event.deltaY,.0015,event.deltaMode,stage.clientHeight,2));
    },{capture:true,passive:false,signal});
    let initialView;
    const {nav,frameButton,projectionButton,lockButton}=createViewportNavigation(stage,{
      frame:toggleProjectFrame,projection:()=>navigate('projection'),
      lock:()=>{cameraLocked=!cameraLocked;syncCameraFrame();},
      ready:canDragView,move:moveView,panFrame,commit:saveLockedCamera,
      start:()=>{
        initialView={camera:viewport.readCamera(),pan:[...framePan],zoom:frameZoom};
        navigating=true;syncRenderPreview();
      },end:cancelled=>{
        navigating=false;
        if(cancelled){
          if(cameraFrame&&!cameraLocked){framePan=initialView.pan;frameZoom=initialView.zoom;updateFramePlacement();}
          else viewport.applyCamera(initialView.camera);
        }else saveLockedCamera();
        syncRenderPreview();
      }
    });
    toolbar.append(modes,component,viewButton,selectButton,addButton,meshButton,tool,orientation,transformPivot,snapping.root,proportional.root,cursorButton,boxSelect,foreground,materialPicker,clearSample,maskInk,createPaintLayer,openTexture,
      chromeButton(button('适应',()=>{markCameraFree();viewport.fit();}),'fit'));
    if(surfaceMenu)toolbar.insertBefore(commandHeading('表面工具',surfaceMenu,()=>surfaceTools.items()),viewButton.nextSibling);
    let mirrorEdit=false,merge=false;
    const mirrorEditButton=button('X 对称',()=>{
      mirrorEdit=!mirrorEdit;mirrorEditButton.setAttribute('aria-pressed',mirrorEdit);
      syncMerge();
    },'X 对称编辑');
    const mergeButton=button('自动合并',()=>{
      merge=!merge;mergeButton.setAttribute('aria-pressed',merge);
    },'合并中线重合顶点');
    function syncMerge(){
      const clip=project.document?.paint?.animation;
      mergeButton.hidden=mode==='sculpt'?!(sculptOptions.symmetry&&sculptOptions.clip):mode!=='edit'||!mirrorEdit;
      mergeButton.disabled=!!(clip?.bones?.length||clip?.shapes?.length);
      mergeButton.title=mergeButton.disabled?'已绑定骨骼或形态键，保留顶点编号':'自动焊接单个网格中移到中线的重合顶点';
    }
    mirrorEditButton.hidden=mergeButton.hidden=true;
    toolbar.insertBefore(mirrorEditButton,viewButton);toolbar.insertBefore(mergeButton,viewButton);
    let retopo,draftMesh,creatingMesh=false;
    const retopoBar=el('div','character-sculpt-bar');
    const cut=button('循环切割',()=>cut.setAttribute('aria-pressed',!!retopo?.toggle()));
    const snapRetopo=button('顶点吸附',()=>snapRetopo.setAttribute('aria-pressed',!!retopo?.snap()));
    const commitRetopo=button('创建网格',async()=>{
      if(!retopo||creatingMesh)return;
      retopo.finish();
      const {points,quads}=draftMesh.value;
      if(!quads.length){status.textContent='请先画出四边面';return;}
      creatingMesh=true;
      try{
        await bridge.editMesh(project.origin(),{operation:{type:'retopology',points,quads}},doc=>{
          modeler.reselectMesh(doc);draftMesh=null;setMode('object');
        });
      }catch(e){ctx.error(e);}finally{creatingMesh=false;}
    });
    retopoBar.append(button('结束条带',()=>retopo?.finish()),cut,snapRetopo,button('自动贴合',()=>retopo?.fit()),button('贴面松弛',()=>retopo?.relax()),button('X 镜像',()=>retopo?.mirror()),button('撤销一步',()=>retopo?.undo()),commitRetopo);
    retopoBar.hidden=true;toolbar.insertBefore(retopoBar,component);
    const sculptBar=el('div','character-sculpt-bar');
    const sculptOptions={tool:0,radius:55,strength:.55,symmetry:true,clip:true};
    const sculptUpdate=()=>{modeler.sculptSettings(sculptOptions);syncMerge();};
    const sculptChoice=choice('雕刻笔刷',['抓取','黏土','平滑','膨胀','锐化','遮罩','压平','绘制','扭转'].map((t,i)=>[i,t]),'0',v=>{sculptOptions.tool=+v;sculptUpdate();});
    sculptBar.append(sculptChoice);enhanceSelectMenu(sculptChoice);
    for(const [key,label,max] of [['radius','半径',300],['strength','强度',100]]){
      const field=el('label','',label),input=el('input');
      input.type='number';input.min=1;input.max=max;input.setAttribute('aria-label','雕刻'+label);
      const scale=key==='strength'?100:1;
      input.value=Math.round(sculptOptions[key]*scale);
      input.onchange=()=>{input.value=Math.min(max,Math.max(1,Math.round(+input.value||1)));sculptOptions[key]=+input.value/scale;sculptUpdate();};
      field.append(input);sculptBar.append(field);
    }
    for(const [key,label] of [['symmetry','X 对称'],['clip','中线吸附']]){
      const b=button(label,()=>{sculptOptions[key]=!sculptOptions[key];b.setAttribute('aria-pressed',sculptOptions[key]);sculptUpdate();});
      b.setAttribute('aria-pressed','true');sculptBar.append(b);
    }
    const dynamic=button('动态拓扑',()=>{
      sculptOptions.dynamic=!sculptOptions.dynamic;
      dynamic.setAttribute('aria-pressed',sculptOptions.dynamic);sculptUpdate();
    });
    dynamic.title='每笔结束时细分笔触范围内的长边，需要单材质网格';
    sculptBar.append(button('清除遮罩',()=>modeler.clearSculptMask()),dynamic,button('体素重构',()=>{
      const op=modeler.meshOperation('voxel');
      if(op)void openMesh(op);else status.textContent='请先选中封闭网格';
    }));
    const sculptLevelSelect=choice('雕刻级别',[['','分级雕刻'],...[0,1,2,3].map(n=>[String(n),'级别 '+n]),['finish','结束分级'],['clear','清空当前级笔触'],['higher','清空更高级笔触']],'',async value=>{
      const node=modelState?.activeId;
      try{
        if(value==='')return;
        if(node==null||node<0||bridge.busy())throw Error('请先选中可雕刻的网格');
        const clearLevel=value==='clear',deleteHigher=value==='higher';
        if((clearLevel||deleteHigher)&&!confirm(clearLevel?'清空当前级别的雕刻笔触？':'清空所有更高级别的雕刻笔触？'))return;
        const count=/^[0-3]$/.test(value)?Number(value):modelState.sculptLevel;
        await meshHooks.request(project.origin(),{operation:{type:'multires',node,count,clearLevel,deleteHigher,finish:value==='finish'}});
        sculptOptions.dynamic=false;dynamic.setAttribute('aria-pressed','false');sculptUpdate();
      }catch(error){ctx.error(error);}
      finally{sculptLevelSelect.value=String(modelState?.sculptLevel??'');syncSelectMenu(sculptLevelSelect);}
    });
    sculptLevelSelect.options[0].disabled=true;sculptBar.append(sculptLevelSelect);enhanceSelectMenu(sculptLevelSelect);
    sculptBar.hidden=true;toolbar.insertBefore(sculptBar,component);
    const modeIcons={retopo:'editMode',sculpt:'brush',object:'objectMode',edit:'editMode',paint:'brush',mask:'mask',fill:'paintBucket',place:'image',view:'eye'};
    modes.dataset.searchable='false';
    enhanceSelectMenu(modes,{menuClass:'viewport-mode-menu',optionIcon:option=>workspaceIcons[modeIcons[option.value]]});
    const transformIcons={translate:workspaceIcons.move,rotate:workspaceIcons.rotate,scale:workspaceIcons.scale};
    enhanceSelectMenu(orientation,{menuIcon:optionIcons({global:'world',local:'axes'})});
    enhanceSelectMenu(tool,{menuClass:'transform-tool-menu',optionIcon:option=>transformIcons[option.value],reselect:true});
    transformPivot.dataset.searchable='false';
    enhanceSelectMenu(transformPivot,{iconOnly:true,triggerIcon:workspaceIcons.transformPivot,
      menuIcon:optionIcons({median:'transformPivot',bounds:'fit',active:'vertex',cursor:'pivot'})});
    const numeric=el('form','model-tool-options');numeric.setAttribute('aria-label','当前工具选项');const markOptions=el('span','model-tool-actions'),clearMarks=button('清除标注',()=>marks.clear(viewportTool));
    markOptions.append(el('span','','仅当前视口'),clearMarks);
    const cursorOptions=el('span','model-tool-actions');
    cursorOptions.append(button('游标到世界原点',()=>void saveSceneCursor(null).catch(ctx.error)));
    numeric.append(modelTools.options,markOptions,cursorOptions);const axes=[];
    for(const axis of ['X','Y','Z']){
      const input=el('input');Object.assign(input,{type:'number',step:'any'});
      input.setAttribute('aria-label','变换 '+axis);axes.push(input);numeric.append(axisField(axis,input));
    }
    resetNumeric();
    const apply=button('应用',()=>{});apply.type='submit';numeric.append(apply);numeric.onsubmit=e=>{e.preventDefault();try{modeler.applyNumeric(axes.map(i=>i.valueAsNumber));view.querySelector('canvas')?.focus({preventScroll:true});}catch(error){ctx.error(error);}};
    const previewBar=el('div','editor-status-bar editor-preview-status'),resolution=el('output','editor-status-value'),retry=button('重试预览',()=>{
      if(display.tracing&&!display.channel)syncRenderPreview(true);else void bridge.retryPreview().catch(ctx.error);
    });
    const pauseRender=button('暂停路径追踪',()=>{
      renderPaused=!renderPaused;
      syncRenderPlayback();syncRenderPreview();onChange();
    });
    pauseRender.classList.add('render-pause-control','viewport-display-button');pauseRender.hidden=true;
    function syncRenderPlayback(){
      const icon=renderPaused?'play':'pause',label=renderPaused?'继续路径追踪':'暂停路径追踪';
      if(pauseRender.getAttribute('aria-label')!==label){chromeButton(pauseRender,icon,label);pauseRender.title=label;}
      pauseRender.hidden=!display.tracing||!!display.channel;
      pauseRender.disabled=view.dataset.state!=='ready';
    }
    const exitInspection=button('',bridge.clearMaterialInspection),pickerStatus=el('span','editor-status-text material-picker-status');
    pickerStatus.setAttribute('role','status');
    exitInspection.hidden=retry.hidden=pickerStatus.hidden=true;
    previewBar.append(status,meshFeedback,pickerStatus,shortcutHints,resolution,retry,exitInspection);stage.insertBefore(numeric,modelRail.dock);host.append(controls.bar,stage,previewBar);headerControls(ctx,toolbar);
    function pickSceneOrModel(event){
      if(viewport.isElementGizmoBusy?.())return true;
      if(mode==='object'||mode==='view'){
        const hit=viewport.pickSceneHelper(event);
        if(hit){
          if(mode==='object'&&modelState?.selectedIds?.length)modeler.setObjectSelection([],null);
          project.selectSceneElement?.(hit,'viewport');
          status.textContent=hit.kind==='light'?'已选中灯光，可拖动箭头移动，或按 Shift+D 复制 / Delete 删除':'已选中摄像机，拖动箭头移动，按 R 旋转，双击进入取景视角';
          return true;
        }
        if(project.sceneElement)project.selectSceneElement?.(null,'viewport');
      }
      return false;
    }
    viewportCache.connect(signal);
    const viewport=createViewport({host:view,viewportCache,clipRange:state.clipRange,orbitLocked:state.orbitLocked===true,axisRoot:axis,onAxisAlign:leaveCameraFrame,selectionCenter:()=>modeler.selectionCenter(),animateAxes:true,localUI:true,onRenderPreviewStatus:syncPreviewStatus,onStatus:(text,kind)=>{
      if(view.dataset.state!=='error')recovery.hidden=true;
      else if(kind==='error'){
        const notice=modelRecoveryNotice(text,studioSettings.locale);
        if(notice){problem.textContent=notice;recovery.hidden=false;}
      }
      // Background texture updates must not erase selection or transform feedback.
      textureMessage=text;
      if(kind==='error'||kind==='restored'||view.dataset.state!=='ready')status.textContent=text;
      else if(!inModeling()&&!placement)status.textContent=frame?'实时材质':text;
    },onSelect:name=>{
      project.notifyView('surfacePick');onChange();
      if(mode==='view'){
        const picked=viewport.pickedSurface();
        void project.focusSurface(name).then(ok=>{
          if(ok&&picked&&!disposed&&mode==='view'&&project.document?.source.material===name&&!viewport.pickedSurface()){
            viewport.select(name,picked.sourceLabel,picked.objectId);project.notifyView('surfacePick');
          }
        }).catch(ctx.error);
      }
    },
    onModelingPick:event=>{
      if(pickSceneOrModel(event))return true;
      if(inModeling()){modeler.pick(event);return true;}
      return mode!=='view';
    }});
    const regionGesture=createRenderRegionGesture({host:view,signal,read:()=>project.document?.paint.renderRegion,
      origin:project.origin,commit:(region,origin)=>project.commands([{op:'renderRegion',region}],origin),
      changed:syncCameraFrame,error:ctx.error});
    const focusGesture=createCameraFocusGesture({host:view,signal,origin:project.origin,
      pick:(x,y)=>viewport.focusDistanceAt(x,y,project.document?.paint.renderVisibility),
      commit:(focusDistance,origin,bookmarkId)=>{
        const paint=project.document.paint,patch={enabled:true,focusMode:'distance',focusDistance};
        return project.commands(bookmarkId?bookmarkOpticsCommands(paint,bookmarkId,patch):
          [{op:'renderOptics',optics:{...(paint.renderOptics||renderOpticsDefaults),...patch}}],origin);
      },changed:syncCameraFrame,error:ctx.error});
    function syncNavIcon(control,icon){
      if(control.dataset.icon===icon)return;
      control.dataset.icon=icon;control.innerHTML=viewIcons[icon];
    }
    function syncProjectionControl(){
      const ortho=view.dataset.projection==='orthographic';
      const changed=projectionButton.getAttribute('aria-pressed')!==String(ortho);
      syncNavIcon(projectionButton,ortho?'ortho':'perspective');
      if(changed){
        projectionButton.setAttribute('aria-pressed',String(ortho));
        sidebar?.refresh();
      }
    }
    function saveLockedCamera(){
      if(!cameraLocked||!projectCameraView)return;
      const pose=viewport.readCamera(),saved=project.document?.paint.renderCamera;
      if(!saved||sameDeliveryCamera(saved,pose))return;
      void project.commands([{op:'renderCamera',camera:pose}],project.origin()).catch(ctx.error);
    }
    function sceneCameraEntries(){
      const doc=project.document;
      if(!doc)return [];
      const mainCam=doc.paint.renderCamera,bms=doc.paint.renderBookmarks||[];
      const activeBm=activeRenderBookmark(doc.paint);
      const list=[];
      if(mainCam&&!activeBm)list.push({id:'main',name:'摄像机',camera:mainCam,active:true});
      for(const b of bms)list.push({id:b.id,name:b.name,camera:b.camera,active:activeBm?.id===b.id});
      return list;
    }
    async function cycleCamera(delta){
      const list=sceneCameraEntries();
      if(list.length<2)return false;
      const curIdx=Math.max(0,list.findIndex(item=>item.active));
      const next=list[(curIdx+delta+list.length)%list.length];
      return activateCamera(next.id,{enterView:cameraFrame,toggleIfActive:false});
    }
    async function commitElementTransform(spec,data){
      const doc=project.document,origin=project.origin();
      if(!doc||!origin)return;
      try{
        if(spec.kind==='light'&&doc.paint.renderLighting?.preset==='custom'&&data.position){
          const nextLights=doc.paint.renderLighting.lights.map(l=>l.id===spec.id?{...l,position:data.position}:l);
          await project.commands([{op:'renderLighting',lighting:{...doc.paint.renderLighting,lights:nextLights}}],origin);
        }else if(spec.kind==='camera'&&data.camera){
          if(spec.id==='main'){
            await project.commands([{op:'renderCamera',camera:data.camera}],origin);
          }else{
            const entry=(doc.paint.renderBookmarks||[]).find(b=>b.id===spec.id);
            const wasActive=entry&&activeRenderBookmark(doc.paint)?.id===spec.id;
            const cmds=[{op:'renderBookmark',action:'update',id:spec.id,patch:{camera:data.camera}}];
            if(wasActive)cmds.push({op:'renderCamera',camera:data.camera});
            await project.commands(cmds,origin);
          }
        }
      }catch(error){ctx.error(error);syncViewportSceneHelpers();}
    }
    async function deleteSelectedSceneElement(){
      const sel=project.sceneElement,doc=project.document,origin=project.origin();
      if(!sel||!doc||!origin||bridge.busy())return false;
      if(sel.kind==='light'&&doc.paint.renderLighting?.preset==='custom'){
        const next=doc.paint.renderLighting.lights.filter(l=>l.id!==sel.id);
        project.selectSceneElement?.(null,'delete');
        await project.commands([{op:'renderLighting',lighting:{...doc.paint.renderLighting,lights:next}}],origin);
        status.textContent='已删除灯光，Ctrl+Z 可撤销';
        return true;
      }
      if(sel.kind==='camera'){
        project.selectSceneElement?.(null,'delete');
        if(sel.id==='main')await project.commands([{op:'renderCamera',camera:null}],origin);
        else await project.commands([{op:'renderBookmark',action:'remove',id:sel.id}],origin);
        status.textContent='已删除摄像机，Ctrl+Z 可撤销';
        return true;
      }
      return false;
    }
    async function duplicateSelectedSceneElement(){
      const sel=project.sceneElement,doc=project.document,origin=project.origin();
      if(!sel||!doc||!origin||bridge.busy())return false;
      if(sel.kind==='light'&&doc.paint.renderLighting?.preset==='custom'){
        const list=doc.paint.renderLighting.lights||[];
        const src=list.find(l=>l.id===sel.id);
        if(!src||list.length>=renderLightLimit)return false;
        const id=crypto.randomUUID();
        const copy={...structuredClone(src),id,name:src.name+' 副本',position:[
          Math.max(-12,Math.min(12,Number((src.position[0]+.45).toFixed(3)))),src.position[1],src.position[2]
        ]};
        await project.commands([{op:'renderLighting',lighting:{...doc.paint.renderLighting,lights:[...list,copy]}}],origin);
        project.selectSceneElement?.({kind:'light',id},'duplicate');
        status.textContent='已复制灯光，可直接拖动箭头移动';
        return true;
      }
      if(sel.kind==='camera'){
        const bms=doc.paint.renderBookmarks||[];
        if(bms.length>=renderBookmarkLimit)return false;
        const srcCam=sel.id==='main'?doc.paint.renderCamera:bms.find(b=>b.id===sel.id)?.camera;
        if(!srcCam)return false;
        const srcName=sel.id==='main'?'摄像机':bms.find(b=>b.id===sel.id)?.name||'相机';
        const id=crypto.randomUUID();
        const shifted={...srcCam,eye:[srcCam.eye[0]+.35,srcCam.eye[1],srcCam.eye[2]]};
        await project.commands([{op:'renderBookmark',action:'add',id,patch:{name:srcName+' 副本',camera:shifted}}],origin);
        project.selectSceneElement?.({kind:'camera',id},'duplicate');
        status.textContent='已复制摄像机，可直接拖动箭头移动';
        return true;
      }
      return false;
    }
    function syncViewportSceneHelpers(){
      const doc=project.document;
      if(!doc||view.dataset.state!=='ready')return;
      const {width=1200,height=900}=bridge.renderSettings?.read()||{};
      viewport.syncSceneHelpers({
        localView:!!modelState?.localActive,
        lighting:doc.paint?.renderLighting||null,
        renderCamera:doc.paint?.renderCamera||null,
        bookmarks:doc.paint?.renderBookmarks||[],
        activeBookmarkId:activeRenderBookmark(doc.paint)?.id??null,
        activeElement:project.sceneElement||null,
        inCameraView:!!cameraFrame,
        showGizmo:inModeling()&&toolOverlays&&['select','translate','rotate'].includes(viewportTool),
        gizmoMode:viewportTool==='rotate'?'rotate':'translate',
        onCommitElementTransform:commitElementTransform,
        aspect:width/Math.max(height,1)
      });
    }
    function syncCameraGuides(){
      cameraGuidesOverlay.hidden=!(cameraFrame&&project.cameraGuides);
      if(cameraGuidesOverlay.dataset.mode===project.cameraGuideMode)return;
      cameraGuidesOverlay.dataset.mode=project.cameraGuideMode;
      cameraHudGuide.value=project.cameraGuideMode;
      syncSelectMenu(cameraHudGuide);
      guideLines.setAttribute('d',cameraGuideMode(project.cameraGuideMode).path);
    }
    function syncCameraFrame(){
      stage.toggleAttribute('data-camera-frame',cameraFrame);
      stage.toggleAttribute('data-camera-locked',cameraFrame&&cameraLocked);
      syncCameraGuides();
      updateFramePlacement();syncProjectionControl();
      syncNavIcon(frameButton,cameraFrame?'camera':'camera_unselected');
      projectionButton.hidden=cameraFrame;lockButton.hidden=!cameraFrame;
      lockButton.disabled=!projectCameraView;
      lockButton.setAttribute('aria-pressed',String(cameraLocked));
      syncNavIcon(lockButton,cameraLocked?'locked':'unlocked');
      frameButton.setAttribute('aria-pressed',String(cameraFrame));
      const ready=view.dataset.state==='ready';
      frameButton.disabled=!ready||(!cameraFrame&&!project.document?.paint.renderCamera);
      frameButton.title=cameraFrame?'退出相机视图 · 小键盘 0':project.document?.paint.renderCamera?'进入相机视图 · 小键盘 0':'场景中没有相机';
      viewButton.disabled=addButton.disabled=!ready||modeler.isDragging()||painter.isEditing();
      const armedGesture=regionGesture.armed()||focusGesture.armed();
      frameCaption.hidden=!cameraFrame||!armedGesture;
      cameraHud.hidden=!cameraFrame||armedGesture;
      if(cameraHud.hidden)syncResolutionPicker(null);
      if(cameraFrame){
        const {width=1200,height=900}=bridge.renderSettings?.read()||{};
        frameAspect=width/height;
        const fit=cameraFrameSize(stage.clientWidth,stage.clientHeight,width,height);
        if(fit){
          stage.style.setProperty('--camera-frame-w',fit[0]+'px');
          stage.style.setProperty('--camera-frame-h',fit[1]+'px');
        }
        const entries=sceneCameraEntries();
        frameCaption.textContent=regionGesture.armed()?'拖出渲染区域，Esc 取消':
          focusGesture.armed()?(focusGesture.missed()?'未拾取到模型，重新点击或 Esc':'点击模型设置对焦距离，Esc 取消'):'';
        cameraHudPrev.hidden=cameraHudNext.hidden=entries.length<2;
        syncCameraPicker(entries,projectCameraView?'主摄像机':'相机取景框');
        cameraHudLock.disabled=!projectCameraView;
        cameraHudLock.setAttribute('aria-pressed',String(cameraLocked));
        if(!cameraHud.hidden)syncResolutionPicker({width,height});
      }
      regionGesture.sync(cameraFrame);
      syncViewportSceneHelpers();
      sidebar?.sync();
      syncRenderPreview();
    }
    async function activateCamera(id,{enterView=true,toggleIfActive=true}={}){
      const doc=project.document,origin=project.origin();
      if(!doc||!origin||view.dataset.state!=='ready'||bridge.busy())return false;
      if(id==='main'){
        if(!doc.paint.renderCamera)return false;
        project.selectSceneElement?.({kind:'camera',id:'main'},'camera');
        if(enterView)return toggleIfActive?toggleProjectFrame():toggleCameraFrame(doc.paint.renderCamera,true,true);
        return true;
      }
      const entry=(doc.paint.renderBookmarks||[]).find(b=>b.id===id);
      if(!entry?.camera)return false;
      const cmds=renderBookmarkCommands(entry,doc.paint);
      project.selectSceneElement?.({kind:'camera',id:entry.id},'camera');
      if(!cmds.length&&projectCameraView&&enterView&&toggleIfActive&&activeRenderBookmark(doc.paint)?.id===entry.id){
        return toggleCameraFrame(null,false);
      }
      if(cmds.length)await project.commands(cmds,origin);
      if(enterView){
        toggleCameraFrame(entry.camera,true,true);
        view.querySelector('canvas')?.focus({preventScroll:true});
      }
      status.textContent='活动摄像机　'+entry.name;
      return true;
    }
    async function alignActiveCameraToView(){
      const doc=project.document,origin=project.origin(),pose=viewport.readCamera();
      if(!doc||!origin||!pose||bridge.busy())return false;
      const activeBm=activeRenderBookmark(doc.paint);
      const cmds=[{op:'renderCamera',camera:pose}];
      if(activeBm)cmds.push({op:'renderBookmark',action:'update',id:activeBm.id,patch:{camera:pose}});
      await project.commands(cmds,origin);
      toggleCameraFrame(pose,true,true);
      status.textContent='已将活动摄像机对齐到当前视角';
      return true;
    }
    function toggleProjectFrame(){
      return toggleCameraFrame(cameraFrame?null:project.document?.paint.renderCamera);
    }
    function toggleCameraFrame(camera,enabled=!cameraFrame,followProject=true){
      if(view.dataset.state!=='ready'||modeler.isDragging()||painter.isEditing()||marquee.isDragging()||regionGesture.editing()||focusGesture.editing())return false;
      if(enabled){
        if(!camera)return false;
        if(!returnCamera)returnCamera=viewport.readCamera();
        projectCameraView=followProject;projectCameraKey=followProject?JSON.stringify(camera):'';viewport.applyCamera(camera);
      }
      if(!enabled&&returnCamera){viewport.applyCamera(returnCamera);returnCamera=null;}
      if(!enabled){projectCameraView=false;projectCameraKey='';}
      const changed=cameraFrame!==enabled;
      cameraLocked=false;frameZoom=1;framePan=[0,0];cameraFrame=enabled;syncCameraFrame();
      if(changed)project.notifyView('cameraFrame');
      onChange();return true;
    }
    let stageHovered=false;
    stage.addEventListener('pointerenter',()=>{stageHovered=true;},{signal});
    stage.addEventListener('pointerleave',()=>{stageHovered=false;},{signal});
    const makeSceneSidebar=(state,signal)=>createViewportSidebar({
      stage,areaId:ctx.areaId,project,bridge,viewport,state,onChange,signal,
      actions:{
        error:ctx.error,
        commitElementTransform,
        focusCanvas:()=>view.querySelector('canvas')?.focus({preventScroll:true}),
        inspectActiveObject:order=>modelState?.activeId!=null?modeler.inspectObject(modelState.activeId,{rotationOrder:order,includeMaterials:false}):null,
        transformObject:(id,kind,values,space)=>modeler.transformObject(id,kind,values,space),
        readToolState:()=>({viewportTool,boxOperation,orientation:orientation.value,pivot:transformPivot.value}),
        setBoxOperation:op=>{boxOperation=op;syncToolUI();sidebar?.sync();onChange();},
        setOrientation,
        setPivot:val=>{if(modeler.setPivot(val)){transformPivot.value=val;syncSelectMenu(transformPivot);resetNumeric();syncSceneCursor();sidebar?.sync();onChange();}},
        readCameraLock:()=>({locked:cameraLocked,available:cameraFrame&&projectCameraView}),
        readFrameAspect:()=>cameraFrame?frameAspect:null,
        setCameraLens:patch=>bridge.renderSettings.setCameraLens(patch),
        setCameraLocked:val=>{if(cameraFrame&&projectCameraView){cameraLocked=!!val;syncCameraFrame();}},
        activateCamera:(id,opts)=>activateCamera(id,opts),
        canEditCursor:()=>canPlaceCursor(),
        saveSceneCursor
      }
    });
    // Blender-style hover-region N shortcut works whenever the pointer is over this 3D viewport.
    window.addEventListener('keydown',event=>{
      if(!shown||!stageHovered||event.defaultPrevented||event.isComposing||event.repeat)return;
      if(event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
      if(event.key.toLowerCase()!=='n')return;
      if(event.target.closest?.('input,select,.custom-select,textarea,[contenteditable]')||document.querySelector('dialog[open]'))return;
      if(host.contains(event.target))return;
      if(view.dataset.state!=='ready'||modeler.isDragging()||painter.isEditing())return;
      sidebar.toggle();
      event.preventDefault();event.stopPropagation();
    },{signal});
    const marks=createViewMarks(view,viewport,()=>inModeling()&&canDragView()&&!marquee.isArmed()?viewportTool:null,signal);
    view.toggleAttribute('data-hide-annotations',state.showMarks===false);
    function markCameraFree(){if(!cameraLocked)leaveCameraFrame();}
    function leaveCameraFrame(){
      if(!cameraFrame)return;
      // Orbit from the current shot. The camera button alone restores the previous view.
      returnCamera=null;toggleCameraFrame(null,false);
    }
    function syncProjectCamera(){
      if(!projectCameraView||view.dataset.state!=='ready')return;
      const camera=project.document?.paint.renderCamera;
      if(!camera){regionGesture.cancel();focusGesture.cancel();toggleCameraFrame(null,false);return;}
      const key=JSON.stringify(camera);
      if(key!==projectCameraKey){regionGesture.cancel();focusGesture.cancel();projectCameraKey=key;viewport.applyCamera(camera);}
    }
    async function armCameraTool(camera,gesture,bookmarkId){
      const id=project.document?.id,key=JSON.stringify(camera);
      await Promise.all([regionGesture.settled(),focusGesture.settled()]);
      if(disposed||!shown||id!==project.document?.id||key!==JSON.stringify(project.document?.paint.renderCamera))return false;
      if(bookmarkId&&activeRenderBookmark(project.document.paint)?.id!==bookmarkId)return false;
      if(!toggleCameraFrame(camera,true))return false;
      return gesture.arm(bookmarkId);
    }
    const drawRenderRegion=camera=>armCameraTool(camera,regionGesture);
    const pickRenderFocus=(camera,bookmarkId)=>armCameraTool(camera,focusGesture,bookmarkId);
    const cameraFrameObserver=new ResizeObserver(()=>{syncCameraFrame();marks.render();});
    cameraFrameObserver.observe(stage);
    const modeler=createPaintModeling(next=>{
      if(next.selectionKey!==modelState?.selectionKey||next.selectionVersion!==modelState?.selectionVersion)lastPanel.close();
      if(next.modal&&modelState?.modal){
        modelState=next;status.textContent=status.title=next.summary;syncActionHints();return;
      }
      for(const option of [...sculptLevelSelect.options].slice(5))option.disabled=next.sculptLevel==null||
        option.value==='higher'&&next.sculptLevel===3;
      if(mode==='sculpt'&&sculptLevelSelect.value!==String(next.sculptLevel??'')){
        sculptLevelSelect.value=String(next.sculptLevel??'');syncSelectMenu(sculptLevelSelect);
      }
      if(next.mode==='edit')selectedElement=next.element;
      modelState=next;view.dataset.elementCount=String(next.elementCount);view.dataset.objectSelection=JSON.stringify(next.selectedIds);view.dataset.activeObject=String(next.activeId??'');visible(component,mode==='edit');visible(tool,['object','edit'].includes(mode));
      view.dataset.transformOrientation=next.orientation;visible(orientation,['object','edit'].includes(mode));orientation.disabled=next.dragging;syncSelectMenu(orientation);
      snapping.sync(inModeling(),next.dragging||!!project.sceneElement);
      proportional.sync(mode==='edit',next.dragging||!!project.sceneElement);
      view.dataset.transformPivot=next.pivotMode;visible(transformPivot,inModeling());transformPivot.disabled=cursorButton.disabled=next.dragging;syncSelectMenu(transformPivot);
      // The keymap router must leave axis constraints and numeric input
      // intact when the corresponding workspace shortcuts have been rebound.
      view.dataset.transforming=String(!!next.modal);
      view.dataset.modalTransform=next.modal?.tool||'';
      previewBar.classList.toggle('is-transforming',!!next.modal);
      if(tool.value!==next.tool){tool.value=next.tool;resetNumeric();}
      for(const control of [tool,modes]){control.disabled=next.dragging;syncSelectMenu(control);}
      for(const control of component.children){
        control.disabled=next.dragging||view.dataset.state!=='ready';
        control.setAttribute('aria-pressed',String(next.elements.includes(control.dataset.element)));
      }
      for(const field of axes)field.disabled=next.dragging;
      apply.disabled=!next.hasTransformTarget||next.dragging;selectButton.disabled=boxSelect.disabled=!canBoxSelect();
      viewButton.disabled=addButton.disabled=view.dataset.state!=='ready'||next.dragging;
      meshButton.disabled=next.dragging||next.topologyState==='loading';
      if(view.hasAttribute('data-local-view')!==next.localActive){
        view.toggleAttribute('data-local-view',next.localActive);
        if(next.localActive)viewport.hoverSceneHelper(null);
        syncViewportSceneHelpers();
      }
      syncToolUI();if(inModeling())showModelStatus();
      sidebar?.sync();
      syncRenderPreview();
      if(next.binding){lastScene=next;if(!project.scene||project.scene.owner===ctx.areaId)publishScene();}
    },{signal,areaId:ctx.areaId,axes:state.transformAxes,showTransform:redoPanel.transform,symmetry:()=>mirrorEdit,autoWeld:()=>merge&&!mergeButton.hidden&&!mergeButton.disabled,
      display:displayMode=>bridge.editMesh(project.origin(),{preview:true,displayMode}),
      refine:operation=>bridge.editMesh(project.origin(),{operation},doc=>modeler.reselectMesh(doc)),
      weld:(operation,revision)=>bridge.editMesh(project.origin(),{operation,weldStart:revision}),
      snapping:snapping.read,toggleTransformSnap:snapping.toggleTransform,proportional:proportional.read,rememberRadius:proportional.remember,trackPointer:({clientX,clientY})=>{lastPointer={clientX,clientY};},
      read:()=>project.document,rotationOrder:()=>sidebar?.getState().sidebarEulerOrder,save:(modeling,rev,id)=>bridge.saveModel(modeling,{id,revision:rev}),travel:direction=>project.travel(direction)});
    bindGesture(stage,'viewport.transform',async(value,play,signal,issue)=>{
      if(mode!=='object')setMode('object');
      modeler.setObjectSelection(value.ids,value.ids.at(-1));
      await modeler.replayTransform(value,play,signal,issue);
    });
    function canBoxSelect(){
      return inModeling()&&view.dataset.state==='ready'&&!!modelState&&!modelState.dragging&&!viewport.isElementGizmoBusy?.()&&
        (mode==='object'||modelState.activeId!=null&&modelState.topologyState!=='loading');
    }
    function showModelStatus(){
      syncActionHints();
      status.textContent=marquee.isArmed()?({box:'拖动框选',circle:'滚轮调整半径',lasso:'拖动套索'}[marquee.kind()]+'，Shift 或中键减选，Esc 退出'):
        (modelState?.summary||'')+(modelState?.localActive?'　局部视图':'');
    }
    const marquee=createViewportMarquee({host:view,button:boxSelect,canStart:canBoxSelect,shape:()=>selectionShape,
      activeOperation:()=>inModeling()&&viewportTool==='select'&&view.dataset.renderPhase!=='paused'&&!focusGesture.armed()&&!regionGesture.armed()?boxOperation:null,
      pick:event=>{if(!pickSceneOrModel(event))modeler.pick(event);},select:(rect,action)=>{if(project.sceneElement)project.selectSceneElement?.(null,'viewport');modeler.boxSelect(rect,action);},onChange:showModelStatus,signal});
    function frameSceneObjects(ids){
      if(mode!=='object'&&mode!=='edit')setMode('object');
      return modeler.frameObjects(ids);
    }
    // sceneItems is replaced on model attach. Reuse both directions for bulk selection.
    let indexedItems,labelsById,idsByLabel;
    function indexScene(items){
      if(items===indexedItems&&labelsById)return;
      indexedItems=items;
      labelsById=new Map();idsByLabel=new Map();
      for(const {id,label} of items??[]){
        labelsById.set(id,label);
        if(!idsByLabel.has(label))idsByLabel.set(label,id);
      }
    }
    function publishScene(){
      if(!lastScene||disposed||parked)return;
      const {sceneItems,activeId,selectedIds}=lastScene;
      indexScene(sceneItems);
      project.publishScene({...lastScene,owner:ctx.areaId,
        activeLabel:labelsById.get(activeId)||null,
        selectedLabels:selectedIds.map(id=>labelsById.get(id)).filter(Boolean),
        select:(id,extend)=>{if(id!=null)project.selectSceneElement?.(null,'scene');setMode('object');modeler.selectObject(id,extend);},
        readComponents:modeler.readComponents,
        retainUVSelection(origin,doc){
          // A UV write reloads every viewport, including inactive edit groups.
          for(const peer of viewportControllers.values()){
            if(peer.project===project)peer.retainUVSelection(origin,doc);
          }
        },
        activeFaceMaterial:modeler.activeFaceMaterial,
        uvMaterials:viewport.uvMaterials,
        uvImageSize:viewport.uvImageSize,
        uvColorImage:viewport.uvColorImage,
        selectComponents:selection=>{
          if(mode!=='edit'||!modeler.selectComponents(selection))return false;
          if(selectedElement!==selection.mode){selectedElement=selection.mode;onChange();}
          project.selectSceneElement?.(null,'uv');return true;
        },
        selectMany:(ids,id)=>{if(ids?.length)project.selectSceneElement?.(null,'scene');setMode('object');modeler.setObjectSelection(ids,id);},
        toggle:id=>{if(mode!=='edit')setMode('object');modeler.toggleVisibility(id);},
        frame:id=>frameSceneObjects([id]),
        frameObjects:frameSceneObjects,
        deleteObjects:inModeling()&&project.document?.source.format==='glb'&&!project.document.source.preservedSurface?requestDeletion:null,
        editObjects:inModeling()&&project.document?.source.format==='glb'&&!project.document.source.preservedSurface?objectActions.fromOutline:null,
        setMaterialSlot:modeler.setMaterialSlot,
        assignMaterial:objectActions.assignItem().enabled?slot=>objectActions.assignItem(slot).run():null,
        materialUsers:viewport.materialUsers(),
        inspectObject:id=>{const info=modeler.inspectObject(id);return info?{...info,meshName:viewport.meshName(id),label:project.document?.paint.objectNames?.[info.label]||info.label}:null;},
        setVisibility:(ids,value)=>{if(mode!=='edit')setMode('object');return modeler.setObjectVisibility(ids,value);},
        transformObject:(id,kind,values,space)=>modeler.transformObject(id,kind,values,space),
        showAll:()=>{if(mode!=='edit')setMode('object');modeler.showAll();},
        toggleCamera:()=>toggleProjectFrame(),
        activateCamera:(id,opts)=>activateCamera(id,opts),
        viewCameraPose:(camera,followProject=false)=>toggleCameraFrame(camera,true,followProject),
        readCamera:()=>viewport.readCamera(),
        inCameraView:()=>!!cameraFrame
      });
    }
    function currentSample(layer){
      if(!sampledBrush||sampledBrush.id!==project.document?.id||sampledBrush.layerId!==layer?.id||
        sampledBrush.foreground!==bridge.foreground()||sampledBrush.layerValues!==JSON.stringify(layer.values))return null;
      return sampledBrush.values;
    }
    function canPickMaterial(layer){
      return shown&&mode==='paint'&&view.dataset.state==='ready'&&!bridge.busy()&&layer?.kind==='paint'&&
        bridge.layerSelection().length===1&&!layerLockOwner(project.document.paint.layers,layer)&&
        layerIsVisible(project.document.paint.layers,layer)&&paintChannels.some(name=>layer.channels[name])&&
        bridge.materialPreview().inspection?.kind!=='mask';
    }
    function currentMaterialFrame(){
      const request=frame?.request,doc=project.document,{inspection}=bridge.materialPreview();
      return !!request&&!!doc&&request.id===doc.id&&request.revision===doc.revision&&!request.operation&&!request.inspectMask&&
        (request.isolatedLayer||null)===(inspection?.id||null);
    }
    function syncPicker(){
      const layer=selectedLayer(project),values=currentSample(layer);
      if(!values)sampledBrush=null;
      const available=canPickMaterial(layer);
      if(picking&&!available){
        picking=false;pickerMessage='';painter.setMode('paint');
      }
      if(picking&&pickerMessage&&currentMaterialFrame())pickerMessage='';
      foreground.value=values?.color||bridge.foreground();
      materialPicker.hidden=mode!=='paint';materialPicker.disabled=!available;
      materialPicker.setAttribute('aria-pressed',String(picking));
      clearSample.hidden=mode!=='paint'||!values||picking;
      const summary=values&&paintChannels.filter(name=>layer.channels[name]).map(name=>
        channelSpecs[name].name+' '+(typeof values[name]==='number'?values[name].toFixed(2):values[name].toUpperCase())).join('　');
      pickerStatus.textContent=picking?pickerMessage||'点击模型表面取样，Esc 取消':mode==='paint'&&summary?'已取样，'+summary:'';
      pickerStatus.title=pickerStatus.textContent;pickerStatus.hidden=!pickerStatus.textContent;status.hidden=!pickerStatus.hidden;
    }
    function setPicking(active){
      if(active===picking||active&&(!canPickMaterial(selectedLayer(project))||painter.isEditing()))return false;
      picking=active;pickerMessage='';painter.setMode(active?'sample':'paint');syncPicker();syncActionHints();
      if(active)view.querySelector('canvas')?.focus({preventScroll:true});
      return true;
    }
    function pickMaterial(hit){
      const layer=selectedLayer(project),doc=project.document;
      const values=canPickMaterial(layer)&&currentMaterialFrame()&&sampleMaterialFrame(frame,hit.u,hit.v);
      if(!values){
        pickerMessage='等待当前材质预览 · Esc 取消';syncPicker();return false;
      }
      sampledBrush={id:doc.id,layerId:layer.id,layerValues:JSON.stringify(layer.values),foreground:bridge.foreground(),values};
      setPicking(false);
      return true;
    }
    const onBlocked=paintObstruction(stage,signal,{project,viewport,addLayer:addPaintLayer,error:ctx.error,
      async switchSlot(name){
        if(await project.focusSurface(name)&&!disposed){
          setMode('view');
          const layer=project.document.paint.layers.find(l=>l.id===project.layerId);
          if(layer?.kind==='paint')setMode('paint');
          else status.textContent='已切至 '+name+'，请选择或新建绘制层';
        }
      }});
    const painter=createSurfaceTools({viewport,onBlocked,host:view,uvHost:controls.dummy,elements,settingsKey:'arachne-area-brush:'+ctx.areaId,preserveUnavailableMode:true,onIdle:()=>void sync().catch(ctx.error),
      context:()=>{
        const doc=project.document,l=selectedLayer(project),origin={id:doc?.id,revision:doc?.revision,layerId:l?.id,target:mode==='paint'?'material':'mask'};
        const ready=!['object','edit'].includes(mode)&&view.dataset.state==='ready',brush=['paint','mask','fill'].includes(mode);
        const target=bridge.propertyTarget(),strokeEnabled=ready&&!!l&&target.layerId===l.id&&!target.multiple&&
          (mode==='paint'?target.target==='material'&&l.kind==='paint':target.target==='mask'&&hasMaterialMask(l))&&
          (!bridge.busy()||bridge.materialStrokes.saving)&&bridge.materialStrokes.accepts(ctx.areaId,origin);
        return {...origin,enabled:ready&&(!bridge.busy()||brush&&strokeEnabled),strokeEnabled,uvEnabled:false,
          wrongTarget:target.multiple||target.layerId!==l?.id||target.target!==(mode==='paint'?'material':'mask'),
        brushMaterial:doc?.source.material,brushColor:bridge.foreground(),sampledMaterial:currentSample(l),maskValue:bridge.maskInk(),maskTarget:['mask','fill'].includes(mode),layer:l?{...l,projectionCurrent:projectionIsCurrent(doc,l),visible:layerIsVisible(doc.paint.layers,l),locked:!!layerLockOwner(doc.paint.layers,l)}:null};},
      preview:(op,origin)=>{
        if(op?.op==='stroke'){bridge.materialStrokes.preview(ctx.areaId,op,origin);return;}
        if(!op&&bridge.materialStrokes.release(ctx.areaId,origin))return;
        if(!bridge.materialStrokes.size&&project.document?.id===origin.id&&project.document.revision===origin.revision)project.draft(op);
      },
      commit:(op,origin)=>{
        if(op.op==='stroke'){bridge.materialStrokes.submit(ctx.areaId,op,origin);return;}
        void project.commands([op],origin).catch(error=>{project.draft(null);ctx.error(error);});
      },
      sample:pickMaterial,place:({center,normal,up},hit)=>{
        const origin=placement;
        if(!origin||origin.layerId!==project.layerId)return;
        const previous=project.document.paint.layers.find(l=>l.id===origin.layerId)?.projector;
        if(!previous)return;
        const projector={...previous,center,normal,up};
        void bridge.validateSurface(hit,origin).then(()=>project.commands([{op:'update',id:origin.layerId,patch:{projector}}],origin))
          .then(()=>{placement=null;setMode('view');}).catch(ctx.error);
      },isHandHeld:()=>false,uvClip:()=>null
    });
    bindGesture(view,'viewport.brush',async(value,play,signal,issue)=>{
      const doc=project.document;
      if(doc.source.material!==value.slot||!doc.paint.layers.some(l=>l.id===value.layer))
        throw Error('材质或目标图层不匹配');
      const tool=value.plane==='mask'?'mask':'paint';
      project.selectLayer(value.layer);
      await chooseMode(tool);
      signal.throwIfAborted();
      if(mode!==tool)throw Error('不能进入所需的绘制模式');
      await painter.replayStroke(value,play,signal,issue);
    });
    const brushBinding=createBrushBinding({project,painter,onApplied:settings=>{elements['brush-mirror-enabled'].checked=settings.mirror;}});
    let channelFrame=null,displayedChannel='';
    function displayModeChanged(){syncRenderPreview();syncPreviewStatus();bridge.viewportDisplayChanged?.();}
    const sidebarChoices=bar=>[...bar.querySelectorAll('button[data-value]')].map(b=>[b.dataset.value,b.title]);
    const tools=sidebarChoices(modelTools.rail),operations=sidebarChoices(modelTools.options);
    const makeMeshSidebar=state=>createModelViewportSidebar({stage,areaId:ctx.areaId,project,bridge,viewport,state,onChange,error:ctx.error,
      read:()=>({modeling:inModeling(),edit:mode==='edit',locked:view.dataset.state!=='ready'||bridge.busy()||!!modelState?.dragging,
        tool:viewportTool,operation:boxOperation,tools,operations,projection:view.dataset.projection||'perspective',hasSelection:!!modelState?.hasTransformTarget}),
      readItem:order=>{
        if(mode==='edit'){
          const position=modelState?.hasTransformTarget&&modeler.selectionOrigin();
          return position?{position,label:'所选元素中心',editable:false}:null;
        }
        const id=modelState?.activeId,info=id!=null&&modeler.inspectItem(id,order);
        return info?{...info,key:JSON.stringify([projectId,info.binding,id]),label:project.document?.paint.objectNames?.[info.label]||info.label,editable:true}:null;
      },
      beginField:(target,kind,index,order)=>modeler.beginItemField(target.id,kind,index,order),
      setLock:(target,bit,value)=>project.commands([{op:'sceneCollections',action:'setTransformLock',key:target.lockKey,bit,value}],project.origin(),{rebase:true}),
      readView:()=>({...viewport.readViewSettings(),cameraFrame,cameraLocked,canLockCamera:cameraFrame&&projectCameraView,
        distanceSuffix:['glb','gltf'].includes(project.document?.source.format)?' m':'',
        cursor:project.document?.paint.sceneCursor??[0,0,0],showMarks:!view.hasAttribute('data-hide-annotations')}),
      changeView:(key,value)=>{
        if(key==='cameraLock'){if(cameraFrame&&projectCameraView){cameraLocked=value;syncCameraFrame();}}
        else if(key==='annotations')view.toggleAttribute('data-hide-annotations',!value);
        else viewport.setViewSetting(key,value);
        onChange();
      },
      moveCursor:(axis,value)=>{
        if(!Number.isFinite(value))throw Error('请输入有效坐标');
        const position=[...(project.document?.paint.sceneCursor??[0,0,0])];position[axis]=value;
        return saveSceneCursor(position);
      },
      readCollections:()=>{
        const data=project.document?.paint.sceneCollections;
        return (data?.collections??[]).map(({id,name})=>{
          const ids=collectionObjectIds(data,id,modelState?.sceneItems??[]);
          return {id,name,visible:ids.some(key=>modelState.visibility.get(key)==='visible'),
            disabled:!ids.length||!!modelState?.dragging||collectionEffectiveFlags(data,id).excluded};
        });
      },
      setCollectionVisible:(id,visible)=>modeler.setObjectVisibility(collectionObjectIds(project.document?.paint.sceneCollections,id,modelState?.sceneItems??[]),visible),
      setTool:value=>activateTool(value,false),setOperation:value=>{boxOperation=value;syncToolUI();onChange();},navigate
    });
    // Mesh transforms and scene-element controls share one N-panel and its layout.
    // Only retain N-panel settings across panel swaps. Replaying the entire
    // initial viewport state here would overwrite fresh display and tool choices.
    const sidebarState=Object.fromEntries(Object.entries(state).filter(([key])=>key.startsWith('sidebar')||key==='rotationOrder'));
    let panel,meshPanel,sidebarEvents;
    function syncSidebar(){
      const mesh=inModeling()&&!project.sceneElement;
      if(!panel||mesh!==meshPanel){
        if(panel){
          Object.assign(sidebarState,panel.getState());
          sidebarEvents.abort();panel.dispose();
        }
        meshPanel=mesh;sidebarEvents=new AbortController();
        panel=mesh?makeMeshSidebar(sidebarState):makeSceneSidebar(sidebarState,sidebarEvents.signal);
        for(const select of stage.querySelectorAll('.editor-sidebar select'))enhanceSelectMenu(select);
      }else if(mesh)panel.refresh();else panel.sync();
    }
    sidebar={refresh:syncSidebar,sync:syncSidebar,refreshView(){if(meshPanel)panel.refreshView();else syncSidebar();},
      isOpen:()=>panel?.getState().sidebarOpen===true,toggle(){syncSidebar();panel.toggle();},
      getState:()=>({...sidebarState,...panel?.getState()}),dispose(){sidebarEvents?.abort();panel?.dispose();}};
    syncSidebar();
    display=createViewportDisplayControls({ctx,view,viewport,isModeling:inModeling,mergeOrMove,isEditing:()=>modeler.isDragging()||painter.isEditing(),
      openRenderSettings:()=>bridge.renderSettings?.openSettings(),renderPlayback:pauseRender,
      onMode:displayModeChanged,
      change:({mode,channel,xray,wireCreases,overlays,faceOrientation,axis:showAxis,transform})=>{
        const next=frame&&!frame.request.inspectMask?channel:'';
        if(next!==displayedChannel||next&&channelFrame!==frame){
          displayedChannel=viewport.showChannelPreview(next?frame:null,next)?next:'';
          channelFrame=displayedChannel?frame:null;
          if(displayedChannel)view.dataset.inspectedChannel=displayedChannel;
          else delete view.dataset.inspectedChannel;
        }
        viewport.setDisplay(mode,xray,!!frame?.request.inspectMask||!!displayedChannel,wireCreases,faceOrientation);
        viewport.setOverlays(overlays);
        toolOverlays=overlays;transformHandles=transform;syncHandles();
        axis.hidden=!showAxis;nav.hidden=!showAxis;
      }
    });
    // Camera events reuse the project snapshot until membership or flags change.
    function sceneRestrictions(doc){
      const source=doc?.paint?.sceneCollections;
      if(!restrictionLists||source!==restrictionSource||doc?.revision!==restrictionRevision){
        const {excluded,unselectable,holdout}=sceneRestrictionIndex(source);
        restrictionLists={excluded:[...excluded],unselectable:[...unselectable],holdout:[...holdout]};
        restrictionSource=source;restrictionRevision=doc?.revision;
      }
      return restrictionLists;
    }
    display.refresh();
    function syncRenderPreview(retry=false){
      const doc=project.document;
      const enabled=shown&&!previewingMesh&&display?.tracing&&doc?.id===projectId&&view.dataset.state==='ready';
      const sampling=bridge.renderSettings?.readViewportSampling?.()||viewportSamplingDefaults;
      const suspended=enabled&&(!!display.channel||!!bridge.materialPreview().inspection||modeler.isDragging()||painter.isEditing()||marquee.isDragging());
      const warm=!enabled&&shown&&!previewingMesh&&doc?.id===projectId&&view.dataset.state==='ready'&&
        !display.channel&&!display.tracing;
      const rig=(enabled||warm)&&display.projectLighting?{
        lighting:doc.paint.renderLighting||null,appearance:doc.paint.renderAppearance||null,
        transparent:bridge.renderSettings?.read().transparent===true,
        ...(projectCameraView&&doc.paint.renderCamera&&doc.paint.renderOptics?.enabled?
          {optics:doc.paint.renderOptics,focusTarget:doc.paint.renderCamera.target}:{})
      }:null;
      if(enabled)view.dataset.renderLighting=rig?'project':'viewport';else delete view.dataset.renderLighting;
      const {excluded,holdout}=sceneRestrictions(doc);
      const restrictions={excluded,holdout};
      viewport.setRenderPreview({enabled,warm,paused:renderPaused,suspended,interacting:navigating||wheelTimer!==null,
        sampling,project:rig,restrictions},retry);
    }
    const unsubscribeRenderSettings=bridge.renderSettings?.subscribe(syncCameraFrame);
    function syncPreviewStatus(){
      syncRenderPlayback();
      const {inspection,status:preview}=bridge.materialPreview(),trace=viewport.renderPreviewState();
      const rendered=display.tracing&&!display.channel&&trace?.phase!=='off'&&trace;
      const textured=!['solid','wire'].includes(display.mode);
      const text=rendered?trace.text:textured?materialPreviewText(frame,inspection,preview,project.document?.revision):'';
      const label=display.backendLabel&&inModeling()&&!inspection?[display.backendLabel,text].filter(Boolean).join('　'):text;
      resolution.textContent=bridge.materialStrokes.size?`${label}${label?'　':''}${bridge.materialStrokes.size} 笔待保存`:label;
      if(display.channel&&!inspection&&view.dataset.state==='ready')
        status.textContent=(displayedChannel?'通道 ':'等待通道 ')+channelSpecs[display.channel].name;
      else if(['paint','mask','fill'].includes(mode)&&view.dataset.state==='ready'&&selectedLayer(project)){
        const layer=selectedLayer(project);
        status.textContent=(mode==='paint'?'材质绘制':'蒙版')+'　'+layer.name+(mode!=='paint'&&layer.maskEnabled===false?'（已停用）':'');
      }
      else if(!inModeling()&&!placement&&view.dataset.state==='ready')
        status.textContent=rendered?'路径追踪':display.backendLabel&&!inspection?display.backendLabel:textured&&frame?'实时材质':textured?textureMessage:'';
      else if(inModeling())showModelStatus();
      status.title=status.textContent;
      resolution.title=rendered?[trace.text,view.dataset.gpuBackend&&'图形后端 '+view.dataset.gpuBackend].filter(Boolean).join('\n'):preview?.message||'';
      retry.hidden=rendered?!trace.retry:!(preview?.error||preview?.phase==='error');
    }
    elements['brush-mirror-enabled'].onchange=()=>{const settings=painter.getSettings();painter.setSettings({...settings,mirror:elements['brush-mirror-enabled'].checked});onChange();};
    function syncSceneCursor(){
      const saved=project.document?.paint.sceneCursor;
      const position=inModeling()?(saved||[0,0,0]):null;
      viewport.setSceneCursor(position);
      const next=JSON.stringify(saved||null);
      if(next!==cursorKey){cursorKey=next;modeler.syncPivot();sidebar?.refreshView();}
    }
    function canPlaceCursor(){
      return inModeling()&&view.dataset.state==='ready'&&!bridge.busy()&&!modeler.isDragging()&&
        !painter.isEditing()&&!marquee.isArmed()&&!focusGesture.armed()&&!regionGesture.armed();
    }
    async function saveSceneCursor(position){
      if(!canPlaceCursor())return;
      const previous=project.document?.paint.sceneCursor||null;
      if(JSON.stringify(previous)===JSON.stringify(position))return;
      await project.commands([{op:'sceneCursor',position}],project.origin());
    }
    function openCursorMenu(){
      if(!canPlaceCursor())return false;
      const anchor=cursorButton.getBoundingClientRect(),selected=modeler.selectionOrigin();
      cursorMenu.open({clientX:anchor.left,clientY:anchor.bottom},'三维游标',[
        {label:'游标方向对齐选中项',icon:'pivot',enabled:!!selected,run:()=>{modeler.alignCursor();onChange();}},
        {label:'重置游标方向',icon:'pivot',run:()=>{modeler.alignCursor(true);onChange();}},
        {label:'游标到选中项',icon:'focus',enabled:!!selected,run:()=>saveSceneCursor(selected)},
        {label:'游标到世界原点',icon:'pivot',enabled:!!project.document?.paint.sceneCursor,run:()=>saveSceneCursor(null)}
      ]);
      return true;
    }
    function openNameSelection(){
      const doc=project.document,binding=modelState.binding;
      const dialog=el('div','paint-form-dialog'),form=el('form'),header=el('header'),body=el('div','paint-form-content'),footer=el('footer');
      dialog.setAttribute('aria-label','按名称选择');
      header.append(el('h2','','按名称选择'));
      const label=el('label','','名称包含'),input=el('input'),count=el('output'),submit=el('button','','选择匹配物体');
      input.type='search';input.autofocus=true;submit.type='submit';
      label.append(input);body.append(label,count);footer.append(button('取消',()=>dialog.hidePopover()),submit);
      form.append(header,body,footer);dialog.append(form);document.body.append(dialog);
      const matches=()=>{
        if(!input.value.trim()||!canBoxSelect()||mode!=='object'||project.document?.id!==doc.id||modelState.binding!==binding)return [];
        const visible=modelState.sceneItems.filter(item=>modelState.visibility.get(item.id)==='visible');
        return filterSearch(visible,searchTerms(input.value),item=>project.document.paint.objectNames?.[item.label]||item.label).map(item=>item.id);
      };
      input.oninput=()=>{const n=matches().length;count.textContent='匹配 '+n+' 个可见物体';submit.disabled=!n;};
      form.onsubmit=event=>{
        event.preventDefault();const ids=matches();
        if(ids.length)modeler.setObjectSelection(ids,ids.includes(modelState.activeId)?modelState.activeId:ids[0]);
        dialog.hidePopover();
        view.querySelector("canvas")?.focus({preventScroll:true});
      };
      const close=()=>dialog.remove();
      signal.addEventListener('abort',close,{once:true});
      dialog.onbeforetoggle=e=>{
        if(e.newState==='closed'){
          signal.removeEventListener('abort',close);
          queueMicrotask(close);
        }
      };
      input.oninput();openInlineForm(dialog,selectButton,input);
    }
    function selectionItems(){
      const edit=mode==='edit';
      const apply=action=>()=>{action();view.querySelector('canvas')?.focus({preventScroll:true});};
      const change=(action,label,keys,shortcut='')=>({label,keys,shortcut,icon:'marquee',
        enabled:(action==='boundary'||!!modelState.elementCount)&&modelState.topologyState==='ready',run:apply(()=>modeler.selectNeighborhood(action))});
      return [
        {label:'全选',icon:'marquee',shortcut:'A',run:apply(()=>modeler.selectAll())},
        {label:'取消选择',icon:'close',shortcut:'Alt A',run:apply(()=>modeler.selectAll(false))},
        {label:'反选',icon:'invert',shortcut:'Ctrl I',run:apply(()=>modeler.invertSelection())},
        null,...shapeTools.map(([kind,label,icon,shortcut])=>({label,icon,shortcut,run:apply(()=>{if(!marquee.isArmed())marquee.toggle(kind,lastPointer);})})),null,
        edit?{label:'选择关联',icon:'shader',shortcut:'Ctrl L',enabled:!!modelState.elementCount,run:apply(()=>modeler.selectLinked())}
          :{label:'按名称选择',icon:'search',run:openNameSelection},
        ...(!edit||selectedElement==='face'?[{label:edit?'选择同材质面':'选择同材质物体',icon:'material',shortcut:'Shift G',
          keys:'select similar material 相同材质 按材质选择',enabled:edit?!!modelState.elementCount:Number.isInteger(modelState.activeId)&&!project.sceneElement,
          run:apply(()=>modeler.selectSameMaterial())}]:[]),
        ...(edit?[null,change('grow','扩大选择','select more 扩选','Ctrl +'),change('shrink','缩小选择','select less 收缩','Ctrl −')]:[]),
        ...(edit&&selectedElement==='edge'?[change('boundary','选择开口边界','select boundary edges 非流形边 开放边'),change('loop','选择循环边','edge loop 边循环','Alt 左键'),change('ring','选择并联边','edge ring 边环','Ctrl Alt 左键')]:[])
      ];
    }
    function openSelectionMenu(){
      if(!canBoxSelect())return false;
      const anchor=selectButton.getBoundingClientRect();
      selectionMenu.open({clientX:anchor.left,clientY:anchor.bottom},null,selectionItems());
      return true;
    }
    registerEditorCommands(ctx,signal,()=>view.querySelector('canvas')?.focus({preventScroll:true}),()=>{
      if(disposed||view.dataset.state!=='ready'||bridge.busy()||modeler.isDragging()||painter.isEditing())return [];
      const items=[['视图',viewItems()]];
      if(inModeling()&&modelState){
        if(!project.sceneElement){
          const menu=meshItems();
          items.push([mode==='object'?'物体':'网格',menu]);
          if(mode==='object'||mode==='edit'){
            const guides=[];
            for(const [type,element] of [['extrude','face'],['inset','face'],['bevel','edge'],['loop','edge'],['vertexBevel','vertex'],['weld','vertex']]){
              const label=meshLabels[type];
              if(menu.some(item=>item?.enabled!==false&&item?.label===label))continue;
              const selected=!!modelState.selectedIds.length;
              const need=type==='loop'?'选择一条边':element==='face'?'选择面':element==='edge'?'选择边':'选择顶点';
              const reason=!selected?'先在视口选择网格物体':mode==='object'?'进入编辑模式，再'+need:'编辑模式，需'+need;
              guides.push({label,enabled:false,reason,prepare:()=>{
                if(selected&&mode==='object')setMode('edit');
                if(mode==='edit'&&selectedElement!==element)chooseElement(element);
                status.textContent=label+'　'+(mode==='edit'?need:reason);
              }});
            }
            items.push(['网格',guides]);
          }
        }
        if(mode==='object'&&!project.sceneElement&&modelState.selectedIds.length)
          items.push(['着色',shadingMenu(project,modelState.selectedIds,project.origin())]);
        if(canBoxSelect())items.push(['选择',selectionItems()]);
        if(!project.sceneElement)items.push(['吸附',snapping.items()]);
        if(mode==='edit'&&!project.sceneElement)items.push(['比例编辑',[
          {label:proportional.read().enabled?'关闭比例编辑':'开启比例编辑',icon:'proportional',shortcut:'O',run:proportional.toggle},
          ...proportional.items()
        ]]);
        if(!addButton.disabled)items.push(['添加',addItems()]);
      }
      if(!inModeling())items.push(['材质',[
        {label:'材质画笔',keys:'笔刷 paint brush',enabled:selectedLayer(project)?.kind==='paint',
          run:()=>chooseMode('paint'),reason:'先选择绘制层或新建材质绘制层',
          prepare:()=>{status.textContent='请在材质图层中选择绘制层，或点击上方的 ＋ 材质绘制层';}},
        {label:'材质取样',keys:'吸管 sample',enabled:!materialPicker.disabled,run:()=>materialPicker.click()}
      ]]);
      return items;
    });
    const gestureHud=el('div','viewport-gesture-hud');gestureHud.hidden=true;stage.append(gestureHud);
    function finishRightGesture(commit){
      if(!rightGesture)return;
      const done=rightGesture;rightGesture=null;done.releaseKeys();
      if(view.hasPointerCapture(done.pointer))view.releasePointerCapture(done.pointer);
      gestureHud.hidden=true;syncActionHints();
      suppressContextUntil=performance.now()+250;
      if(commit){
        if(done.kind==='env')display.setSceneSettings({...done.startSettings,rotation:done.lastRot});
        else if(done.kind==='brush'){painter.setSettings(done.last,{persist:true});onChange();}
      }else if(done.kind==='env'){
        display.previewSceneSettings(done.startSettings);
      }else if(done.kind==='brush'){
        painter.setSettings(done.start,{persist:false});
      }
    }
    signal.addEventListener('abort',()=>finishRightGesture(false),{once:true});
    view.addEventListener('pointerdown',event=>{
      if(!inModeling()&&event.button===2&&event.target.matches('canvas')&&view.dataset.state==='ready'&&!painter.isEditing()){
        if(event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
          const startSettings=display.getSceneSettings();
          const startRot=startSettings.rotation??0;
          rightGesture={kind:'env',pointer:event.pointerId,startX:event.clientX,startSettings,startRot,lastRot:startRot,releaseKeys:adjustmentKeys(view,finishRightGesture)};
          event.preventDefault();event.stopImmediatePropagation();
          view.setPointerCapture(event.pointerId);
          gestureHud.textContent='环境光旋转 '+Math.round(startRot)+'°';gestureHud.hidden=false;
          return;
        }
        if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&!event.altKey&&(mode==='paint'||mode==='mask')){
          const start=painter.getSettings();
          const startRadius=Number.isFinite(start.worldRadius)?start.worldRadius:.14;
          const startHardness=Number.isFinite(start.hardness)?start.hardness:1;
          rightGesture={kind:'brush',pointer:event.pointerId,startX:event.clientX,startY:event.clientY,start,startRadius,startHardness,last:start,motion:relativeMotion(event),releaseKeys:adjustmentKeys(view,finishRightGesture)};
          event.preventDefault();event.stopImmediatePropagation();
          view.setPointerCapture(event.pointerId);
          syncActionHints();gestureHud.textContent='笔刷半径 '+startRadius.toFixed(3)+'　硬度 '+startHardness.toFixed(2);gestureHud.hidden=false;
          return;
        }
      }
      const place=event.button===2&&event.shiftKey||event.button===0&&!event.altKey&&viewportTool==='cursor';
      if(!place||!event.target.matches('canvas')||!canPlaceCursor())return;
      event.preventDefault();event.stopImmediatePropagation();
      cursorPointer=event.pointerId;view.setPointerCapture(cursorPointer);event.target.focus({preventScroll:true});
      const position=viewport.cursorPointAt(event.clientX,event.clientY);
      if(position)void saveSceneCursor(position).catch(ctx.error);
    },{capture:true,signal});
    view.addEventListener('pointermove',event=>{
      if(!rightGesture||event.pointerId!==rightGesture.pointer)return;
      event.preventDefault();event.stopImmediatePropagation();
      if(rightGesture.kind==='env'){
        const rot=(((rightGesture.startRot+(event.clientX-rightGesture.startX)*0.6)%360)+360)%360;
        const rounded=Math.round(rot);
        rightGesture.lastRot=rounded;
        display.previewSceneSettings({...rightGesture.startSettings,rotation:rounded});
        gestureHud.textContent='环境光旋转 '+rounded+'°';
      }else if(rightGesture.kind==='brush'){
        const {dx,dy}=rightGesture.motion(event);
        const worldRadius=Number(Math.max(.02,Math.min(.65,rightGesture.startRadius*Math.exp(dx*0.008))).toFixed(3));
        const hardness=Number(Math.max(0,Math.min(1,rightGesture.startHardness-dy*0.004)).toFixed(2));
        rightGesture.last={...rightGesture.start,worldRadius,hardness};
        painter.setSettings(rightGesture.last,{persist:false});
        gestureHud.textContent='笔刷半径 '+worldRadius.toFixed(3)+'　硬度 '+hardness.toFixed(2);
      }
    },{capture:true,signal});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])view.addEventListener(type,event=>{
      if(rightGesture&&event.pointerId===rightGesture.pointer){
        finishRightGesture(type==='pointerup');
        event.stopImmediatePropagation();
        return;
      }
      if(event.pointerId!==cursorPointer)return;
      if(view.hasPointerCapture(cursorPointer))view.releasePointerCapture(cursorPointer);cursorPointer=null;event.stopImmediatePropagation();
    },{capture:true,signal});
    view.addEventListener('dblclick',event=>{
      if(!event.target.matches('canvas')||(mode!=='object'&&mode!=='view')||!canDragView()||bridge.busy())return;
      const hit=viewport.pickSceneHelper(event);
      if(hit?.kind==='camera'){
        event.preventDefault();event.stopPropagation();
        void activateCamera(hit.id,{enterView:true,toggleIfActive:false}).catch(ctx.error);
      }
    },{signal});
    view.addEventListener('contextmenu',event=>{
      if(performance.now()<suppressContextUntil||rightGesture){event.preventDefault();return;}
      if(!event.target.matches('canvas')||(!inModeling()&&mode!=='view'))return;
      event.preventDefault();
      if(event.shiftKey||event.altKey||!canDragView()||bridge.busy()||marquee.isArmed())return;
      const helperHit=(mode==='object'||mode==='view')?viewport.pickSceneHelper(event):null;
      if(helperHit?.kind==='camera'){
        project.selectSceneElement?.(helperHit,'viewport');
        const camLabel=helperHit.id==='main'?'主摄像机':(project.document?.paint.renderBookmarks||[]).find(b=>b.id===helperHit.id)?.name||'摄像机';
        viewportMenu.open(event,'摄像机 · '+camLabel,[
          {label:'设为活动摄像机并查看',icon:'renderCamera',shortcut:'Ctrl+0',run:()=>activateCamera(helperHit.id,{enterView:true,toggleIfActive:false})},
          {label:'对齐活动摄像机到当前视角',icon:'focus',shortcut:'Ctrl+Alt+0',run:()=>alignActiveCameraToView()},null,
          {label:cameraFrame?'退出相机视图':'进入相机视图',icon:'renderCamera',shortcut:'小键盘 0',enabled:!frameButton.disabled,run:()=>toggleProjectFrame()}
        ]);
        return;
      }
      const items=[];
      let title='视口';
      if(mode==='object'){
        if(modeler.pick(event,true)){
          title=modelState.selectedIds.length>1?'已选 '+modelState.selectedIds.length+' 个物体':'物体';
          if(modelState.selectedIds.length)items.push(...shadingMenu(project,modelState.selectedIds,project.origin()),null);
          items.push({label:'进入编辑模式',icon:'editMode',shortcut:'Tab',run:()=>setMode('edit')},
            ...objectActions.items(),moveItem(),null,
            {label:'聚焦所选物体',icon:'focus',run:()=>navigate('focus')},
            {label:'隐藏所选物体',icon:'hidden',shortcut:'H',run:()=>modeler.hideSelection()},null,{label:'形变与简化',icon:'smooth',children:meshActions(['geometryNodes','autoBevel','decimate','curveDeform','shrinkwrap'])},
        ...meshActions(['bisect','knifeProject','solidify','mirror','array','difference','union','intersection','subdivide','weightedNormals','voxel']),null,deletionAction(),null);
        }
        items.push(revealAction());
      }else if(mode==='edit'){
        if(!modelState.elementCount)modeler.pick(event,true);
        const [element,label]=elementModes.find(([value])=>value===selectedElement);
        title=label+' · 已选 '+modelState.elementCount;
        items.push(...objectActions.items(),null,...meshActions({vertex:['weld','vertexBevel'],edge:['bevel','gridFill','loop'],face:['extrude','inset']}[element]),
          {label:'选择关联',icon:'shader',shortcut:'Ctrl L',enabled:!!modelState.elementCount,run:()=>modeler.selectLinked()},
          {label:'聚焦所选元素',icon:'focus',enabled:!!modelState.elementCount,run:()=>navigate('focus')},null,
          deletionAction(),{label:'返回物体模式',icon:'objectMode',shortcut:'Tab',run:()=>setMode('object')});
      }
      items.push({label:'适应整个模型',icon:'fit',run:()=>navigate('fit')});
      view.querySelector('canvas').focus({preventScroll:true});
      viewportMenu.open(event,title,items);
    },{signal});
    async function chooseMode(next){
      if(!['paint','mask','fill'].includes(next)){setMode(next);return;}
      try{
        if(await bridge.selectSurfaceTarget(project.layerId,next)){setMode(next);return;}
      }catch(error){ctx.error(error);}
      modes.value=mode;syncSelectMenu(modes);
    }
    brushPalette(view,{signal,painter,bridge,world:true,
      mode:()=>!picking&&!rightGesture&&performance.now()>=suppressContextUntil?mode:null,
      changed:()=>{sampledBrush=null;syncPicker();project.notifyView('paintColors');},
      tools:()=>[
        ...(mode==='paint'?[['材质取样',()=>setPicking(true)]]:[]),
        ['二维绘制',bridge.openTexturePaint],['查看',()=>setMode('view')]
      ]});
    function reconcilePaintTarget(){
      if(!['paint','mask','fill'].includes(mode)||painter.isEditing())return;
      const plane=paintPlane(project,bridge);
      const next=plane==='mask'&&mode==='fill'?'fill':plane;
      if(next!==mode)setMode(next);
    }
    function setMode(next){
      if(next!==mode&&surfaceTools?.active()){modes.value=mode;syncSelectMenu(modes);return;}
      if(next!==mode&&mode==='view'&&viewport.pickedSurface()){viewport.select(null);project.notifyView('surfacePick');}
      if(modeler.isDragging()||painter.isEditing()){modes.value=mode;syncSelectMenu(modes);return;}
      marks.cancel();marquee.cancel();viewportMenu.close();snapping.close();proportional.close();cursorMenu.close();selectionMenu.close();viewMenu.close();addMenu.close();meshMenu.close();
      if(mode!==next){redoPanel.close();lastPanel.close();weld.close();moveMenu?.close();}
      modeGeneration++;mode=next;modes.value=next;picking=false;pickerMessage='';syncSelectMenu(modes);painter.setMode(['paint','mask','fill','place'].includes(mode)?mode:'orbit');
      if(view.dataset.state==='ready'){
        if(['object','edit','sculpt','retopo'].includes(mode)){
          const requested=selectedElement;
          modeler.open(viewport.modelingContext(),project.document.id);
          modeler.setMode(mode==='retopo'?'sculpt':mode,requested);
          modeler.setTool(tool.value);modeler.setOrientation(orientation.value);modeler.setPivot(transformPivot.value);
        }
        else modeler.close();
      }
      foreground.hidden=mode!=='paint';visible(maskInk,['mask','fill'].includes(mode));controls.bar.hidden=!['paint','mask'].includes(mode);visible(component,mode==='edit');visible(tool,inModeling());visible(orientation,inModeling());visible(transformPivot,inModeling());snapping.sync(inModeling(),!!modelState?.dragging||!!project.sceneElement);cursorButton.hidden=selectButton.hidden=boxSelect.hidden=!inModeling();selectButton.disabled=boxSelect.disabled=!canBoxSelect();syncPicker();onChange();
      addButton.hidden=meshButton.hidden=!inModeling();
      meshButton.textContent=meshButton.title=mode==='edit'?'网格':'物体';
      sculptBar.hidden=mode!=='sculpt';mirrorEditButton.hidden=mode!=='edit';syncMerge();
      if(mode==='sculpt'&&view.dataset.state==='ready'){
        sculptUpdate();status.textContent='拖动雕刻　Shift 平滑　Ctrl 反向　Esc 取消笔触';
      }
      retopo?.dispose();retopo=null;
      retopoBar.hidden=mode!=='retopo';
      if(mode==='retopo'&&view.dataset.state==='ready'){
        const context=modeler.retopoContext(),id=project.document.id+':'+context.context.modelSha256;
        if(draftMesh?.id!==id)draftMesh={id,history:[],value:{points:[],quads:[],strip:[]}};
        cut.setAttribute('aria-pressed','false');snapRetopo.setAttribute('aria-pressed','true');
        retopo=retopoTool(context,draftMesh,message=>status.textContent=message);
      }
      openTexture.hidden=createPaintLayer.hidden=inModeling()||mode==='sculpt'||mode==='retopo';
      display.refresh();syncToolUI();syncHandles();syncSceneCursor();syncRenderPreview();
    }
    if(surfaceMenu)surfaceTools=mountSurfaceTools({
      ctx,bridge,stage,view,viewport,frame:()=>frame,draw:drawPreviewChannel,signal,setMode,
      canStart:()=>shown&&view.dataset.state==='ready'&&!bridge.busy()&&!painter.isEditing()&&!modeler.isDragging()
    });
    function releaseFrame(){
      if(!frame)return;
      const wasMask=!!frame.request.inspectMask;
      frame=null;delete view.dataset.materialInspection;
      viewport.showLivePaint(null);
      if(wasMask||displayedChannel)display.refresh();
    }
    function applyFrame(current){
      if(view.dataset.state!=='ready'||current===frame)return;
      if(!current){
        if(frame?.request.inspectMask||frame?.request.isolatedLayer)releaseFrame();
        return;
      }
      if(current.request.id!==projectId||current.request.textureSet!==renderDocument(project.document).textureSetName)return;
      const shadeChanged=!!frame?.request.inspectMask!==!!current.request.inspectMask;
      const samePixels=current.pixels===frame?.pixels;
      viewport.showLivePaint(current.pixels,current.request.size,null,{revision:current.request.revision,draft:!!current.request.operation,samePixels,cacheFrame:current.request.operation?null:current});
      frame=current;
      surfaceTools?.refresh();
      if(shadeChanged||display.channel&&!samePixels)display.refresh();
      view.dataset.materialInspection=current.request.inspectMask?'mask':current.request.isolatedLayer?'layer':'';
    }
    async function sync(reselect=false){
      const doc=project.document;if(disposed||!doc)return;
      redoPanel.sync(doc);
      createPaintLayer.disabled=!bridge.canAddMaterialLayer();
      const picked=mode==='view'&&viewport.pickedSurface();
      const label='＋ 材质绘制层';
      if(createPaintLayer.textContent!==label)createPaintLayer.textContent=label;
      createPaintLayer.title='为「'+(picked?.name||doc.source.material)+'」新建绘制层';
      if(projectId!==doc.id||modelSource!==doc.source.reviewSource){
        resetNumeric();
        marks.clear();modelSource=doc.source.reviewSource;
        rememberView();
        const savedView=projectViews.read(doc.id);
        if(projectId!==doc.id)previousMesh=null;
        const wasEmpty=projectId===doc.id&&view.dataset.meshes==='0';
        const hadMeshes=projectId===doc.id&&Number(view.dataset.meshes)>0;
        surfaceToRestore=savedView?.surface;
        // A compatible GLB update keeps node and material-slot identities. Carry
        // the live pick through update/undo, and verify its source label on load.
        if(picked&&picked.projectId===doc.id&&doc.source.format==='glb')
          surfaceToRestore={...picked,binding:doc.source.files[doc.source.reviewSource]};
        returnCamera=savedView?.returnCamera||null;
        cameraFrame=savedView?.cameraFrame===true&&!!returnCamera;
        cameraLocked=false;framePan=[0,0];frameZoom=1;
        projectCameraView=cameraFrame&&savedView?.projectCameraView===true;
        projectCameraKey='';renderPaused=savedView?.renderPaused===true;
        marquee.cancel();regionGesture.cancel();focusGesture.cancel();placement=null;
        projectId=doc.id;lastScene=null;frame=null;revision=-1;navigating=false;delete view.dataset.materialInspection;
        displayedChannel='';channelFrame=null;delete view.dataset.inspectedChannel;retopo?.dispose();retopo=null;
        const isolation=modeler.close();
        const task=loading=viewport.loadProject(renderDocument(doc));
        syncRenderPreview();
        try{
          await task;
          if(disposed||task!==loading||doc.id!==project.document?.id||view.dataset.state!=='ready')return;
          viewport.setActive(shown);
          if(wasEmpty&&view.dataset.meshes!=='0'&&!cameraFrame)viewport.fit();
          else if(savedView?.camera)viewport.applyCamera(savedView.camera);else if(state.direction)viewport.direction(state.direction);
          syncProjectCamera();
          syncCameraFrame();
          // Camera and light positions are available only after helper sync.
          if(view.dataset.meshes==='0'&&!cameraFrame&&(hadMeshes||!savedView?.camera))viewport.fit();
          display.refresh();displayModeChanged();revision=doc.revision;
          const opened=modeler.open(viewport.modelingContext(),doc.id,isolation,mode==='edit');
          if(mode==='edit'&&!opened?.pendingEdit&&modelState?.activeId==null)mode='object';
          const surface=surfaceToRestore;surfaceToRestore=null;
          if(mode==='view'&&!viewport.pickedSurface()&&surface&&surface.binding===doc.source.files?.[doc.source.reviewSource]){
            const object=modeler.inspectObject(surface.objectId);
            if(object?.visible&&(surface.sourceLabel===undefined||surface.sourceLabel===object.label)&&object.materials.some(slot=>slot.name===surface.name)){
              viewport.select(surface.name,object.label,object.id);
              project.notifyView('surfacePick');
            }
          }
          setMode(mode);
          await sync(reselect);
          animation.ready();
        }catch(error){ctx.error(error);}
        return;
      }
      if(view.dataset.state!=='ready')return;
      reconcilePaintTarget();
      viewport.setTextureView(ctx.workspaceName==='material'?project.textureView:null);
      const renderDoc=renderDocument(doc);
      display.setChannels(viewport.inspectionChannels(renderDoc.paint));
      syncSceneCursor();
      {
        const {excluded,unselectable}=sceneRestrictions(doc);
        viewport.setExcludedObjects(excluded);
        modeler.setSceneRestrictions({excluded,unselectable});
      }
      if(view.dataset.activeMaterial!==doc.source.material){
        sampledBrush=null;view.dataset.activeMaterial=doc.source.material;
      }
      if((doc.revision!==revision||activeSlot!==renderDoc.source.material)&&!modeler.isDragging()&&!painter.isEditing()){
        if(activeSlot!==renderDoc.source.material){releaseFrame();activeSlot=renderDoc.source.material;}
        marquee.cancel();revision=doc.revision;viewport.syncDocument(renderDoc);modeler.syncDocument();
      }
      syncViewportSceneHelpers();
      brushBinding.sync(reselect);
      syncMaskInk();
      if(!shown)return;
      const {frame:current,inspection}=bridge.materialPreview();
      applyFrame(current);syncPicker();painter.render();syncInspectionControl(exitInspection,inspection,doc);
      syncRenderPreview();syncPreviewStatus();ctx.title.textContent=doc.name;
    }
    function navigate(command){
      if(!command||view.dataset.state!=='ready'||modeler.isDragging()||painter.isEditing())return false;
      return navigateView(viewport,command,{
        move:moveView,commit:saveLockedCamera,free:markCameraFree,leaveFrame:leaveCameraFrame,
        focus(){if(project.sceneElement||!inModeling()||!modeler.frameSelection())viewport.focusSelected();},
        local:()=>inModeling()&&modeler.toggleLocalView()
      });
    }
    bindViewportViewPie(view,{signal,
      ready:()=>shown&&view.dataset.state==='ready'&&!bridge.busy()&&!modeler.isDragging()&&!painter.isEditing()&&
        !navigating&&!picking&&!placement&&!marquee.isArmed()&&!regionGesture.armed()&&!focusGesture.armed(),
      state:()=>({
        direction:cameraFrame?'camera':view.dataset.cameraView==='side'?'right':view.dataset.cameraView,
        orthographic:view.dataset.projection==='orthographic',
        cameraReason:frameButton.disabled?frameButton.title:'',
        focusReason:project.sceneElement?'':inModeling()?(modelState?.hasTransformTarget?'':mode==='edit'?'请先选择网格元素':'请先选择物体'):
          viewport.pickedSurface()?'':'请先选择模型表面'
      }),
      run:id=>id==='camera'?toggleProjectFrame():navigate(id)
    });
    const staleModelShortcut=modelShortcutGuard(host,{signal});
    function sidebarShortcut(event){
      if(!inModeling()||event.key.toLowerCase()!=='n'||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
        event.target.closest('input,select,textarea,[contenteditable],.custom-select')||document.querySelector('dialog[open],.custom-select-menu')||
        modeler.isDragging()||painter.isEditing()||marquee.isArmed()||regionGesture.armed()||focusGesture.armed())return;
      event.preventDefault();event.stopPropagation();if(!event.repeat)sidebar.toggle();
    }
    stage.addEventListener('keydown',sidebarShortcut,{signal});
    document.addEventListener('keydown',event=>{if(event.target===document.body&&stage.matches(':hover'))sidebarShortcut(event);},{signal});
    host.addEventListener('keydown',event=>{
      if(event.defaultPrevented||event.isComposing||event.target.closest('input,select,.custom-select,textarea,[contenteditable]'))return;
      const key=event.key.toLowerCase(),mod=event.metaKey||event.ctrlKey;
      if(inModeling()&&staleModelShortcut(event))return;
      if(key==='f9'&&inModeling()&&!mod&&!modeler.isDragging()){
        event.preventDefault();event.stopPropagation();if(!event.repeat)adjustLast();return;
      }
      if(mode==='edit'&&event.target.matches('canvas')&&!modeler.isDragging()){
        if(event.shiftKey&&!mod&&!event.altKey&&key==='r'){
          event.preventDefault();event.stopPropagation();
          if(!previousMesh||previousMesh.id!==project.document?.id)status.textContent='还没有可重复的挤出、内插或倒角操作';
          else if(!event.repeat)void repeatMesh().catch(ctx.error);
          return;
        }
        const opType=mod&&event.shiftKey&&!event.altKey&&event.code==='KeyB'?'vertexBevel':
          !mod&&!event.shiftKey&&event.altKey&&event.code==='KeyE'?'extrude':null;
        if(opType){
          event.preventDefault();event.stopPropagation();
          if(event.repeat)return;
          const op=modeler.meshOperation(opType);
          if(op)void openMesh(op).catch(ctx.error);
          else status.textContent=opType==='vertexBevel'?'请在顶点模式选择顶点':'请在面模式选择要挤出的面';
          return;
        }
      }
      if(mode==='edit'&&event.target.matches('canvas')&&!event.shiftKey&&!event.altKey&&!modeler.isDragging()){
        const type=(mod?{b:'bevel',r:'loop'}:{e:'extrude',i:'inset'})[key];
        if(type){event.preventDefault();event.stopPropagation();if(!event.repeat)void startMesh(type).catch(ctx.error);return;}
      }
      if(focusGesture.armed()){
        if(key==='escape')focusGesture.cancel();
        event.preventDefault();event.stopPropagation();return;
      }
      if(regionGesture.armed()){
        if(key==='escape')regionGesture.cancel();
        event.preventDefault();event.stopPropagation();return;
      }
      if(event.ctrlKey&&!event.metaKey&&!event.shiftKey&&key==='b'&&bridge.renderSettings?.drawRegion){
        event.preventDefault();event.stopPropagation();
        const task=event.altKey?bridge.renderSettings.setRegion(null):bridge.renderSettings.drawRegion();
        void Promise.resolve(task).catch(ctx.error);return;
      }
      if((key==='enter'||key===' ')&&event.target.closest('button,summary'))return;
      if((picking&&key==='escape')||(key==='i'&&!mod&&!event.altKey&&!event.shiftKey&&mode==='paint')){
        if(!event.repeat&&setPicking(key!=='escape'&&!picking))event.preventDefault();
        event.stopPropagation();return;
      }
      if(key==='escape'&&marks.cancel()){event.preventDefault();event.stopPropagation();return;}
      if(marquee.isArmed()){
        if(['escape','enter','b','c'].includes(key)&&!event.repeat)marquee.cancel();
        event.preventDefault();event.stopPropagation();return;
      }
      if(inModeling()&&key==='t'&&!mod&&!event.altKey&&!event.shiftKey&&!modeler.isDragging()){
        if(!event.repeat){railHidden=!railHidden;syncToolUI();}event.preventDefault();return;
      }
      if(key==='n'&&!mod&&!event.altKey&&!event.shiftKey&&!modeler.isDragging()&&!painter.isEditing()){
        if(!event.repeat)sidebar.toggle();
        event.preventDefault();event.stopPropagation();return;
      }
      if(inModeling()&&!mod&&!event.altKey&&event.shiftKey&&key==='s'&&openCursorMenu()){
        event.preventDefault();event.stopPropagation();return;
      }
      if(inModeling()&&!mod&&!event.altKey&&event.shiftKey&&key==='a'&&!event.repeat&&openAdd(lastPointer)){
        event.preventDefault();event.stopPropagation();return;
      }
      if(inModeling()&&!mod&&!event.altKey&&event.shiftKey&&key==='d'&&project.sceneElement){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)void duplicateSelectedSceneElement().catch(ctx.error);
        return;
      }
      if(inModeling()&&event.target.matches('canvas')&&!mod&&!event.altKey&&event.shiftKey&&key==='tab'&&!modeler.isDragging()&&!project.sceneElement){
        event.preventDefault();event.stopPropagation();if(!event.repeat)snapping.toggle();return;
      }
      if(mode==='edit'&&event.target.matches('canvas')&&!mod&&!event.altKey&&!event.shiftKey&&event.code==='KeyO'&&!modeler.isDragging()){
        event.preventDefault();event.stopPropagation();if(!event.repeat)proportional.toggle();return;
      }
      if(inModeling()&&objectActions.shortcut(event))return;
      if(inModeling()&&event.target.matches('canvas')&&!project.sceneElement&&!modeler.isDragging()){
        if(!mod&&!event.altKey&&event.shiftKey&&event.code==='KeyG'&&(mode==='object'||selectedElement==='face')){
          event.preventDefault();event.stopPropagation();
          if(!event.repeat)modeler.selectSameMaterial();
          return;
        }
        if(mode==='edit'&&mod&&!event.altKey&&['+','=','-'].includes(key)&&modelState.elementCount){
          event.preventDefault();event.stopPropagation();
          modeler.selectNeighborhood(key==='-'?'shrink':'grow');return;
        }
      }
      if(inModeling()&&!mod&&!event.altKey&&!event.shiftKey&&(key==='x'||key==='delete'||key==='backspace')&&project.sceneElement){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)void deleteSelectedSceneElement().catch(ctx.error);
        return;
      }
      if(inModeling()&&!mod&&!event.altKey&&!event.shiftKey&&['x','delete','backspace'].includes(key)&&
        !modeler.isDragging()&&event.target.matches('canvas')){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat){
          const rect=view.getBoundingClientRect();
          const at=lastPointer??{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2};
          void requestDeletion(null,key==='x'?at:null)?.catch(ctx.error);
        }
        return;
      }
      if(!mod&&!event.altKey&&!event.shiftKey&&(key==='['||key===']')&&['paint','mask'].includes(mode)&&!picking){
        painter.adjustRadius(key==='['?-1:1);event.preventDefault();event.stopPropagation();return;
      }
      if(!mod&&!event.altKey&&!event.shiftKey&&(key==='['||key===']')&&sceneCameraEntries().length>1){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)void cycleCamera(key===']'?1:-1).catch(ctx.error);
        return;
      }
      if(['object','edit'].includes(mode)&&!project.sceneElement&&modeler.transformKey(event,lastPointer)){event.preventDefault();event.stopPropagation();resetNumeric();onChange();return;}
      if(retopo&&(key==='escape'||mod&&key==='z')){
        event.preventDefault();event.stopPropagation();if(mod)retopo.undo();else retopo.finish();return;
      }
      if(mod&&key==='z'){event.preventDefault();if(['object','edit','sculpt'].includes(mode)){if(!modeler.cancelTransform())modeler.travel(event.shiftKey?'redo':'undo');}else if(!painter.isEditing()||event.shiftKey)void project.travel(event.shiftKey?'redo':'undo').catch(ctx.error);else painter.cancel({preserveMode:true});}
      else if(key==='tab'&&event.target.matches('canvas')&&!mod&&!event.altKey&&!event.shiftKey){event.preventDefault();setMode(mode==='edit'?'object':'edit');}
      else if(key==='escape'){modeler.cancelTransform();painter.cancel({preserveMode:true});if(placement){placement=null;setMode('view');}}
      else if(['x','d'].includes(key)&&['paint','mask','fill'].includes(mode)){sampledBrush=null;bridge.colorKey(key,['mask','fill'].includes(mode)?'mask':'paint');project.notifyView('paintColors');syncPicker();}
      else if(!mod&&!event.altKey&&!event.shiftKey&&['g','r','s'].includes(key)&&['object','edit'].includes(mode)){activateTool({g:'translate',r:'rotate',s:'scale'}[key]);event.preventDefault();}
      else if(inModeling()&&!mod&&!event.shiftKey&&event.code==='KeyA'){
        if(event.altKey&&project.sceneElement&&!modeler.isDragging()){
          project.selectSceneElement(null,'viewport');
          event.preventDefault();
        }
        if(modeler.selectAll(!event.altKey))event.preventDefault();
      }
      else if(inModeling()&&mod&&!event.altKey&&!event.shiftKey&&key==='i'){if(modeler.invertSelection())event.preventDefault();}
      else if(mode==='edit'&&!event.altKey&&key==='l'){
        if(!event.repeat&&(mod&&!event.shiftKey?modeler.selectLinked():!mod&&lastPointer&&modeler.selectLinked(lastPointer,event.shiftKey)))event.preventDefault();
      }
      else if(inModeling()&&!mod&&!event.altKey&&!event.shiftKey&&['b','c'].includes(key)){if(!event.repeat&&marquee.toggle(key==='c'?'circle':'box',lastPointer)){event.preventDefault();event.stopPropagation();}}
      else if(mode==='object'&&!mod&&event.code==='KeyH'){
        if(event.altKey?modeler.revealHidden():event.shiftKey?modeler.hideUnselected():modeler.hideSelection())event.preventDefault();
      }
      else if(!event.altKey&&/^Digit[123]$/.test(event.code)&&mode==='edit'){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)chooseElement(elementModes[Number(event.code.at(-1))-1][0],event);
      }
      else{
        const plain=!mod&&!event.altKey&&!event.shiftKey;
        const isZero=event.code==='Numpad0'||event.code==='Digit0';
        if(mod&&event.altKey&&!event.shiftKey&&isZero){
          event.preventDefault();event.stopPropagation();
          void alignActiveCameraToView().catch(ctx.error);return;
        }
        if(mod&&!event.altKey&&!event.shiftKey&&isZero&&project.sceneElement?.kind==='camera'){
          event.preventDefault();event.stopPropagation();
          void activateCamera(project.sceneElement.id,{enterView:true,toggleIfActive:false}).catch(ctx.error);return;
        }
        if(plain&&event.code==='Numpad0'){
          if(toggleProjectFrame())event.preventDefault();
          event.stopPropagation();return;
        }
        const command=plain&&key==='/'?'local':plain&&key==='.'?'focus':navigationCommand(event);
        if(navigate(command))event.preventDefault();
      }
      event.stopPropagation();
    },{signal});
    window.addEventListener('blur',()=>{painter.cancel({preserveMode:true});navigating=false;syncRenderPreview();},{signal});
    // A paused image can outlive the current pose. Allow orbiting, but never pick through the old image.
    for(const type of ['pointerdown','pointerup'])view.addEventListener(type,event=>{
      if(view.dataset.renderPhase!=='paused'||event.target.tagName!=='CANVAS'||event.button!==0||event.altKey)return;
      event.preventDefault();event.stopPropagation();
    },{capture:true,signal});
    view.addEventListener('wheel',()=>{
      if(!display.tracing)return;
      clearTimeout(wheelTimer);
      wheelTimer=setTimeout(()=>{wheelTimer=null;syncRenderPreview();},110);
      syncRenderPreview();
    },{capture:true,passive:true,signal});
    view.addEventListener('viewport-interaction',event=>{navigating=event.detail.active;if(navigating)markCameraFree();else saveLockedCamera();syncRenderPreview();},{signal});
    view.addEventListener('viewport-camera',()=>{
      marks.render();syncProjectionControl();modeler.syncCamera();
      if(cameraFrame)syncViewportSceneHelpers();
      // Orbit does not edit the active object's transforms or tool settings.
      // Keep the view tab live and leave scene-element controls to their panel.
      sidebar?.refreshView();
      if(display.tracing)syncRenderPreview();
      bridge.cameraChanged?.();onChange();
    },{signal});
    const subscription=project.subscribe(event=>{
      if(parked||disposed)return;
      if(event.kind==='project')surfaceTools?.sync();
      if(!shown&&(event.kind==='frame'||event.kind==='preview'))return;
      if(event.kind==='view'&&event.source==='cameraFrame')return;
      if(event.kind==='view'&&event.source==='materialStrokeSave'){syncPreviewStatus();painter.render();return;}
      if(event.kind==='view'&&event.source==='cameraGuides'){syncCameraGuides();sidebar?.sync();return;}
      if(event.kind==='sceneElement'){syncViewportSceneHelpers();sidebar?.sync();return;}
      if(event.kind==='project'){viewportMenu.close();moveMenu?.close();weld.sync();syncProjectCamera();syncCameraFrame();sidebar?.sync();}
      if(event.kind==='selection'){layerGeneration++;setPicking(false);}
      // Peer views publish object IDs, not the edit session's components.
      // Replacing an edit group here would clear its picks on viewport focus.
      if(event.kind==='scene'&&project.scene?.owner&&project.scene.owner!==ctx.areaId&&mode==='object'){
        indexScene(modelState?.sceneItems);
        const sameModel=modelState?.binding&&modelState.binding===project.scene.binding&&modelState.projectId===project.scene.projectId;
        const ids=sameModel?project.scene.selectedIds:(project.scene.selectedLabels||[]).map(label=>idsByLabel.get(label)).filter(id=>id!==undefined);
        const activeId=sameModel?project.scene.activeId:idsByLabel.get(project.scene.activeLabel);
        if(JSON.stringify(modelState?.selectedIds||[])!==JSON.stringify(ids)||modelState?.activeId!==activeId)modeler.setObjectSelection(ids,activeId);
      }
      void sync(event.kind==='resource').catch(ctx.error);
    });
    const controller={project,publishScene,retainUVSelection:modeler.retainUVSelection};
    setMode(mode);viewportControllers.set(ctx.areaId,controller);
    viewport.setActive(true);void sync().catch(ctx.error);
    return {kind:'viewport',viewport,flowSurface:view,
      viewportInfo(){
        const state=modeler.viewportInfo();
        const ready=!!state&&view.dataset.state==='ready'&&projectId===project.document?.id&&modelState?.projectId===projectId;
        return {area:ctx.areaId,visible:shown&&!disposed&&!!view.getClientRects().length,ready,mode,...(ready?state:{})};
      },
      viewportRows:()=>modeler.viewportRows(project.document?.paint.objectNames??{}),
      checkViewport(action){
        if(!canDragView()||bridge.busy()||navigating||marquee.isArmed()||placement||picking)
          throw Error('视口正在操作，请完成当前编辑后重试');
        if((cameraLocked||cameraFrame)&&['isolate','exit-local','show','show-all','frame'].includes(action))
          throw Error('请先退出相机视图并解除相机锁定');
      },
      applyViewport(action,ids){
        if(!['frame','exit-local','hide','show','show-all'].includes(action))project.selectSceneElement?.(null,'scene');
        modeler.applyViewport(action,ids);
        if(project.scene?.owner!==ctx.areaId)publishScene();
      },
      flowView(value){
        if(cameraLocked)throw Error('请先解除相机锁定');
        if(typeof value==='string'&&value!=='oblique')return navigate(value==='selection'?'focus':value);
        leaveCameraFrame();
        if(value==='oblique')viewport.direction(value);else viewport.applyCamera(value);
        return true;
      },pickedSurface:()=>!disposed&&shown&&mode==='view'?viewport.pickedSurface():null,
      inspectModelSurface(name,label,id){
        if(mode!=='view')return false;
        surfaceToRestore=null;viewport.select(name,label,id);return true;
      },
      startTemplate(key){
        setMode(key==='texture'?'paint':key==='material'?'view':'object');
        if(key!=='product')return;
        const task=loading,id=project.document.id;
        void Promise.resolve(task).then(()=>{
          if(!disposed&&shown&&task===loading&&id===project.document?.id)
            toggleCameraFrame(project.document.paint.renderCamera,true);
        }).catch(ctx.error);
      },
      async followObjects(nodes,current){
        // Reloading a registered GLB replaces all of its scene objects.
        // A new command or manual input can supersede this one during the load.
        const task=loading;
        await task;
        if(disposed||!shown||task!==loading||!current()||view.dataset.state!=='ready'||
           !inModeling()||cameraLocked||!canDragView())return false;
        if(mode!=='object')setMode('object');
        const ids=nodes.filter(id=>modelState?.visibility.get(id)==='visible');
        if(!ids.length)return false;
        project.selectSceneElement?.(null,'scene');
        modeler.setObjectSelection(ids,ids.at(-1));
        const selected=modelState.selectedIds.filter(id=>ids.includes(id));
        if(!selected.length)return false;
        leaveCameraFrame();
        if(!modeler.frameObjects(selected))return false;
        const name=project.scene?.inspectObject(selected.at(-1))?.label;
        return selected.length===1?name||'已定位物体':'已定位 '+selected.length+' 个物体';
      },
      async selectPickedObject(surface){
        const task=loading;
        await task;
        if(disposed||!shown||task!==loading||mode!=='object'||view.dataset.state!=='ready')return;
        const doc=project.document;
        if(doc?.id===surface.projectId&&doc.source.files?.[doc.source.reviewSource]===surface.binding){
          modeler.setObjectSelection([surface.objectId],surface.objectId,surface.name);
        }
      },
      clearSurfacePick(explicit){
        if(explicit)surfaceToRestore=null;
        if(!disposed&&viewport.pickedSurface())viewport.select(null);
      },
      setSceneSettings:display.setSceneSettings,showRenderCamera:(camera,followProject=true)=>toggleCameraFrame(camera,true,followProject),drawRenderRegion,pickRenderFocus,wantsLiveDetail:()=>true,preferencesChanged:()=>syncRenderPreview(),getBrushSettings:()=>painter.getSettings(),setBrushSettings:settings=>painter.setSettings(settings),isReady:()=>view.dataset.state==='ready',setPaintMode:setMode,reproject(layerId){placement={...project.origin(),layerId};setMode('place');status.textContent='点击模型表面重新放置贴花，Esc 取消';},sync:()=>void sync().catch(ctx.error),activate(){publishScene();},
      finishWeld:weld.finish,
      editCommand(name){if(name==='undo'&&painter.isEditing())return painter.cancel({preserveMode:true});},
      getState(){rememberView();return {mode,element:selectedElement,tool:tool.value,viewportTool,boxOperation,modelRailLayout:modelRail.read(),orientation:orientation.value,transformAxes:modeler.axes(),pivot:transformPivot.value,transformSnap:snapping.read(),proportional:proportional.read(),
        ...display.getState(),...sidebar.getState(),clipRange:viewport.readViewSettings().manualClip,orbitLocked:viewport.readViewSettings().orbitLocked,showMarks:!view.hasAttribute('data-hide-annotations'),projectViews:projectViews.snapshot()};},
      isEditing:()=>!!surfaceTools?.active()||meshGesture.active()||meshDialog.isOpen()||smoothing.isOpen()||modeler.isDragging()||painter.isEditing()||marquee.isDragging()||regionGesture.editing()||focusGesture.editing(),
      canPark(returning){
        return shown&&!disposed&&['view','object'].includes(mode)&&!display.tracing&&
          !navigating&&!cameraFrame&&!bridge.materialStrokes.size&&!frame?.request.operation&&
          view.dataset.state==='ready'&&viewport.canRetain()&&textureUsage().gpu<=resourceBudget.gpuMiB*1024**2*(returning?1:.5);
      },
      park(){
        parked=true;stageHovered=false;
        viewportControllers.delete(ctx.areaId);
        if(project.scene?.owner===ctx.areaId)project.publishScene(null);
        this.setVisible(false);
      },
      setVisible(visible){
        if(shown===visible)return;
        if(visible&&parked){
          parked=false;
          viewportControllers.set(ctx.areaId,controller);
          publishScene();syncViewportSceneHelpers();sidebar?.sync();
        }
        shown=visible;viewport.setActive(visible);
        if(visible)void sync().catch(ctx.error);
        else{surfaceTools?.close();display.close();navigating=false;marquee.cancel();regionGesture.cancel();focusGesture.cancel();setPicking(false);if(!parked)releaseFrame();syncRenderPreview();}
      },
      dispose(){disposed=true;surfaceMenu?.dispose();retopo?.dispose();clearTimeout(wheelTimer);viewportMenu.dispose();snapping.dispose();proportional.dispose();cursorMenu.dispose();selectionMenu.dispose();viewMenu.dispose();addMenu.dispose();meshMenu.dispose();meshGesture.cancel();meshDialog.dispose();weld.dispose();smoothing.dispose();marquee.cancel();subscription();lifecycle.abort();regionGesture.dispose();focusGesture.dispose();cameraFrameObserver.disconnect();unsubscribeRenderSettings?.();sidebar.dispose();display.dispose();painter.dispose();brushBinding.dispose();if(!parked)bridge.materialStrokes.release(ctx.areaId);modeler.close();viewport.dispose();if(parked)return;viewportControllers.delete(ctx.areaId);if(project.scene?.owner===ctx.areaId){project.publishScene(null);viewportControllers.values().next().value?.publishScene();}}};
  });

  registry.register('shader',ctx=>{
    const {host,project,state}=ctx;const chooser=el('div','editor-toolbar'),canvas=el('section','shader-editor');canvas.id='area-shader-'+ctx.areaId;
    let disposed=false,followResource=!!project.resource,previousSlot=null;
    let shaderType=state.shaderType==='world'?'world':'object';
    const targetState=createShaderTargets(state);
    const type=choice('着色器类型',[['object','物体'],['world','世界环境']],shaderType,setShaderType);
    const types=el('optgroup');types.label='着色器类型';types.append(...type.options);type.append(types);type.value=shaderType;
    let manual=null;
    function activateSlot(selection,name){
      manual=null;followResource=false;
      if(selection.picked)bridge.selectShaderSurface(selection.picked,name);
      else project.scene.setMaterialSlot(selection.objectId,name);
    }
    const slotPicker=choice('节点编辑器材质槽',[],'',name=>{
      const selected=selectedSlot(project.document);
      if(!locked()&&!pin(project.document)&&selected?.object?.materials.some(slot=>slot.name===name))activateSlot(selected,name);
      sync();
    });
    const target=choice('节点编辑材质',[],'',value=>{
      if(locked()||pin(project.document)){sync();return;}
      const ref=JSON.parse(value),doc=project.document,selection=selectedSlot(doc);
      if(ref.library==='slots'&&selection?.object?.materials.some(slot=>slot.name===ref.id))activateSlot(selection,ref.id);
      else manual=ref;
      followResource=false;sync();ctx.onChange();
    });
    const pinButton=chromeButton(button('',()=>{
      if(locked())return;
      const doc=project.document;
      if(pin(doc)){targetState.set(doc,null);manual=null;followResource=!!project.resource&&!selectedSlot(doc);}
      else targetState.set(doc,currentRef(doc));
      sync();ctx.onChange();
    }),'pin','固定节点编辑目标');
    const materialTools=el('div','editor-toolbar shader-target-controls');
    materialTools.setAttribute('role','group');materialTools.setAttribute('aria-label','节点材质目标');
    const materialField=el('div','shader-material-field'),usage=el('span','shader-material-users');
    const nameField=el('input','shader-material-name');
    nameField.setAttribute('aria-label','节点资源名称');nameField.maxLength=100;
    const sourceLink=el('span','shader-source-link');
    sourceLink.innerHTML=workspaceIcons.chain;sourceLink.title='模型材质槽按源名称绑定';
    const duplicate=chromeButton(button('',()=>void writeResource(true)),'copy','在工程资源库创建独立副本');
    materialField.append(target,nameField,usage,sourceLink,duplicate);
    let editingName=null,savingResource=false;
    nameField.onfocus=()=>{
      if(!nameField.readOnly)editingName={value:target.value,origin:project.origin(),name:nameField.value};
    };
    nameField.onblur=()=>{if(editingName)void writeResource(false);};
    nameField.onkeydown=event=>{
      if(compositionKey(event))return;
      if(event.key==='Escape'){editingName=null;nameField.blur();sync();}
      else if(event.key==='Enter')nameField.blur();
    };
    async function writeResource(copy){
      const doc=project.document,ref=currentRef(doc),item=doc.paint[ref.library]?.[ref.id];
      const edit=editingName;editingName=null;
      if(!item||locked()||(!copy&&(!edit||edit.value!==target.value||edit.origin.id!==doc.id)))return sync();
      const name=copy?item.name.slice(0,95)+' · 副本':nameField.value.trim();
      if(!name||(!copy&&name===edit.name))return sync();
      const id=copy?crypto.randomUUID():ref.id,origin=copy?project.origin():edit.origin;
      savingResource=true;sync();
      try{
        await project.commands([{op:'library',library:ref.library,id,action:copy?'create':'update',patch:copy?{name,graph:item.graph}:{name}}],origin);
        if(copy&&!disposed&&project.document?.id===origin.id&&target.value===JSON.stringify({library:ref.library,id:ref.id})){
          const next={library:ref.library,id};
          if(pin(project.document))targetState.set(project.document,next);
          else{manual=next;followResource=false;}
          ctx.onChange();
        }
      }catch(error){ctx.error(error);}
      finally{savingResource=false;if(!disposed)sync();}
    }
    chooser.append(type);materialTools.append(slotPicker,materialField,pinButton);host.append(canvas);
    enhanceSelectMenu(type,{menuClass:'shader-type-menu',optionIcon:option=>workspaceIcons[option.value]});
    enhanceSelectMenu(slotPicker,{menuClass:'shader-slot-menu',optionIcon:()=>workspaceIcons.material});
    target.dataset.searchable='true';
    enhanceSelectMenu(target,{menuClass:'shader-target-menu',iconOnly:true,optionIcon:option=>workspaceIcons[JSON.parse(option.value).library==='brushes'?'brush':'material'],optionDetail:option=>option.dataset.detail?{text:option.dataset.detail}:null});
    function locked(){return savingResource||editor.isEditing()||bridge.busy()||!!project.scene?.dragging;}
    function pin(doc){
      const stored=targetState.current(doc);
      return stored?.library==='output'?null:stored;
    }
    function setShaderType(value){
      if(!editor.isEditing()&&!bridge.busy()){shaderType=value;sync();ctx.onChange();}
      type.value=shaderType;syncSelectMenu(type);
    }
    function selectedSlot(doc){
      const picked=bridge.pickedSurface(),scene=project.scene;
      const pickedSlot=picked?.projectId===doc.id;
      const id=pickedSlot?picked.objectId:scene?.activeId;
      const object=id!=null&&scene?.projectId===doc.id?scene.inspectObject(id):null;
      const slot=object?.materials.find(material=>material.name===object.materialSlot)||object?.materials[0];
      return pickedSlot?{name:picked.name,objectId:picked.objectId,picked,object}:object?{name:slot?.name,objectId:object.id,slot,object}:null;
    }
    function currentRef(doc){
      const fixed=pin(doc)||manual;
      if(fixed)return fixed;
      const selection=selectedSlot(doc),item=(followResource||!selection)&&getResource(project,{});
      return item?{library:item.library,id:item.id}:{library:'slots',id:selection?selection.name:doc.source.material};
    }
    function resource(){
      const doc=project.document;
      if(!doc)return null;
      if(shaderType==='world')return {world:true};
      const ref=currentRef(doc);
      if(ref.library!=='slots')return getResource(project,{pin:ref})||{...ref,name:ref.name||'资源不可用',missing:true};
      const name=ref.id;
      if(!name)return {missing:true};
      if(name===doc.source.material&&!doc.pendingTextureSet)return null;
      if(Object.hasOwn(doc.paint.textureSets??{},name))
        return {slot:true,name,graph:doc.paint.textureSets[name].materialGraph};
      const identity={name,projectId:doc.id,binding:doc.source.files?.[doc.source.reviewSource]};
      const source=bridge.inspectSource({...identity,shader:true})||selectedSlot(doc)?.object?.materials.find(slot=>slot.name===name);
      if(!source||source.painted)return {slot:true,name,missing:true};
      const patch=doc.paint.sourceMaterials?.[name];
      const reason=patch?.mark?'此材质有投影标记，请先合并标记':!source.shaderInputs?'此材质缺少可绘制的 UV':'';
      return {slot:true,name,source:{...source,...identity},reason};
    }
    function mountEnvironment(fields){
      const color=el('input'),strength=el('input'),message=el('output','editor-message');
      color.type='color';strength.type='number';strength.step='any';
      [strength.min,strength.max]=renderLightingLimits.environmentStrength.map(String);
      let saving=false;
      const values=()=>project.document?.paint.renderLighting||renderLightingDefaults;
      function sync(){
        const {environmentColor,environmentStrength}=values();
        color.disabled=strength.disabled=saving||bridge.busy();
        if(document.activeElement!==color)color.value=environmentColor;
        if(document.activeElement!==strength)strength.value=String(environmentStrength);
      }
      async function edit(key,value){
        if(saving||bridge.busy()||shaderType!=='world'||values()[key]===value)return;
        saving=true;message.textContent='';
        try{
          const lighting=checkRenderLighting({...values(),[key]:value});
          await project.commands([{op:'renderLighting',lighting}],project.origin());
        }catch(error){message.textContent=error.message;ctx.error(error);}
        finally{saving=false;sync();}
      }
      for(const [label,input] of [['环境颜色',color],['环境强度',strength]]){
        input.setAttribute('aria-label',label);
        const row=el('label','shader-parameter-row');row.append(el('span','shader-param-name',label),input);fields.append(row);
      }
      color.onchange=()=>void edit('environmentColor',color.value);
      function saveStrength(){
        if(strength.value&&strength.checkValidity())void edit('environmentStrength',strength.valueAsNumber);
        else strength.value=String(values().environmentStrength);
      }
      strength.onchange=saveStrength;
      strength.onkeydown=event=>{
        if(event.key!=='Enter')return;
        event.preventDefault();saveStrength();strength.blur();
      };
      fields.append(message);
      return {sync};
    }
    const editor=createShaderEditor({host:canvas,
      historyDirection:()=>project.historyDirection,
      shareGroup:async(group,name,origin)=>{
        const linkFrom=origin.textureSet??project.document.source.material;
        await project.commands([{op:'textureSet',name,edit:{op:'shader',linkFrom,group}}],origin);
      },read:()=>project.document,readTarget:resource,busy:()=>bridge.busy(),viewKey:ctx.areaId,initialView:state.view,onViewChange:ctx.onChange,onIdle:()=>sync(),
      mountEnvironment,
      saveWorld:async(world,doc)=>{
        const origin=project.origin();
        if(shaderType!=='world'||doc.id!==origin.id||doc.revision!==origin.revision)throw Error('工程已变化，请重新编辑环境');
        const lighting=checkRenderLighting({...doc.paint.renderLighting||renderLightingDefaults,world});
        await project.commands([{op:'renderLighting',lighting}],origin);
      },
      mountSource:(fields,name)=>createSourceMaterialFields(fields,project,()=>{
        const current=resource();
        return current?.name===name&&current.source?{...current.source,locked:bridge.busy()}:null;
      },ctx.error,bridge.beginSourcePreview,bridge.viewAsset),
      draft:(graph,origin)=>{if(disposed)return;if(origin?.target?.library==='brushes')project.setBrushDraft(ctx.areaId,origin,graph);else project.setNodeDraft(ctx.areaId,origin,graph?operation(graph,origin):null);},
      save:async(graph,origin,basePatch)=>{await project.commands([operation(graph,origin,basePatch)],origin);return true;},
      importImage:(file,nodeId,origin)=>bridge.importNode(file,nodeId,origin),viewAsset:bridge.viewAsset});
    const path=el('ol','shader-context-path');
    path.setAttribute('aria-label','节点编辑路径');
    canvas.querySelector('.shader-stage').append(path);
    let lastPath='';
    function showPath(parts){
      const key=JSON.stringify(parts);
      if(lastPath===key)return;
      lastPath=key;
      path.replaceChildren(...parts.map(([icon,kind,name],i)=>{
        const item=el('li'),symbol=el('span','shader-path-icon');
        if(i){
          const arrow=el('span','shader-path-separator');
          arrow.innerHTML=workspaceIcons.chevron;arrow.setAttribute('aria-hidden','true');item.append(arrow);
        }
        symbol.innerHTML=workspaceIcons[icon];symbol.setAttribute('aria-hidden','true');
        item.append(symbol,el('span','shader-path-name',name));
        item.setAttribute('aria-label',kind+' · '+name);
        return item;
      }));
    }
    const nodeTools=canvas.querySelector('.shader-toolbar');
    nodeTools.querySelector('[aria-label="最大化着色器编辑器"]').onclick=ctx.maximize;
    chooser.append(...nodeTools.querySelectorAll('.shader-add,.custom-select'));
    headerControls(ctx,chooser,materialTools,nodeTools);
    let targets='',slotsKey='';
    function sync(event){
      if(disposed)return;
      const doc=project.document;if(!doc)return;
      const selection=selectedSlot(doc),slotKey=JSON.stringify([doc.id,selection?.objectId,selection?.name]);
      if(event?.kind==='resource'){manual=null;followResource=!!project.resource;}
      else if(slotKey!==previousSlot||event?.source==='surfacePick'){manual=null;if(selection)followResource=false;}
      previousSlot=slotKey;
      const fixed=pin(doc),ref=currentRef(doc),objectMode=shaderType==='object';
      const objectSlots=selection?.object?.materials||[],slotNames=objectSlots.map(slot=>slot.name);
      const nextSlots=JSON.stringify(slotNames);
      if(slotsKey!==nextSlots){
        slotsKey=nextSlots;
        slotPicker.replaceChildren(...slotNames.map((name,i)=>{
          const number='槽 '+(i+1),option=new Option(number+'　'+name,name);
          option.dataset.triggerLabel=number;return option;
        }));
      }
      slotPicker.value=selection?.name||'';
      const showSlots=objectMode&&slotNames.length>0;
      if(slotPicker.hidden===showSlots)visible(slotPicker,showSlots);
      const slotLocked=locked()||!!fixed;
      if(slotPicker.disabled!==slotLocked)slotPicker.disabled=slotLocked;
      syncSelectMenu(slotPicker);
      const users=project.scene?.projectId===doc.id?project.scene.materialUsers:null;
      const names=new Set([doc.source.material,...(users?.keys()||[]),...slotNames,...Object.keys(doc.paint.textureSets||{})]);
      if(ref.library==='slots'&&ref.id)names.add(ref.id);
      const options=Array.from(names,name=>{
        const used=users?.get(name)||[];
        const detail=used.length>1?used.length+' 个物体共用　'+used.map(label=>doc.paint.objectNames?.[label]||label).join('、'):'';
        return [name,JSON.stringify({library:'slots',id:name}),detail];
      });
      for(const library of ['materials','brushes'])for(const [id,item] of Object.entries(doc.paint[library]||{}))
        options.push([(library==='materials'?'材质　':'笔刷　')+item.name,JSON.stringify({library,id}),'']);
      const value=JSON.stringify({library:ref.library,id:ref.id});
      if(!options.some(option=>option[1]===value))options.push([(ref.name||ref.id||'无材质')+'（不可用）',value,'']);
      const next=JSON.stringify(options);
      if(next!==targets){
        targets=next;
        target.replaceChildren(...options.map(([label,id,detail])=>{const option=new Option(label,id);option.dataset.detail=detail;return option;}));
      }
      target.value=value;
      const entry=ref.library==='slots'?null:doc.paint[ref.library]?.[ref.id];
      if(!objectMode)showPath([['world','环境','世界环境']]);
      else if(ref.library!=='slots'){
        const brush=ref.library==='brushes';
        showPath([[brush?'brush':'material',brush?'笔刷':'材质',entry?.name||'资源不可用']]);
      }else{
        const parts=[];
        if(!fixed&&!manual&&selection?.name===ref.id){
          const objectName=selection.object?.label||selection.picked?.objectName;
          const meshName=selection.object?.meshName||selection.picked?.meshName;
          if(objectName)parts.push(['object','物体',objectName]);
          if(meshName)parts.push(['meshObject','网格',meshName]);
        }
        if(ref.id)parts.push(['material','材质',ref.id]);
        showPath(parts);
      }
      if(editingName&&(editingName.value!==value||editingName.origin.id!==doc.id))editingName=null;
      if(!editingName)nameField.value=entry?.name??target.selectedOptions[0]?.label??'';
      nameField.readOnly=!entry||locked();
      nameField.title=entry?'编辑工程资源名称':nameField.value+' · 模型材质槽按源名称绑定';
      nameField.tabIndex=entry?0:-1;
      sourceLink.hidden=ref.library!=='slots';
      duplicate.hidden=!entry;duplicate.disabled=locked();
      const shared=ref.library==='slots'?users?.get(ref.id):null;
      usage.hidden=!(shared?.length>1);
      if(!usage.hidden){
        usage.textContent=String(shared.length);
        usage.title=target.selectedOptions[0].dataset.detail;
        usage.setAttribute('aria-label',usage.title);
      }
      const unavailable=locked()||!!fixed||options.length===1;
      if(target.disabled!==unavailable)target.disabled=unavailable;
      if(target.hidden===objectMode)visible(target,objectMode);
      syncSelectMenu(target);
      materialTools.hidden=!objectMode;pinButton.disabled=locked()||!ref.id;
      pinButton.setAttribute('aria-pressed',String(!!fixed));pinButton.title=fixed?'取消固定，跟随当前选择':'固定节点编辑目标';
      editor.sync();ctx.title.textContent=objectMode?target.selectedOptions[0]?.label:'世界环境';
    }
    const unsub=project.subscribe(sync);sync();return {kind:'shader',sync,editCommand:editor.editCommand,
      showResource(){manual=null;targetState.set(project.document,null);followResource=true;setShaderType('object');},
      getState:()=>({...targetState.snapshot(),view:editor.getViewState(),shaderType}),isEditing:editor.isEditing,
      dispose(){disposed=true;unsub();project.setBrushDraft(ctx.areaId,null,null);project.setNodeDraft(ctx.areaId,null,null);editor.dispose();targetState.dispose();}};
  });

  const leased=new Set();
  function legacy(type,ctx){
    if(leased.has(type)||!bridge.legacy[type])return null;
    leased.add(type);const mount=bridge.legacy[type](ctx);(mount.container??ctx.host).append(...mount.nodes);
    return {...mount,legacy:true,sync(){mount.sync?.();},dispose(){mount.dispose?.();for(const node of mount.nodes)bridge.parking.append(node);leased.delete(type);}};
  }
  registry.register('image',ctx=>createDocumentEditor(ctx,bridge));
  registry.register('uv',ctx=>createImageEditor(ctx,bridge,true));
  registry.register('texturePaint',ctx=>createImageEditor(ctx,bridge,false));
  function materialProperties(ctx,scopeTarget=null){
    const form=el('form','editor-properties editor-scroll');
    form.tabIndex=-1;
    form.propertySections={...ctx.state.sections};
    form.onsubmit=e=>e.preventDefault();
    form.addEventListener('pointerdown',event=>{
      if(!event.target.closest('input,select,button,summary,.custom-select'))form.focus({preventScroll:true});
    },true);
    form.addEventListener('click',event=>{
      // A numeric label is a scrub handle, not native input activation.
      if(event.target.closest('.studio-scrub-label')){event.preventDefault();form.focus({preventScroll:true});}
    });
    form.addEventListener('keydown',event=>{
      if(!event.target.matches('.workspace-number-input')||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='z')return;
      event.preventDefault();event.stopPropagation();
      void ctx.project.travel(event.shiftKey?'redo':'undo').catch(ctx.error);
    });
    form.addEventListener('property-section-change',ctx.onChange);
    const sourcePanel=el('div','surface-properties editor-scroll'),section=el('details','render-settings-section property-section');
    section.open=true;section.append(el('summary','','原模型材质'));
    const sourceBody=el('div','render-settings-body'),fields=el('div');
    function nameRow(label){
      const row=el('div','render-settings-row'),value=el('span','render-settings-readout');
      row.append(el('span','',label),value);sourceBody.append(row);return value;
    }
    const objectName=nameRow('物体'),materialName=nameRow('材质'),unavailable=el('p','object-property-hint','原模型材质参数当前不可用');
    sourceBody.append(fields,unavailable);section.append(sourceBody);sourcePanel.append(section);sourcePanel.hidden=true;
    function picked(){
      if(scopeTarget){const target=scopeTarget();return target?.kind==='source'?target:null;}
      const target=bridge.pickedSurface();return target&&!target.painted&&target.projectId===ctx.project.document?.id?target:null;
    }
    const sourceEditor=createSourceMaterialFields(fields,ctx.project,()=>{
      const target=picked();return target&&bridge.inspectSource(target);
    },ctx.error,bridge.beginSourcePreview,bridge.viewAsset);
    // The combined properties editor already has its own category rail.
    const rail=scopeTarget?null:layerRail(ctx,'材质',[
      ['layer','图层','fillLayer'],['material','材质','material'],['projection','投影','grid'],
      ['mask','蒙版','mask'],['effects','效果','adjustment'],['links','关联','chain']
    ],form);
    (rail?.main??ctx.host).append(form,sourcePanel);let key='',first=true;
    const categories={
      material:'material',uv:'projection',projection:'projection',
      'geometry-mask':'mask',mask:'mask','mask-edit':'mask','color-filters':'effects',
      'linked-drawings':'links','instance-links':'links','anchor-links':'links'
    };
    function syncRail(){
      if(!rail)return;
      for(const child of form.children){
        const group=categories[child.dataset.propertySection];
        if(group)child.dataset.inspectorGroup=group;
        if(child.matches('.property-target,.property-lock-note'))child.dataset.inspectorCommon='';
      }
      rail.sync();
    }
    const sync=()=>{
      if(!ctx.project.document)return;
      const surface=picked();
      if(form.hidden&&!surface)key='';
      form.hidden=!!surface;sourcePanel.hidden=!surface;
      sourceEditor.sync();
      if(surface){
        rail?.select('layer',new Set(['layer']));
        objectName.textContent=surface.objectName;objectName.parentElement.hidden=!surface.objectName||surface.objectName===surface.name;
        materialName.parentElement.firstChild.textContent=surface.name===surface.objectName?'物体 / 材质':'材质';
        materialName.textContent=surface.name;unavailable.hidden=!!bridge.inspectSource(surface);fields.hidden=!unavailable.hidden;
        return;
      }
      const scope=scopeTarget?.();if(scopeTarget&&!scope){if(key){form.replaceChildren();key='';}return;}
      const next=JSON.stringify(scopeTarget?[ctx.project.document.id,ctx.project.document.revision,scope]:bridge.propertyKey());if(next===key)return;key=next;
      const scroll=first?ctx.state.scroll||0:form.scrollTop,focused=form.contains(document.activeElement);first=false;
      bridge.renderProperties(form,scopeTarget?scope:null);
      syncRail();
      for(const input of form.querySelectorAll('input[type=number]'))input.dataset.scrubNumber='';
      form.scrollTop=scroll;
      if(focused)form.focus({preventScroll:true});
    };
    const unsub=ctx.project.subscribe(sync);sync();
    return {sync,getState:()=>({scroll:form.scrollTop,sections:{...form.propertySections}}),dispose(){unsub();rail?.dispose();sourceEditor.dispose();}};
  }
  function materialPanel(ctx,factory){
    ctx.root.dataset.layerDomain='material';const host=el('div','domain-material-pane');ctx.host.append(host);
    const editor=factory({...ctx,host});return {...editor,domain:'material',activate(){ctx.project.setEditorDomain('material');}};
  }
  registry.register('properties',ctx=>materialPanel(ctx,inner=>{
    const panel=materialProperties(inner),properties=mountTextureLayerProperties(inner,bridge);
    return {...panel,...properties,
      dispose(){properties.dispose();panel.dispose();}};
  }));
  registry.register('layers',ctx=>materialPanel(ctx,inner=>{
    const panel=legacy('layers',inner)||createMaterialLayerEditor(inner,bridge);
    const owner=el('div','layer-stack-owner'),name=el('span');
    owner.append(el('span','','当前材质'),name);inner.host.prepend(owner);
    function syncOwner(){
      const picked=bridge.pickedSurface(),doc=ctx.project.document;
      owner.hidden=!doc||!doc.textureSetName&&(!picked||picked.painted||picked.projectId!==doc.id);
      if(!owner.hidden)name.textContent=name.title=doc.source.material;
    }
    const unsub=ctx.project.subscribe(syncOwner);syncOwner();
    const unregister=registerEditorCommands(ctx,null,null,()=>bridge.materialLayerCommands(panel.beginRename,panel.placementView));
    return {...panel,dispose(){unregister();unsub();panel.dispose?.();}};
  }));
  registry.register('textureSets',ctx=>mountTextureSets(ctx,bridge));
  registry.register('imageLayers',ctx=>createImagePanel('layers',{...ctx,imageSwitchReason:bridge.imageSwitchReason,busy:bridge.busy,openImageText:bridge.openImageText,
    editCanvasText:bridge.editCanvasText,commitCanvasText:bridge.commitCanvasText,
    imageAdjustment:bridge.imageAdjustment,imageSelection:bridge.imageSelection,sampleLayerSelection:bridge.sampleLayerSelection}));
  registry.register('imageProperties',ctx=>createImagePanel('properties',{...ctx,imageSwitchReason:bridge.imageSwitchReason,categoryRail:true,imageSelection:bridge.imageSelection,busy:bridge.busy,openMaterial:bridge.openMaterial,openImageText:bridge.openImageText,imageAdjustment:bridge.imageAdjustment,pickAdjustmentColor:bridge.pickAdjustmentColor}));
  registry.register('library',ctx=>{
    if(ctx.workspaceName==='animation'&&bridge.film?.active)return createLibraryEditor(ctx,bridge,true);
    return legacy('library',ctx)||createLibraryEditor(ctx,bridge);
  });
  registry.register('scene',ctx=>createSceneEditor(ctx,animation));
  registry.register('renderResult',ctx=>createRenderResultEditor(ctx,bridge.renderResults,bridge.drawRender));
  registry.register('renderSettings',ctx=>createRenderSettingsEditor(ctx,bridge.renderSettings,{
    propertyTarget:bridge.propertyTarget,pickedSurface:bridge.pickedSurface,inspectSource:bridge.inspectSource,beginSourcePreview:bridge.beginSourcePreview,viewAsset:bridge.viewAsset,busy:bridge.busy,openMaterial:bridge.openMaterial,
    material:(host,state,scope)=>materialProperties({...ctx,host,state},scope),
    drawing:(host,tools,root,project)=>createImagePanel('properties',{...ctx,imageSwitchReason:bridge.imageSwitchReason,host,tools,root,project,busy:bridge.busy,openMaterial:bridge.openMaterial,openImageText:bridge.openImageText,imageAdjustment:bridge.imageAdjustment,pickAdjustmentColor:bridge.pickAdjustmentColor})
  }));
  registry.register('console',ctx=>createConsoleEditor(ctx));
  registry.register('agent',ctx=>mountAgentExtension(ctx,bridge));
}

// UV editors paint synchronously into their own canvases. Share only a small
// scratch buffer, so visiting another channel cannot retain a second 4K image.
let uvRasterStrip,uvStripCanvas;
function drawPreviewChannel(canvas,frame,channel,guide,width=frame.request.size,height=width){
  const {pixels,request:{size}}=frame,stripHeight=Math.min(128,size);
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const context=canvas.getContext('2d');
  const resize=width!==size||height!==size;
  if(resize){
    // Resample one band at a time instead of allocating a second full frame.
    uvStripCanvas??=document.createElement('canvas');
    if(uvStripCanvas.width!==size||uvStripCanvas.height!==stripHeight){
      uvStripCanvas.width=size;uvStripCanvas.height=stripHeight;
    }
    context.clearRect(0,0,width,height);
  }
  const target=resize?uvStripCanvas.getContext('2d'):context;
  if(uvRasterStrip?.width!==size)uvRasterStrip=context.createImageData(size,stripHeight);
  const {data}=uvRasterStrip;
  for(let top=0;top<size;top+=stripHeight){
    const bottom=Math.min(top+stripHeight,size);
    renderChannel(pixels,size,channel,data,top*size,guide);
    target.putImageData(uvRasterStrip,0,resize?0:top,0,0,size,bottom-top);
    if(resize){
      const y=Math.round(top*height/size),rows=Math.round(bottom*height/size)-y;
      if(rows)context.drawImage(uvStripCanvas,0,0,size,bottom-top,0,y,width,rows);
    }
  }
}
function createImageEditor(ctx,bridge,uv){
  const {host,project,state}=ctx,lifecycle=new AbortController(),signal=lifecycle.signal;
  let disposed=false,shown=true,space=false,nav=null,zoom=state.zoom||1,pan=state.pan||[0,0],mode=state.tool||'orbit',channel=state.channel||'color',frame=null,drawnChannel=null;
  const toolbar=el('div','editor-toolbar'),stage=el('div','editor-image-stage'),canvas=el('canvas');
  const footer=el('div','editor-status-bar'),status=el('output','editor-message editor-status-text');
  const uvShortcutHints=el('span','editor-shortcut-hints');uvShortcutHints.setAttribute('aria-hidden','true');
  setShortcutHints(uvShortcutHints,[['空格','平移'],['滚轮','缩放'],['Home','适应']]);
  canvas.setAttribute('aria-label',uv?'UV 画布':'材质贴图画布');stage.tabIndex=0;stage.append(canvas);footer.append(status,uvShortcutHints);
  host.append(toolbar,stage,footer);
  const controls=surfaceControls(controlsHost()),elements=controls.elements;elements['brush-radius'].closest('label').hidden=true;elements['uv-brush-cursor'].className='area-uv-cursor';stage.append(elements['uv-brush-cursor']);elements['live-uv']=canvas;elements['viewport']=controls.dummy;
  function controlsHost(){const dummy=el('div');return dummy;}
  const targetName=el('span','texture-paint-target');
  if(!uv)toolbar.append(targetName,button('适应',()=>{zoom=1;pan=[0,0];layout();}),button('100%',()=>{zoom=textureLayout(project.document,slot||project.document?.source.material).size/Math.max(1,extent());layout();}));
  const channels=choice('图像通道',paintChannels.map(k=>[k,channelSpecs[k].name]),channel,value=>{channel=value;sync();ctx.onChange();});toolbar.append(channels);
  enhanceSelectMenu(channels,uv?{optionIcon:channelMenuIcon}:{menuIcon:channelMenuIcon});
  let slot=state.textureSet||'',slotNames='',slotDocument,slotSources={},slotDraft=null,slotFrame=null,slotStatus=null;
  const slotPicker=choice('UV 纹理集',[],slot,value=>{
    slot=value;resetSlot();sync();bridge.viewportDisplayChanged();ctx.onChange();
  });
  if(uv){
    toolbar.append(slotPicker);enhanceSelectMenu(slotPicker,{optionIcon:()=>workspaceIcons.material});
    channels.parentElement.classList.add('uv-channel');
    slotPicker.parentElement.classList.add('uv-texture-set');
  }
  let imageWidth=1,imageHeight=1,sourceSize=null,directImage=null;
  // Other pages may still inherit the full shared stack even when 1001
  // has its own smaller map. Keep the shared preview resolution separate.
  let sharedWidth=1,sharedHeight=1;
  // Native material frames have square, power-of-two tiers. They do not
  // determine the UV image dimensions or its pixel coordinate system.
  const slotLimit=()=>Math.min(4096,Math.max(512,2**Math.ceil(Math.log2(Math.max(sharedWidth,sharedHeight)))));
  const slotView=uv&&createLiveView({canvas:el('canvas'),guide:el('canvas'),renderCanvas:false,viewport:{showLivePaint(){}},
    context:()=>{
      const doc=project.document;
      if(!shown||!slot||!doc||directImage)return null;
      const tileBase=!Object.hasOwn(doc.paint.textureSets??{},slot);
      const prefs=bridge.preferences(),textureLimit=slotLimit(),fastSize=textureLimit===1024?1024:512;
      return {id:doc.id,revision:doc.revision,textureSet:slot,tileBase,key:JSON.stringify([doc.id,doc.revision,slot,tileBase,textureLimit]),
        textureLimit,fastSize,detail:prefs.autoDetail&&textureLimit>fastSize,detailDelay:prefs.detailDelay};
    },
    onFrame(next){
      if(directImage||next.request.textureSet!==slot||next.request.id!==project.document?.id)return;
      const size=slotLimit();
      slotFrame=next.request.size<=size?next:{...next,pixels:reduceMaterial(next.pixels,next.request.size,size),request:{...next.request,size}};
      updateTextureUsage(slotView,{sources:[next.pixels,slotFrame.pixels],textures:[]});
      displayFrame(slotFrame,channel);updateStatus();
    },
    onStatus(message,error,detail){
      if(detail?.phase==='hidden')updateTextureUsage(slotView,null);
      slotStatus={...detail,error,message};updateStatus();
    }
  });
  function resetSlot(){
    directImage=null;slotFrame=null;slotDraft=null;slotDocument=null;slotStatus=null;releaseRaster();slotView.clear();
  }
  let uvModel,uvProject=state.textureSetProject,uvNames=[],queried=false,activeMaterial;
  const uvSizes=new Map();
  function updateSlot(doc){
    if(!uv||!doc)return;
    const scene=project.scene;
    const model=textureModelKey(doc),editable=doc.source.format==='glb'&&!doc.source.preservedSurface;
    if(model!==uvModel){
      // The empty slot follows the active layer stack. A pinned image must
      // keep the actual material when that stack changes in another editor.
      let next=slot;
      if(uvProject&&uvProject!==doc.id)next='';
      else if(!slot&&uvEditor?.pinned()&&activeMaterial)next=activeMaterial;
      if(next===doc.source.material)next='';
      if(slot!==next){slot=next;resetSlot();}
      activeMaterial=doc.source.material;
      uvProject=doc.id;uvModel=model;uvNames=[];uvSizes.clear();queried=false;
    }
    // During a GLB rebuild the viewport temporarily clears its material index.
    // An empty index must not switch the UV channel back to the primary stack.
    if(editable&&scene?.projectId===doc.id&&scene.uvMaterials){
      const names=[...scene.uvMaterials()];
      if(names.length)uvNames=names;
    }
    const available=new Set([...Object.keys(doc.paint.textureSets??{}),...uvNames]);
    if(editable&&slot&&!uvNames.length&&!available.has(slot)){
      available.add(slot);
      // A maximized UV area can have no viewport at all. Confirm restored
      // unpainted slots once against the current file's material catalogue.
      if(!queried){
        queried=true;
        readTextureCatalogue(doc).then(({textureSlots})=>{
          if(disposed||model!==uvModel||uvNames.length)return;
          uvNames=Object.keys(textureSlots);sync();
        },()=>{}); // Mesh preview reports load failures and allows a retry.
      }
    }
    available.delete(doc.source.material);
    const names=[...available],key=JSON.stringify([doc.id,doc.source.material,names]);
    if(slotNames!==key){
      slotNames=key;
      if(slot&&!names.includes(slot)){slot='';resetSlot();}
      slotPicker.replaceChildren(new Option(doc.source.material,''),...names.map(n=>new Option(n,n)));
      slotPicker.value=slot;visible(slotPicker,!!names.length);syncSelectMenu(slotPicker);
    }
    const name=slot||doc.source.material,source=scene?.projectId===doc.id?scene:null;
    const sizeKey=JSON.stringify([name,channel]),dimensions=source?.uvImageSize?.(name,channel);
    if(dimensions)uvSizes.set(sizeKey,dimensions);
    sourceSize=uvSizes.get(sizeKey);
    if(!sourceSize){
      const stack=slot?doc.paint.textureSets?.[slot]:doc.paint;
      const maps=stack?.layers?.[0]?.maps,asset=doc.paint.assets?.[maps?.[channel]??maps?.color];
      if(asset?.width&&asset.height)sourceSize=[asset.width,asset.height];
    }
    const configured=doc.paint.textureLayout?.[name]?.size;
    const pages=textureLayout(doc,name);
    const [w,h]=sourceSize??[pages.size,pages.size],scale=configured?configured/Math.max(w,h):1;
    const sw=Math.max(1,Math.round(w*scale)),sh=Math.max(1,Math.round(h*scale));
    const [width,height]=pageDimensions(pages,1001,[sw,sh]);
    if(width!==imageWidth||height!==imageHeight||sw!==sharedWidth||sh!==sharedHeight){
      imageWidth=width;imageHeight=height;sharedWidth=sw;sharedHeight=sh;
      if(slot&&!directImage)slotDocument=null;
      layout();uvEditor.refresh();
    }
    const untouched=slot&&channel==='color'&&!configured&&!Object.hasOwn(doc.paint.textureSets??{},slot)&&!doc.paint.sourceMaterials?.[slot];
    const original=untouched&&(source?.uvColorImage?.(slot)??(!source&&slotDocument===doc?directImage:null));
    if(original){
      if(directImage!==original){
        resetSlot();directImage=original;slotDocument=doc;
        canvas.width=imageWidth;canvas.height=imageHeight;
        canvas.getContext('2d').drawImage(original,0,0,imageWidth,imageHeight);
        drawnChannel=channel;
      }
      return;
    }
    if(directImage)resetSlot();
    if(slot&&slotDocument!==doc){
      slotSources=materialImageSources(doc.paint.imageDocuments,doc.paint.textureSets?.[slot]?.layers??[]);
      slotDocument=doc;slotDraft=null;slotView.refresh();
    }
  }
  function uvMaterial(){return slot?{frame:slotFrame,status:slotStatus}:bridge.materialPreview();}
  const exitInspection=button('',bridge.clearMaterialInspection),retry=button('重试预览',()=>slot?slotView.retryDetail():void bridge.retryPreview().catch(ctx.error));
  exitInspection.hidden=retry.hidden=true;if(uv)footer.prepend(exitInspection,retry);
  function syncTextureHints(){
    if(ctx.root.dataset.statusTool!==mode)ctx.root.dataset.statusTool=mode;
    setShortcutHints(uvShortcutHints,actionHints(mode));
  }
  async function chooseTextureTool(next){
    if(uv||painter.isEditing()||bridge.busy())return;
    try{
      if(next!=='orbit'&&!await bridge.selectSurfaceTarget(project.layerId,next))return;
      if(disposed||next!=='orbit'&&next!==paintPlane(project,bridge))return;
      selection.stop();mode=next;painter.setMode(mode);layout();
      syncTextureHints();stage.focus({preventScroll:true});
    }catch(error){ctx.error(error);}
  }
  if(!uv){
    for(const [id,label] of [['orbit','抓手'],['paint','画笔'],['mask','蒙版']])
      toolbar.append(button(label,()=>chooseTextureTool(id)));
    toolbar.append(button('新建绘制层',async()=>{
      if(!bridge.canAddMaterialLayer()||painter.isEditing()||bridge.busy())return;
      try{
        const before=new Set(project.document.paint.layers.map(l=>l.id)),origin=project.origin();
        const doc=await project.commands([bridge.materialLayerOperation('paint')],origin);
        const added=doc.paint.layers.findLast(l=>!before.has(l.id));
        if(!disposed&&added&&project.document.id===origin.id&&project.document.paint.layers.some(l=>l.id===added.id))
          project.selectLayer(added.id);
      }catch(error){ctx.error(error);}
    }));
    host.insertBefore(controls.bar,stage);
  }
  let uvEditor;
  function extent(){
    if(!uv)return Math.max(1,Math.min(stage.clientWidth,stage.clientHeight)-32);
    // Sidebar and tool rails float above the same full-stage UV coordinates.
    const width=stage.clientWidth;
    return Math.max(1,Math.min(Math.max(width-108,width*.68),(stage.clientHeight-40)*imageWidth/imageHeight));
  }
  const horizontalCenter=()=>stage.clientWidth/2;
  if(uv)uvEditor=createUVEditor({ctx,bridge,stage,canvas,toolbar,footer,hints:uvShortcutHints,signal,
    followMaterial:name=>{
      const doc=project.document;
      if(!name||!doc||name===(slot||doc.source.material))return false;
      if(name!==doc.source.material&&![...slotPicker.options].some(option=>option.value===name))return false;
      slotPicker.value=name===doc.source.material?'':name;
      syncSelectMenu(slotPicker);slotPicker.onchange();return true;
    },
    material:()=>slot||project.document?.source.material,handHeld:()=>space||!!nav,
    resolution:(axis=0)=>axis%2?imageHeight:imageWidth,
    showTiles:()=>!uvMaterial().inspection&&channel,
    view:()=>{
      const width=stage.clientWidth,height=stage.clientHeight,base=extent(),size=base*zoom;
      const sizeY=size*imageHeight/imageWidth;
      return {width,height,size,sizeY,zoom,pan,extent:base,left:horizontalCenter()-size/2+pan[0],top:(height-sizeY)/2+pan[1]};
    },
    setView:(next,offset)=>{zoom=next;pan=offset;layout();stage.focus({preventScroll:true});}
  });
  function updateStatus(size=extent()){
    const {inspection,status:preview}=uv?uvMaterial():{};
    const page=uv&&!inspection&&uvEditor?.pageStatus();
    const width=uv?page?.size??imageWidth:textureLayout(project.document,project.document?.source.material).size;
    const original=sourceSize&&`原图 ${sourceSize[0]} × ${sourceSize[1]}`;
    const label=page?'UDIM '+page.page+'　'+page.size+' × '+page.size:
      original&&!inspection&&!preview?.error&&preview?.phase!=='error'
      ?original+(imageWidth!==sourceSize[0]||imageHeight!==sourceSize[1]?`　画布 ${imageWidth} × ${imageHeight}`:'')
      :materialPreviewText(frame,inspection,preview,project.document?.revision);
    const text=`${Math.round(size*zoom/width*1000)/10}%　${label}`;
    if(status.textContent!==text)status.textContent=text;
  }
  function layout(){
    if(!shown)return;
    const size=extent();
    if(uv)canvas.style.left=horizontalCenter()+'px';
    canvas.style.width=size+'px';canvas.style.height=(uv?size*imageHeight/imageWidth:size)+'px';
    canvas.style.transform=`translate(-50%,-50%) translate(${pan[0]}px,${pan[1]}px) scale(${zoom})`;
    controls.bar.hidden=uv||!['paint','mask'].includes(mode);
    updateStatus(size);
    if(uv)uvEditor.schedule();
    selection?.sync();ctx.onChange();
  }
  stage.addEventListener('pointerdown',event=>{if(uv&&((event.target!==stage&&event.target!==canvas)||uvEditor.busy()))return;
    if(event.button===1||event.button===0&&(space||(uv?uvEditor.pan():mode==='orbit'&&!event.target.closest('svg')))){nav={pointer:event.pointerId,x:event.clientX,y:event.clientY,pan:[...pan]};stage.setPointerCapture(event.pointerId);event.preventDefault();event.stopImmediatePropagation();}},{capture:true,signal});
  stage.addEventListener('pointermove',event=>{if(nav?.pointer!==event.pointerId)return;pan=canvasDragPan(nav,event);layout();},{signal});
  const end=event=>{if(nav?.pointer!==event.pointerId)return;nav=null;if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);};
  for(const name of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(name,end,{signal});
  stage.addEventListener('wheel',event=>{
    if(uv&&(uvEditor.busy()||event.target.closest('.uv-details,.uv-tool-rail')))return;
    event.preventDefault();
    const r=stage.getBoundingClientRect();
    [zoom,pan]=zoomCanvasPose(zoom,pan,zoom*canvasWheelFactor(event.deltaY,.001),.03,40,
      event.clientX-r.left-horizontalCenter(),event.clientY-r.top-r.height/2);
    layout();
  },{passive:false,signal});
  const painter=createSurfaceTools({viewport:{},host:controls.dummy,uvHost:stage,elements,preserveUnavailableMode:true,settingsKey:'arachne-area-brush:'+ctx.areaId,isHandHeld:()=>space||!!nav,uvClip:()=>selection?.clip(),onIdle:()=>sync(),
    context:()=>{
      const doc=project.document,l=selectedLayer(project);
      const origin={id:doc?.id,revision:doc?.revision,layerId:l?.id,target:mode==='mask'?'mask':'material'};
      const enabled=!uv&&!!frame&&frame.request.textureSet===doc?.textureSetName&&mode===paintPlane(project,bridge)&&
        (!bridge.busy()||bridge.materialStrokes.saving)&&bridge.materialStrokes.accepts(ctx.areaId,origin);
      return {...origin,enabled:false,uvEnabled:enabled,brushMaterial:doc?.source.material,brushColor:bridge.foreground(),maskValue:bridge.maskInk(),maskTarget:mode==='mask',
        layer:l?{...l,visible:layerIsVisible(doc.paint.layers,l),locked:!!layerLockOwner(doc.paint.layers,l)}:null};
    },
    preview:(op,origin)=>op?bridge.materialStrokes.preview(ctx.areaId,op,origin):bridge.materialStrokes.release(ctx.areaId,origin),
    commit:(op,origin)=>bridge.materialStrokes.submit(ctx.areaId,op,origin),sample:()=>false,place:()=>{}});
  const brushBinding=createBrushBinding({project,painter});
  if(!uv)brushPalette(stage,{signal,painter,bridge,mode:()=>mode,
    changed:()=>project.notifyView('paintColors'),
    tools:()=>[['抓手',()=>chooseTextureTool('orbit')],['选区',()=>elements['uv-select-tool'].click()],['套索',()=>elements['uv-lasso-tool'].click()]]});
  let selection=null,lastTarget;
  if(!uv){selectionControls(elements,toolbar,stage);selection=bridge.createSelection({pane:stage,canvas,elements,isHandHeld:()=>space||!!nav,
    context:()=>{const doc=project.document,l=selectedLayer(project),editable=!!l&&!layerLockOwner(doc.paint.layers,l)&&!bridge.busy();return {active:true,interactive:!painter.isEditing()&&!nav,id:l?.id,projectId:doc?.id,revision:doc?.revision,canTransform:editable&&l.kind==='paint'&&!!l.strokes?.length,canClear:editable&&l.kind==='paint'&&!!l.strokes?.length,canFillMaterial:editable&&l.kind==='paint',canFillMask:editable};},
    activate:()=>{mode='select';painter.setMode('orbit');return true;},preview:op=>project.draft(op),commit:(op,owner)=>project.commands([op],{id:owner.projectId,revision:owner.revision}).then(()=>true,error=>{ctx.error(error);return false;}),fillOperation:(rect,target,value,polygon)=>painter.fillUV(rect,target,value,polygon)});}
  host.addEventListener('keydown',event=>{if(event.target.closest('input,textarea,select,.custom-select'))return;const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(!uv&&!mod&&!event.altKey&&!event.shiftKey&&(key==='['||key===']')&&painter.adjustRadius(key==='['?-1:1,true)){
      event.preventDefault();event.stopPropagation();return;
    }
    if(uv&&uvEditor.keydown(event)){event.preventDefault();event.stopPropagation();return;}
    if(key===' '){space=true;event.preventDefault();}else if(mod&&key==='z'){event.preventDefault();void project.travel(event.shiftKey?'redo':'undo').catch(ctx.error);}else if(key==='escape'){nav=null;painter.cancel({preserveMode:true});selection?.cancel();}else if(!uv&&key==='m')elements['uv-select-tool'].click();else if(!uv&&key==='v')selection.start();else if(!uv&&key==='enter'&&selection.isTransforming())void selection.apply();else if(!uv&&key==='b'){void chooseTextureTool('paint');}else if(!uv&&key==='h'){void chooseTextureTool('orbit');}else if(key==='x'||key==='d'){
      bridge.colorKey(key,mode==='mask'?'mask':'paint');project.notifyView('paintColors');
    }
    event.stopPropagation();
  },{signal});
  host.addEventListener('keyup',event=>{if(event.key===' ')space=false;},{signal});window.addEventListener('blur',()=>{space=false;nav=null;painter.cancel({preserveMode:true});},{signal});
  const resize=new ResizeObserver(layout);resize.observe(stage);
  function displayFrame(current,nextChannel){
    if(!current||current.request.id!==project.document?.id||directImage)return;
    if(!slot&&current.request.textureSet!==project.document.textureSetName)return;
    const size=current.request.size,scale=Math.min(1,size/Math.max(sharedWidth,sharedHeight));
    const width=uv&&sourceSize?Math.max(1,Math.round(sharedWidth*scale)):size;
    const height=uv&&sourceSize?Math.max(1,Math.round(sharedHeight*scale)):size;
    if(current===frame&&nextChannel===drawnChannel&&canvas.width===width&&canvas.height===height)return;
    const legacyUV=uv&&(project.document.source.format!=='glb'||project.document.source.preservedSurface);
    drawPreviewChannel(canvas,current,nextChannel,legacyUV&&!current.request.inspectMask,width,height);
    frame=current;drawnChannel=nextChannel;
    canvas.dataset.materialInspection=current.request.inspectMask?'mask':current.request.isolatedLayer?'layer':'';
    // UDIM pages without an override sample this frame for the active channel.
    if(uv&&project.document.paint.textureLayout?.[slot||project.document.source.material]?.tiles.length)uvEditor?.schedule();
  }
  function releaseRaster(){
    frame=null;drawnChannel=null;canvas.width=canvas.height=1;delete canvas.dataset.materialInspection;
  }
  function sync(reselect=false){
    if(disposed||!shown)return;
    updateSlot(project.document);
    if(uv){
      uvEditor.sync();
      if(!frame&&drawnChannel&&channel!==drawnChannel)releaseRaster();
    }
    else if(!painter.isEditing()&&project.document){
      const doc=project.document,layer=selectedLayer(project),plane=paintPlane(project,bridge);
      const key=JSON.stringify([doc.id,doc.source.material,layer?.id,plane]);
      if(key!==lastTarget){
        if(lastTarget)selection.stop(true);
        lastTarget=key;
        mode=plane==='view'?'orbit':plane;
        painter.setMode(mode);layout();
      }
      const text=doc.source.material+' / '+(layer?.name||'未选择图层')+(plane==='mask'?' / 蒙版':'');
      if(targetName.textContent!==text)targetName.textContent=targetName.title=text;
      syncTextureHints();
    }
    const material=uv?uvMaterial():null,current=material?material.frame:project.frame;
    if(frame&&(frame.request.id!==project.document?.id||frame.request.textureSet!==(slot||project.document?.textureSetName)||!current&&(frame.request.inspectMask||frame.request.isolatedLayer))){
      releaseRaster();
    }
    const mask=!!current?.request.inspectMask,nextChannel=mask?'color':channel;
    displayFrame(current,nextChannel);
    if(uv){
      syncInspectionControl(exitInspection,material.inspection,project.document);
      const disabled=material.inspection?.kind==='mask';
      if(channels.disabled!==disabled){channels.disabled=disabled;syncSelectMenu(channels);}
      retry.hidden=!(material.status?.error||material.status?.phase==='error');
    }
    updateStatus();
    brushBinding.sync(reselect);
    painter.render();selection?.sync();ctx.title.textContent=project.document?.name||'';}
  const unsub=project.subscribe(event=>sync(event.kind==='resource'));sync();painter.setMode(mode);layout();
  headerControls(ctx,toolbar);
  return {kind:uv?'uv':'texturePaint',domain:'material',sync,wantsMainMaterial:()=>!slot,
    preferencesChanged(){if(slot)slotView.preferencesChanged();},
    previewSlotEdit(op){
      if(!slot)return;
      const edit=Array.isArray(op)?op[0]:op;
      const next=edit?.op==='textureSet'&&edit.name===slot?edit.edit:edit&&Object.hasOwn(slotSources,edit.documentId)?op:null;
      if(next!==slotDraft){slotDraft=next;slotView.update(next);}
    },getBrushSettings:()=>painter.getSettings(),setBrushSettings:settings=>painter.setSettings(settings),setPaintMode(next){selection?.stop();mode=next;painter.setMode(next);layout();},getState:()=>({zoom,pan,channel,tool:mode,...(uv?uvEditor.state():{}),...(slot||uvEditor?.pinned()?{textureSet:slot||activeMaterial,textureSetProject:uvProject}:{})}),isEditing:()=>!!nav||uv&&uvEditor.busy()||painter.isEditing()||selection?.isTransforming()||selection?.isDragging(),
    setVisible(visible){
      if(shown===visible)return;
      shown=visible;
      if(uv)slotView.setVisible(visible);
      if(visible){sync();if(slot)slotView.refresh();}
      else if(slot)resetSlot();
      else releaseRaster();
    },
    dispose(){disposed=true;unsub();if(uv)slotView.dispose();else bridge.materialStrokes.release(ctx.areaId);lifecycle.abort();resize.disconnect();painter.dispose();brushBinding.dispose();selection?.dispose();releaseRaster();}};
}

function createLibraryEditor(ctx,bridge,film=false){
  const rail=libraryRail(ctx,(key,nextScope)=>{
    if(nextScope){scope=nextScope;scopeSelect.value=scope;syncSelectMenu(scopeSelect);}
    kind=key;viewGeneration++;sync();ctx.onChange();
  },film);
  const host=rail.main,{project,state}=ctx,toolbar=el('div','editor-toolbar'),body=el('div','editor-scroll'),status=el('output','editor-message');host.append(toolbar,body,status);
  let key='',kind=film&&!state.scope?'plates':state.kind||'materials',query=state.query||'',scope=state.scope==='personal'?'personal':'project',pickedAsset=null,personal,scopeSelect,createResource,savePersonal,selectionGeneration=0,viewGeneration=0,disposed=false;
  enableResourceGridKeys(body);
  const search=el('input','editor-search-field');search.type='search';search.placeholder='搜索资源';search.setAttribute('aria-label','搜索资源');search.value=query;search.oninput=()=>{query=search.value;key='';sync();ctx.onChange();};toolbar.append(search);
  enableResourceSearchKeys(search);
  function execute(ops,origin){return project.commands(ops,origin).catch(error=>{status.textContent=error.message;ctx.error(error);return false;});}
  function matching(doc,terms=searchTerms(query)){
    if(film&&kind==='plates'){
      const items=bridge.film.current?.media??[];
      return filterSearch(items,terms,([,item])=>item.name);
    }
    const entries=Object.entries(doc.paint[kind]||{}).filter(([,item])=>!isSelectionAsset(item));
    return filterSearch(entries,terms,([,item])=>item.name);
  }
  const personalHost=el('div','editor-scroll personal-editor-host');host.insertBefore(personalHost,status);
  personal=createPersonalShelf({
    host:personalHost,read:()=>project.document,canEdit:()=>!bridge.busy(),fillDestination:bridge.fillDestination,
    importResource:async(item,revision,placement)=>{
      const view=viewGeneration,selection=selectionGeneration;
      const showSmart=item.kind==='smartMaterials'?bridge.prepareSmartApply():null;
      const result=await bridge.importPersonal(item,revision,placement);
      return result===false?false:{result,view,selection,showSmart};
    },
    onImported:(packet,projectId,projectQuery,focus)=>{
      if(disposed||project.document?.id!==projectId||packet.view!==viewGeneration||packet.selection!==selectionGeneration)return false;
      const result=packet.result;
      if(result.resource.kind==='smartMasks')return true;
      if(result.resource.kind==='smartMaterials'){packet.showSmart(result.resource.id);return true;}
      query=search.value=projectQuery;
      scope='project';scopeSelect.value=scope;syncSelectMenu(scopeSelect);
      kind=result.resource.kind==='images'?'assets':result.resource.kind;
      if(kind==='assets')pickedAsset=result.resource.id;else project.selectResource({library:kind,id:result.resource.id});
      key='';sync();ctx.onChange();
      revealSelectedResource(body,focus);
    }
  });
  personal.restoreSelection(state.personalId);
  scopeSelect=choice('资源库范围',[['project','当前项目'],['personal','个人']],scope,value=>{
    scope=value;
    if(scope!=='project'&&kind==='plates')kind='assets';
    if(scope==='project'&&['smartMaterials','smartMasks'].includes(kind))kind='materials';
    viewGeneration++;key='';sync();ctx.onChange();
  });toolbar.prepend(scopeSelect);enhanceSelectMenu(scopeSelect,{menuIcon:optionIcons({project:'folder',personal:'star'})});
  if(scope==='project'&&['smartMaterials','smartMasks'].includes(kind))kind='materials';
  if(kind==='plates'&&(!film||scope!=='project'))kind='assets';
  createResource=button('＋ 新建',async()=>{
    if(kind==='assets'){file.click();return;}
    const id=crypto.randomUUID(),library=kind,origin=project.origin(),selection=selectionGeneration,view=viewGeneration;
    const patch={name:library==='materials'?'新材质':'新笔刷',graph:library==='materials'?defaultLibraryMaterial():defaultBrushGraph()};
    const result=await execute([{op:'library',library,id,action:'create',patch}],origin);
    if(result===false||disposed)return;
    if(project.document?.id===origin?.id&&scope==='project'&&kind===library&&view===viewGeneration&&selection===selectionGeneration&&Object.hasOwn(project.document.paint[library]||{},id))project.selectResource({library,id});
    else status.textContent='资源已新建，保留当前选择。';
  });toolbar.append(createResource);
  const mapDialog=createMaterialMapDialog({
    read:()=>project.document,origin:()=>project.origin(),upload:bridge.importProjectMaps,
    save:async(patch,origin)=>{
      const id=crypto.randomUUID(),view=viewGeneration,selection=selectionGeneration;
      await project.commands([{op:'library',library:'materials',id,action:'create',patch}],origin);
      if(!disposed&&project.document?.id===origin.id&&scope==='project'&&kind==='materials'&&
        view===viewGeneration&&selection===selectionGeneration){
        search.value=query='';key='';project.selectResource({library:'materials',id});ctx.onChange();
      }
    }
  });
  const fromMaps=chromeButton(button('从贴图创建材质',()=>mapDialog.open()),'image');
  toolbar.append(fromMaps);
  savePersonal=button('保存到个人库',()=>void personal.save(kind==='assets'?'images':kind,kind==='assets'?pickedAsset:project.resource?.library===kind?project.resource.id:null));toolbar.append(savePersonal);
  const selectedMaterial=()=>project.resource?.library==='materials'?project.resource.id:null;
  function applyMaterial(id){
    const material=project.document?.paint.materials?.[id];
    if(!material||bridge.busy())return;
    void bridge.applyLibraryFill(id);
  }
  const fill=button('创建填充层',()=>applyMaterial(selectedMaterial()));
  const preview=button('查看大图',()=>viewAsset(pickedAsset,preview));
  const browse=libraryBrowseControls(ctx,search,fill,preview);
  let source;
  const addToSequence=button('加入序列',async()=>{
    const studio=bridge.film.current;
    if(!studio||bridge.busy())return;
    if(kind==='plates')return studio.insertMedia(source);
    const doc=project.document,item=doc.paint.assets[pickedAsset];
    if(!item)return;
    try{
      const response=await fetch('/api/projects/'+doc.id+'/paint/assets/'+pickedAsset);
      if(!response.ok)throw Error('图片读取失败');
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(studio===bridge.film.current)await studio.addImage({bytes,name:item.name});
    }catch(e){ctx.error(e);}
  });
  if(film){
    ctx.root.classList.add('film-library');
    browse.append(addToSequence);
  }
  function viewAsset(id,from){
    if(id&&project.document?.paint.assets[id])bridge.viewAsset(id,from,matching(project.document).map(([asset])=>asset));
  }
  const file=el('input');file.type='file';file.accept='image/png';file.hidden=true;file.onchange=()=>{if(file.files[0])void bridge.importAsset(file.files[0]);file.value='';};host.append(file);
  function sync(){
    const doc=project.document;if(!doc)return;
    if(pickedAsset&&!doc.paint.assets[pickedAsset])pickedAsset=null;
    const projectScope=scope==='project',image=kind==='assets',plates=kind==='plates';
    rail.select(kind);
    personal.set({kind:image?'images':kind,query,active:!projectScope});
    body.hidden=!projectScope;
    createResource.hidden=savePersonal.hidden=!projectScope||plates;
    fromMaps.hidden=!projectScope||kind!=='materials';
    fromMaps.disabled=bridge.busy();
    const terms=projectScope?searchTerms(query):[];
    const entries=projectScope?matching(doc,terms):[];
    const selected=plates?source:image?pickedAsset:project.resource?.library===kind?project.resource.id:null;
    const visibleSelection=entries.some(([id])=>id===selected);
    addToSequence.hidden=!projectScope||!image&&!plates;
    addToSequence.disabled=bridge.busy()||!visibleSelection;
    savePersonal.disabled=bridge.busy()||!visibleSelection;
    fill.hidden=!projectScope||kind!=='materials';syncFillAction(fill,bridge.fillDestination(),!bridge.busy()&&visibleSelection);
    preview.hidden=!projectScope||!image;preview.disabled=!visibleSelection;
    ctx.title.textContent=doc.name;
    if(!projectScope)return;

    const next=JSON.stringify([doc.id,kind,entries,terms]);
    if(next!==key){
      key=next;
      const focused=body.contains(document.activeElement)?document.activeElement.dataset.resourceId:null;
      body.classList.add('library-grid');
      body.replaceChildren(...entries.map(([id,item])=>{
        const card=button('',()=>{
          if(plates){source=id;sync();}
          else if(image){pickedAsset=id;sync();}
          else project.selectResource({library:kind,id});
        },item.name);
        card.className='library-tile';card.dataset.resourceId=id;card.setAttribute('aria-label',item.name);
        if(plates){
          card.append(resourcePreview('images',item,()=>'/api/projects/'+doc.id+'/composition/'+item.sha),el('span','library-name',item.name));
          card.ondblclick=()=>bridge.film.current?.insertMedia(id);
          card.title=item.name+'　双击加入序列';
        }else card.append(resourcePreview(image?'images':kind,item,asset=>'/api/projects/'+doc.id+'/paint/assets/'+asset+(image?'/preview':'')),el('span','library-name',item.name));
        if(image){
          card.ondblclick=()=>viewAsset(id,card);
          card.draggable=true;
          card.dataset.assetId=id;
          card.ondragstart=event=>{
            const current=project.document;
            if(current?.id!==doc.id||!Object.hasOwn(current.paint.assets,id)){
              event.preventDefault();ctx.error(Error('素材已变化，请重新拖动'));return;
            }
            startAssetDrag(event.dataTransfer,{id,projectId:current.id,revision:current.revision});
          };
          card.ondragend=endAssetDrag;
        }else if(kind==='materials'){
          bindMaterialTile(card,id,()=>project.document,()=>!bridge.busy());
          card.ondblclick=()=>applyMaterial(id);
        }
        return card;
      }));
      if(!entries.length)body.append(el('p','library-empty',terms.length?'没有匹配的资源':'当前项目还没有这类资源'));
      if(focused)body.querySelector('[data-resource-id="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
    }
    for(const tile of body.querySelectorAll('.library-tile'))tile.setAttribute('aria-pressed',String(tile.dataset.resourceId===selected));
  }
  const unsub=project.subscribe(event=>{if(event.kind==='resource')selectionGeneration++;sync();});sync();headerControls(ctx,toolbar);return {sync,getState:()=>({query,kind,scope,personalId:personal.selectedId,scroll:body.scrollTop}),dispose(){disposed=true;unsub();browse.remove();mapDialog.dispose();personal.dispose();rail.dispose();}};
}
function createSceneEditor(ctx,animation){
  const foldedRigs=new Set();
  const skeletons=()=>ctx.workspaceName==='animation'?ctx.project.document?.paint.animation?.armatures??[]:[];
  const {host,project,state}=ctx,toolbar=el('div','editor-toolbar editor-scene-tools'),search=el('input'),searchField=el('div','editor-search-field editor-scene-search'),list=el('div','editor-scroll editor-list editor-scene-list'),status=el('output','editor-status-text editor-scene-status');
  const closed=new Set(Array.isArray(state.collapsed)?state.collapsed.slice(0,1000):[]);
  const colClosed=new Set(Array.isArray(state.collapsedCollections)?state.collapsedCollections.slice(0,500):[]);
  let rootClosed=state.rootCollapsed===true,structureKey='',treeSelection=null,treeActive=null,treeExtra=null,restoredScroll=false;
  const empty=[],rowViews=new Map();let sourceItems=null,names=null,items=empty,itemKey='',itemVersion=0,lastScene=null,lastTree=null,lastActive=null,sceneRoot=null;
  let matches=0,totalObjects=0,collectionMatches=0,activeExtra=null;
  let renderFlags=null,renderSource=null,renderPending=false,renderDisposed=false,lastRenderKey='',renderRetryAt=0;
  const arrow='<svg class="chrome-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
  search.dataset.flow='scene.search';search.type='search';search.placeholder='搜索物体';search.setAttribute('aria-label','搜索物体');search.value=state.query||'';
  const clear=button('清除物体搜索',clearSearch);
  chromeButton(clear,'close','清除物体搜索');clear.classList.add('outline-search-clear');
  searchField.append(search,clear);
  const show=button('显示全部',()=>project.scene?.showAll?.());chromeButton(show,'eye','显示全部');show.title='显示全部物体';
  const locate=button('定位活动物体',locateActive);chromeButton(locate,'focus','定位活动物体');locate.title='定位活动物体 · .';
  locate.dataset.flow='scene.locate';clear.dataset.flow='scene.clear';show.dataset.flow='scene.showAll';
  const defaultOpts={
    showExclude:true,showSelectable:true,showEye:true,showRender:true,showHoldout:true,
    sortAlpha:false,syncSelection:true,
    exactMatch:false,caseSensitive:false,
    showCollections:true,showObjects:true,showChildren:true,
    showMeshes:true,showLights:true,showCameras:true,
    objectFilter:'all',invertFilter:false
  };
  const filters=[['all','全部'],['visible','可见'],['hidden','隐藏'],['selected','已选'],['active','活动'],['rendered','可渲染'],['excluded','已排除渲染']];
  const opts={
    ...defaultOpts,
    ...(state.outlineOptions&&typeof state.outlineOptions==='object'?state.outlineOptions:{}),
    objectFilter:filters.some(([id])=>id===(state.outlineOptions?.objectFilter??state.objectFilter))?(state.outlineOptions?.objectFilter??state.objectFilter):'all'
  };
  const filterDetails=el('details','outline-filter-details');
  const filterSummary=el('summary','outline-filter-trigger');
  filterSummary.setAttribute('aria-label','大纲筛选与限制开关');
  filterSummary.title='筛选器与限制开关';
  filterSummary.setAttribute('aria-expanded','false');
  const downCaret='<svg class="outline-filter-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  filterSummary.innerHTML=workspaceIcons.filter+downCaret;
  const filterPopover=el('div','outline-filter-popover');
  filterPopover.setAttribute('role','group');
  filterPopover.setAttribute('aria-label','大纲筛选器');
  filterDetails.append(filterSummary,filterPopover);
  chromeMenu(filterDetails,filterPopover);
  filterDetails.addEventListener('toggle',()=>filterSummary.setAttribute('aria-expanded',String(filterDetails.open)));

  const filterSection=(title)=>{
    const head=el('div','outline-filter-heading',title);
    filterPopover.append(head);
    return head;
  };
  const filterCheck=(parent,key,labelText,iconHtml='')=>{
    const row=el('label','outline-filter-check');
    if(iconHtml){
      const glyph=el('span','outline-filter-row-icon');
      glyph.innerHTML=iconHtml;
      row.append(glyph);
    }
    const input=document.createElement('input');
    input.type='checkbox';input.checked=!!opts[key];
    input.onchange=()=>{
      opts[key]=input.checked;
      if(key==='syncSelection')treeSelection=treeActive=treeExtra=null;
      syncFilterControls();changed();
    };
    row.append(input,el('span','',labelText));
    parent.append(row);
    return {row,input};
  };

  // 1. 限制开关
  filterSection('限制开关');
  const restrictionBar=el('div','outline-restriction-bar');
  restrictionBar.setAttribute('role','group');restrictionBar.setAttribute('aria-label','限制开关');
  const restrictionButtons={};
  for(const [key,icon,title] of [
    ['showExclude','excludeToggle','显示「集合启用/排除」勾选框'],
    ['showSelectable','selectable','显示「可选性（防误选）」开关'],
    ['showEye','eye','显示「在视图中隐藏」开关'],
    ['showRender','renderCamera','显示「在渲染中禁用」开关'],
    ['showHoldout','holdout','显示「阻隔（Holdout 抠洞）」开关']
  ]){
    const btn=button('',()=>{opts[key]=!opts[key];syncFilterControls();changed();},title);
    btn.className='outline-restriction-btn';
    btn.innerHTML=workspaceIcons[icon];
    btn.setAttribute('aria-pressed',String(opts[key]));
    restrictionButtons[key]=btn;
    restrictionBar.append(btn);
  }
  filterPopover.append(restrictionBar);

  // 2. 排序与选区同步
  const generalGroup=el('div','outline-filter-group');
  filterCheck(generalGroup,'sortAlpha','按首字母排序');
  filterCheck(generalGroup,'syncSelection','选区同步');
  filterPopover.append(generalGroup);

  // 3. 搜索选项
  filterSection('搜索');
  const searchGroup=el('div','outline-filter-group');
  filterCheck(searchGroup,'exactMatch','完全匹配');
  filterCheck(searchGroup,'caseSensitive','区分大小写');
  filterPopover.append(searchGroup);

  // 4. 滤镜(过滤)
  filterSection('滤镜(过滤)');
  const typeGroup=el('div','outline-filter-group');
  filterCheck(typeGroup,'showCollections','集合',areaIcons.collection);
  const objectCheck=filterCheck(typeGroup,'showObjects','物体',workspaceIcons.objectMode);

  const objectSub=el('div','outline-filter-sub');
  const stateRow=el('div','outline-filter-state-row');
  const filter=choice('物体状态筛选',filters,opts.objectFilter,()=>{opts.objectFilter=filter.value;syncFilterControls();changed();});
  filter.className='outline-filter-select';
  const invertBtn=button('',()=>{opts.invertFilter=!opts.invertFilter;syncFilterControls();changed();},'反转物体筛选条件');
  invertBtn.className='outline-filter-invert';
  invertBtn.setAttribute('aria-label','反转物体筛选条件');
  invertBtn.innerHTML='<svg class="chrome-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h12M7 7l-3 3 3 3M13 7l3 3-3 3"/></svg>';
  stateRow.append(filter,invertBtn);
  objectSub.append(stateRow);
  const childrenCheck=filterCheck(objectSub,'showChildren','物体子级');
  typeGroup.append(objectSub);

  const meshCheck=filterCheck(typeGroup,'showMeshes','网格',workspaceIcons.meshObject);
  const lightCheck=filterCheck(typeGroup,'showLights','灯光',workspaceIcons.lightSun);
  const camCheck=filterCheck(typeGroup,'showCameras','摄像机',workspaceIcons.renderCamera);
  filterPopover.append(typeGroup);

  function syncFilterControls(){
    objectCheck.input.checked=opts.showObjects;
    meshCheck.input.checked=opts.showMeshes;
    lightCheck.input.checked=opts.showLights;
    camCheck.input.checked=opts.showCameras;
    childrenCheck.input.checked=opts.showChildren;
    for(const [key,btn] of Object.entries(restrictionButtons))btn.setAttribute('aria-pressed',String(opts[key]));
    invertBtn.setAttribute('aria-pressed',String(opts.invertFilter));
    invertBtn.disabled=!opts.showObjects||opts.objectFilter==='all';
    if(filter.value!==opts.objectFilter||filter.disabled!==!opts.showObjects){
      filter.value=opts.objectFilter;
      filter.disabled=!opts.showObjects;
      syncSelectMenu(filter);
    }
    childrenCheck.input.disabled=!opts.showObjects;
    objectSub.toggleAttribute('data-disabled',!opts.showObjects);
    for(const item of [meshCheck,lightCheck,camCheck]){
      item.input.disabled=!opts.showObjects;
      item.row.toggleAttribute('data-disabled',!opts.showObjects);
    }
    const active=opts.objectFilter!=='all'||opts.invertFilter||opts.exactMatch||opts.caseSensitive||
      !opts.showCollections||!opts.showObjects||!opts.showChildren||!opts.showMeshes||!opts.showLights||!opts.showCameras;
    filterDetails.toggleAttribute('data-filter-active',active);
    list.toggleAttribute('data-hide-exclude',!opts.showExclude);
    list.toggleAttribute('data-hide-selectable',!opts.showSelectable);
    list.toggleAttribute('data-hide-eye',!opts.showEye);
    list.toggleAttribute('data-hide-render',!opts.showRender);
    list.toggleAttribute('data-hide-holdout',!opts.showHoldout);
  }
  syncFilterControls();

  const filterControl=filterDetails;
  const addCollectionBtn=button('新建集合',()=>{
    const origin=project.origin();if(!origin)return;
    void project.commands([{op:'sceneCollections',action:'add',parentId:null}],origin,{rebase:true}).catch(ctx.error);
  },'新建集合');
  chromeButton(addCollectionBtn,'collectionNew','新建集合');addCollectionBtn.classList.add('outline-add-collection');
  const hasTypeOrStateFilter=()=>opts.objectFilter!=='all'||!opts.showObjects||!opts.showMeshes||!opts.showChildren||!opts.showLights||!opts.showCameras;
  const filtering=()=>!!search.value.trim()||hasTypeOrStateFilter();
  const footer=el('div','editor-status-bar editor-scene-footer');
  footer.append(status,locate,show);
  searchField.addEventListener('click',event=>{if(!clear.contains(event.target))search.focus();});
  list.tabIndex=0;list.setAttribute('aria-label','场景物体列表');toolbar.append(searchField,filterControl,addCollectionBtn);host.append(toolbar,list,footer);
  const renderSources=()=>({source:renderFlags,overrides:project.document?.paint.renderVisibility});
  const renderState=name=>renderObjectVisible(renderFlags,project.document?.paint.renderVisibility,name);
  async function changeRendered(ids,visible,origin=project.origin()){
    if(!origin)return;
    const visibility=renderVisibilityPatch(project.scene?.sceneItems||[],ids,visible,renderSources());
    if(!Object.keys(visibility).length)return;
    await project.commands([{op:'renderVisibility',visibility}],origin,{rebase:true});
  }
  function loadRenderFlags(){
    const doc=project.document,sha=doc?.source?.files?.[doc.source.reviewSource];
    if(!doc||!sha||!project.scene||renderSource===sha||Date.now()<renderRetryAt)return;
    renderFlags=null;renderSource=sha;
    const unavailable=()=>{if(renderSource===sha){renderSource=null;renderRetryAt=Date.now()+5000;}};
    void fetch('/api/projects/'+doc.id+'/paint/render-objects').then(async response=>{
      if(!response.ok){unavailable();return;}
      const payload=await response.json();
      if(payload.sourceSha256!==sha){unavailable();return;}
      if(!renderDisposed&&renderSource===sha){renderFlags=payload.visibility;sync();}
    }).catch(unavailable);
  }
  const contextMenu=createSceneContextMenu({host,project,ctx,renderFlags:renderSources,changeRendered,selectRows});
  list.addEventListener('contextmenu',event=>{
    const colRow=event.target.closest('[data-scene-collection-id]');
    if(colRow){contextMenu.open(event,{kind:'collection',id:colRow.dataset.sceneCollectionId},treeSelection);return;}
    const camRow=event.target.closest('[data-scene-camera]');
    if(camRow){contextMenu.open(event,{kind:'camera'},treeSelection);return;}
    const bookmarkRow=event.target.closest('[data-scene-camera-bookmark]');
    if(bookmarkRow){contextMenu.open(event,{kind:'bookmarkCamera',id:bookmarkRow.dataset.sceneCameraBookmark},treeSelection);return;}
    const lightRow=event.target.closest('[data-scene-light-id]');
    if(lightRow){contextMenu.open(event,{kind:'light',id:lightRow.dataset.sceneLightId},treeSelection);return;}
    const row=event.target.closest('[data-scene-object-id]');
    contextMenu.open(event,row?Number(row.dataset.sceneObjectId):null,treeSelection,treeActive);
  });
  const rowFor=id=>rowViews.get(id)?.row;
  const rowIds=()=>[...rowViews.keys()];
  const extraRows=new Map(),collectionViews=[];
  const activeId=()=>treeSelection?treeActive:project.scene?.activeId;
  const selectedExtra=()=>treeSelection?treeExtra:project.sceneElement;
  function textMatches(candidate,query){
    if(!query)return true;
    const raw=String(candidate||'').normalize('NFKC'),q=query.normalize('NFKC');
    const a=opts.caseSensitive?raw:raw.toLocaleLowerCase();
    const b=opts.caseSensitive?q:q.toLocaleLowerCase();
    return opts.exactMatch?a===b:a.includes(b);
  }
  const matchesCameraType=query=>textMatches('摄像机',query)||textMatches('camera',query);
  const matchesLightType=query=>textMatches('灯光',query)||textMatches('light',query);
  function matchesObjectName(item,query){
    if(opts.caseSensitive||opts.exactMatch)return textMatches(item.label,query)||textMatches(item.sourceLabel,query);
    return outlineNameMatches(item,query);
  }
  function passesExtraFilter(selected,light=null){
    const visible=light?light.enabled:true;
    let matchesState;
    switch(opts.objectFilter){
      case 'selected':case 'active':matchesState=selected;break;
      case 'visible':matchesState=visible;break;
      case 'hidden':matchesState=!visible;break;
      case 'rendered':case 'excluded':
        // Cameras define views and have no render inclusion switch.
        if(!light)return false;
        matchesState=opts.objectFilter==='rendered'?light.enabled:!light.enabled;
        break;
      default:return true;
    }
    return matchesState!==opts.invertFilter;
  }
  function passesFilter(id,scene,selection){
    const item=items.find(x=>x.id===id);
    if(!opts.showObjects||!opts.showMeshes)return false;
    if(!opts.showChildren&&item?.parentId!=null)return false;
    const visibility=scene?.visibility.get(id);
    const rendered=item?renderState(item.sourceLabel):null;
    let ok=true;
    switch(opts.objectFilter){
      case 'visible':ok=visibility==='visible';break;
      case 'hidden':ok=visibility==='hidden'||visibility==='inherited';break;
      case 'selected':ok=selection.has(id);break;
      case 'active':ok=id===activeId();break;
      case 'rendered':ok=rendered!==false;break;
      case 'excluded':ok=rendered===false;break;
      default:ok=true;
    }
    if(opts.objectFilter!=='all'&&opts.invertFilter)ok=!ok;
    return ok;
  }
  const activeExtraRow=()=>list.querySelector('.editor-scene-extra-row[data-active-object]');
  function focusOutlineRow(row,center=false){
    if(!row){list.focus({preventScroll:true});return;}
    row.querySelector('.editor-layer-name')?.focus({preventScroll:true});
    row.scrollIntoView({block:center?'center':'nearest',inline:'nearest'});
  }
  function focusRow(id,{center=false}={}){focusOutlineRow(rowFor(id),center);}
  function locateActive(){
    const scene=project.scene;
    if(!scene||scene.dragging)return;
    if(activeExtra){
      if(!activeExtraRow()){
        const {name,light}=activeExtra,query=search.value.trim();
        if(!textMatches(name,query)&&!(light?matchesLightType(query):matchesCameraType(query)))search.value='';
        opts.showObjects=true;
        if(light)opts.showLights=true;
        else opts.showCameras=true;
        if(!passesExtraFilter(true,light))opts.objectFilter='all';
        rootClosed=false;
        changed();
      }
      focusOutlineRow(activeExtraRow(),true);
      return;
    }
    const id=activeId();
    const target=items.find(item=>item.id===id);
    if(!target)return;
    if(rowFor(id)){focusRow(id,{center:true});return;}
    for(const parent of outlineAncestors(items,id))closed.delete(parent);
    const {collections,members}=normalizeSceneCollections(project.document?.paint.sceneCollections);
    for(let owner=members[target.sourceLabel];owner;owner=collections.find(col=>col.id===owner)?.parentId)colClosed.delete(owner);
    if(!matchesObjectName(target,search.value.trim()))search.value='';
    opts.showObjects=true;
    opts.showMeshes=true;
    if(target.parentId!=null)opts.showChildren=true;
    if(!passesFilter(id,scene,new Set(treeSelection||scene.selectedIds)))opts.objectFilter='all';
    rootClosed=false;changed();focusRow(id,{center:true});
  }
  function selectTreeRows(ids,id){
    const scene=project.scene;
    // Keep locked and hidden rows in the tree, but never leave an
    // unrelated viewport object active as the next transform target.
    if(opts.syncSelection){
      const accepted=ids.filter(key=>outlineSelectable(key,scene.visibility,scene.blockedIds));
      if(project.sceneElement)project.selectSceneElement(null,'outline');
      if(accepted.length===ids.length){
        treeSelection=treeActive=treeExtra=null;
        scene.selectMany(ids,id);return;
      }
      if(scene.selectedIds.length||accepted.length)scene.selectMany(accepted,accepted.includes(id)?id:accepted.at(-1)??null);
    }
    treeSelection=ids;treeActive=id;treeExtra=null;sync();
  }
  function selectRows(ids,id){
    const scene=project.scene;if(!scene||scene.dragging)return;
    selectTreeRows(ids,id);
    focusRow(id);
  }
  function selectExtra(next){
    if(project.scene?.dragging)return;
    if(opts.syncSelection){
      treeSelection=null;treeActive=null;
      if(project.scene?.selectedIds?.length)project.scene.selectMany([],null);
      project.selectSceneElement?.(next,'outline');
    }else{
      treeSelection=[];treeActive=null;treeExtra=next;
    }
    sync();
    focusOutlineRow(activeExtraRow());
  }
  function extraNameButton(row,element,title){
    const key=element.kind+':'+element.id;
    row.dataset.outlineKey=key;
    extraRows.set(key,element);
    return button('',()=>selectExtra(element),title);
  }
  function setFold(id,collapse,recursive=false){
    if(id===null)rootClosed=collapse;
    if(id===null&&recursive){
      colClosed.clear();
      if(collapse)for(const col of project.document?.paint.sceneCollections?.collections??[])colClosed.add(col.id);
    }
    const branches=recursive?outlineBranches(items,id):id===null?[]:[id];
    for(const branch of branches){if(collapse)closed.add(branch);else closed.delete(branch);}
    changed();
  }
  function setCollectionFold(id,collapse,recursive){
    const data=normalizeSceneCollections(project.document?.paint.sceneCollections);
    const ids=recursive?collectionSubtreeIds(data.collections,id):[id];
    for(const key of ids){if(collapse)colClosed.add(key);else colClosed.delete(key);}
    if(recursive){
      const members=items.filter(item=>ids.has(data.members[item.sourceLabel]));
      for(const key of outlineBranches(members)){
        if(collapse)closed.add(key);else closed.delete(key);
      }
    }
    changed();
  }
  function foldLevel(expand){
    if(rootClosed){if(expand)setFold(null,false);return;}
    const data=opts.showCollections?normalizeSceneCollections(project.document?.paint.sceneCollections):null;
    const {rootCollapsed,branches}=outlineFoldLevel(items,closed,expand,data,colClosed);
    if(rootCollapsed){setFold(null,true);return;}
    for(const id of branches){
      const target=typeof id==='string'?colClosed:closed;
      if(expand)target.delete(id);else target.add(id);
    }
    changed();
  }
  let restoringOutlineFocus=false;
  const staleOutlineShortcut=modelShortcutGuard(list,{restoringFocus:()=>restoringOutlineFocus});
  list.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||staleOutlineShortcut(event))return;
    const scene=project.scene;if(!scene||scene.dragging||event.metaKey||event.ctrlKey)return;
    const row=event.target.closest('[data-scene-object-id]'),colRow=event.target.closest('[data-scene-collection-id]'),lightRow=event.target.closest('[data-scene-light-id]'),bookmarkRow=event.target.closest('[data-scene-camera-bookmark]');
    const id=row?Number(row.dataset.sceneObjectId):activeId(),keyName=event.key;
    const stop=()=>{event.preventDefault();event.stopPropagation();};
    if(!event.altKey&&!event.shiftKey&&keyName.toLowerCase()==='m'&&row&&!colRow&&!lightRow&&!bookmarkRow&&
        !event.target.closest('input,textarea,select,[contenteditable]')&&!project.sceneElement){
      const ids=treeSelection??scene.selectedIds;
      if(!ids.includes(id))return;
      stop();
      if(!event.repeat){
        const rect=row.getBoundingClientRect();
        contextMenu.openMove({clientX:rect.left+30,clientY:rect.bottom},ids);
      }
      return;
    }
    if(!event.altKey&&event.shiftKey&&event.code==='KeyD'&&row&&!colRow&&!lightRow&&!bookmarkRow&&scene.editObjects&&
      !event.target.closest('input,textarea,select,[contenteditable]')&&!project.sceneElement){
      const ids=treeSelection??scene.selectedIds;
      if(!ids.includes(id))return;
      stop();
      const active=activeId();
      if(!event.repeat)void Promise.resolve().then(()=>scene.editObjects('duplicateObjects',ids,active)).catch(ctx.error);
      return;
    }
    if(!event.altKey&&!event.shiftKey&&['Delete','Backspace','x','X'].includes(keyName)&&
      !event.target.closest('input,textarea,select,[contenteditable]')&&row&&!colRow&&!lightRow&&!bookmarkRow){
      const ids=treeSelection??scene.selectedIds;
      if(!ids.includes(id)||project.sceneElement)return;
      stop();
      if(!event.repeat){
        const rect=row.getBoundingClientRect();
        void scene.deleteObjects?.(ids,keyName.toLowerCase()==='x'?{clientX:rect.left+30,clientY:rect.bottom}:null)?.catch(ctx.error);
      }
      return;
    }
    if(keyName==='F2'&&!event.altKey){
      stop();
      const anchor=colRow||lightRow||bookmarkRow||row||(event.target===list&&rowFor(id));
      if(!anchor||event.repeat)return;
      const rect=anchor.getBoundingClientRect();
      const target=colRow?{kind:'collection',id:colRow.dataset.sceneCollectionId}:lightRow?{kind:'light',id:lightRow.dataset.sceneLightId}:bookmarkRow?{kind:'bookmarkCamera',id:bookmarkRow.dataset.sceneCameraBookmark}:id;
      contextMenu.open({preventDefault(){},stopPropagation(){},clientX:rect.x+30,clientY:rect.y+24},target,treeSelection??scene.selectedIds,activeId());
      const renameBtn=host.querySelector('.scene-context-menu:popover-open [aria-keyshortcuts="F2"]:enabled');
      if(renameBtn)renameBtn.click();else contextMenu.close();
      return;
    }
    if(!event.altKey&&(keyName==='Home'||event.shiftKey&&keyName.toLowerCase()==='a'||['NumpadAdd','NumpadSubtract'].includes(event.code))){
      stop();
      if(filtering())return;
      if(keyName==='Home')setFold(null,false,true);
      else if(event.code==='NumpadAdd'||event.code==='NumpadSubtract')foldLevel(event.code==='NumpadAdd');
      else setFold(null,!rootClosed&&!colClosed.size&&![...outlineBranches(items)].some(branch=>closed.has(branch)),true);
      return;
    }
    if(event.altKey&&event.code==='KeyA'||keyName.toLowerCase()==='a'){
      stop();
      if(event.altKey&&opts.syncSelection)project.selectSceneElement?.(null,'outline');
      const ids=event.altKey?[]:rowIds().filter(item=>outlineSelectable(item,scene.visibility,opts.syncSelection?scene.blockedIds:null));
      selectRows(ids,ids.includes(id)?id:ids[0]??null);
      return;
    }
    if(event.altKey)return;
    if(keyName==='.'||event.code==='NumpadDecimal'){stop();locateActive();return;}
    if(['ArrowUp','ArrowDown'].includes(keyName)){
      stop();
      const extra=row?null:event.target.closest('[data-outline-key]')||activeExtraRow();
      const current=extra?.dataset.outlineKey??id;
      // Cameras and lights are single-select. Keep Shift ranges within the mesh list.
      const extend=event.shiftKey&&!extra;
      const rows=rowIds();
      if(!extend)rows.push(...extraRows.keys());
      const next=outlineStep(rows,current,keyName==='ArrowDown',treeSelection||scene.selectedIds,extend);
      if(!next)return;
      if(extraRows.has(next.active))selectExtra(extraRows.get(next.active));
      else selectRows(next.selected,next.active);
      return;
    }
    if(!['ArrowLeft','ArrowRight'].includes(keyName))return;
    if(colRow||event.target===sceneRoot){
      stop();
      if(filtering())return;
      const collapse=keyName==='ArrowLeft';
      if(colRow)setCollectionFold(colRow.dataset.sceneCollectionId,collapse,event.shiftKey);
      else setFold(null,collapse,event.shiftKey);
      return;
    }
    const item=scene.sceneItems.find(item=>item.id===id);if(!item)return;stop();
    const children=scene.sceneItems.filter(entry=>entry.parentId===id),fold=rowFor(id)?.querySelector('.outline-disclosure'),opened=fold?.matches('[aria-expanded=true],[data-expanded]');
    if(keyName==='ArrowLeft'&&opened&&!filtering()){closed.add(id);changed();focusRow(id);}
    else if(keyName==='ArrowRight'&&children.length&&!opened){closed.delete(id);changed();focusRow(id);}
    else{const next=keyName==='ArrowLeft'?item.parentId:children.find(entry=>rowFor(entry.id))?.id;if(next!=null&&rowFor(next))selectRows([next],next);}
  });
  function changed(){sync();ctx.onChange();}
  function clearSearch(){
    search.value='';changed();search.focus({preventScroll:true});
  }
  function lightIconFor(light){
    const kind=resolvedLightKind(light);
    return {point:'lightPoint',sun:'lightSun',spot:'lightSpot',area:'lightArea'}[kind]||'lightArea';
  }
  let outlineDrag=null,outlineDropTarget=null,hoverTimer=null,outlineSummary='';
  function clearOutlineDrop(){
    clearTimeout(hoverTimer);
    outlineDropTarget?.removeAttribute('data-outline-drop');
    outlineDropTarget=null;
    status.textContent=outlineSummary;
  }
  function clearOutlineDrag(){
    const drag=outlineDrag;
    if(!drag)return;
    outlineDrag=null;
    drag.cleanup.abort();
    for(const node of drag.nodes)node.removeAttribute('data-outline-dragging');
    clearOutlineDrop();
    if(drag.opened.size&&!renderDisposed)sync();
  }
  function startOutlineDrag(drag){
    clearOutlineDrag();
    const cleanup=new AbortController(),{signal}=cleanup;
    outlineDrag={...drag,cleanup,opened:new Set(),origin:project.origin(),binding:project.scene?.binding,
      data:normalizeSceneCollections(project.document?.paint.sceneCollections)};
    for(const node of drag.nodes)node.setAttribute('data-outline-dragging','');
    for(const type of ['dragend','drop','blur'])window.addEventListener(type,clearOutlineDrag,{signal});
  }
  function dropDestination(id){
    const drag=outlineDrag,doc=project.document,scene=project.scene;
    if(!drag?.origin||!scene||scene.dragging||scene.binding!==drag.binding||
       doc?.id!==drag.origin.id||doc.revision!==drag.origin.revision)return null;
    return outlineDropDestination(drag.data,drag,id);
  }
  function showOutlineDrop(highlight,id,name){
    if(!highlight||highlight===outlineDropTarget)return;
    clearOutlineDrop();
    const drag=outlineDrag;
    outlineDropTarget=highlight;
    highlight.setAttribute('data-outline-drop','');
    status.textContent=(drag.kind==='collection'?'移动集合':'移动 '+drag.ids.length+' 个物体')+' → '+name;
    if(!id||!colClosed.has(id)||!highlight.querySelector('button.outline-disclosure[aria-expanded=false]'))return;
    hoverTimer=setTimeout(()=>{
      if(drag!==outlineDrag||highlight!==outlineDropTarget||!dropDestination(id))return;
      // Preview the branch without saving its open state. Escape restores it.
      drag.opened.add(id);
      sync();
      if(drag.kind==='collection'){
        const source=list.querySelector('[data-scene-collection-id="'+CSS.escape(drag.id)+'"]');
        if(source){drag.nodes.push(source);source.setAttribute('data-outline-dragging','');}
      }
      showOutlineDrop(list.querySelector('[data-scene-collection-id="'+CSS.escape(id)+'"]'),id,name);
    },550);
  }
  function commitOutlineDrop(targetCollectionId){
    if(!dropDestination(targetCollectionId))return;
    const drag=outlineDrag,{origin}=drag;
    for(const id of drag.opened)colClosed.delete(id);
    if(targetCollectionId)colClosed.delete(targetCollectionId);
    clearOutlineDrag();
    const op=drag.kind==='objects'
      ?{op:'sceneCollections',action:'assign',objects:drag.sourceLabels,collectionId:targetCollectionId}
      :{op:'sceneCollections',action:'move',id:drag.id,parentId:targetCollectionId};
    const scene=project.scene,selection=treeSelection;
    void project.commands([op],origin).then(doc=>{
      // Do not reselect on cancel, failure, a later pick or an Edit-mode
      // move. Dragging a selected member also keeps the original active row.
      if(!drag.pickOnDrop||renderDisposed||!doc||project.document?.id!==origin.id||
        project.document.revision!==doc.revision||selection!==treeSelection)return;
      const current=project.scene;
      if(!current||current.binding!==scene.binding||current.selectionKey!==scene.selectionKey||
        current.mode!==scene.mode||opts.syncSelection&&current.mode!=='object')return;
      selectRows(drag.ids,drag.ids[0]);
    }).catch(ctx.error);
  }
  function bindOutlineDrop(node,targetCollectionId,highlightTarget=()=>node){
    node.ondragenter=node.ondragover=event=>{
      const name=dropDestination(targetCollectionId);
      if(!name){if(outlineDrag)clearOutlineDrop();return;}
      event.preventDefault();event.stopPropagation();
      event.dataTransfer.dropEffect='move';
      showOutlineDrop(highlightTarget(),targetCollectionId,name);
    };
    node.ondragleave=event=>{
      if(outlineDropTarget===highlightTarget()&&!node.contains(event.relatedTarget))clearOutlineDrop();
    };
    node.ondrop=event=>{
      if(!dropDestination(targetCollectionId))return;
      event.preventDefault();event.stopPropagation();
      commitOutlineDrop(targetCollectionId);
    };
  }
  list.ondragover=event=>{
    if(event.target!==list)return;
    const name=dropDestination(null);
    if(!name){if(outlineDrag)clearOutlineDrop();return;}
    event.preventDefault();event.dataTransfer.dropEffect='move';
    showOutlineDrop(sceneRoot,null,name);
  };
  list.ondragleave=event=>{
    if(outlineDrag&&!list.contains(event.relatedTarget))clearOutlineDrop();
  };
  list.ondrop=event=>{
    if(event.target!==list||!dropDestination(null))return;
    event.preventDefault();commitOutlineDrop(null);
  };
  function makeGuideIndent(guides,hasNext){
    const indent=el('span','outline-indent');indent.setAttribute('aria-hidden','true');
    const clipped=guides.slice(-19);
    indent.style.setProperty('--outline-depth',String(clipped.length+1));
    for(const continues of clipped)indent.append(el('span',continues?'outline-guide continues':'outline-guide'));
    indent.append(el('span',hasNext?'outline-guide branch continues':'outline-guide branch'));
    return indent;
  }
  function toggleObjectRestriction(item,flag,nextValue){
    const origin=project.origin(),scene=project.scene;
    if(!origin||scene?.dragging)return;
    const selected=treeSelection||scene?.selectedIds||[];
    const ids=selected.includes(item.id)?selected:[item.id];
    const objects=ids.map(id=>items.find(x=>x.id===id)?.sourceLabel).filter(Boolean);
    if(!objects.length)return;
    void project.commands([{op:'sceneCollections',action:'setObjectFlag',objects,flag,value:nextValue}],origin,{rebase:true}).catch(ctx.error);
  }
  function makeObjectRow({item,hasChildren,expanded:open},filtered,objFlags,ownerCol){
    const row=el('div','editor-layer-row'),name=button('',event=>{
      const scene=project.scene;if(!scene||scene.dragging)return;
      const extend=event?.shiftKey||event?.metaKey||event?.ctrlKey;
      if(opts.syncSelection&&objFlags.selectable&&!objFlags.excluded&&scene.visibility.get(item.id)==='visible'&&(!extend||treeSelection===null)){treeSelection=null;scene.select(item.id,extend);}
      else{const next=objectClickSelection(treeSelection||scene.selectedIds,treeSelection?treeActive:scene.activeId,item.id,extend);selectTreeRows(next.selected,next.active);}
      rowFor(item.id)?.querySelector('.editor-layer-name')?.focus({preventScroll:true});
    }),selectableBtn=button('',()=>toggleObjectRestriction(item,'selectable',!objFlags.selectable)),
    eye=button('',()=>project.scene?.toggle(item.id)),render=button('',()=>{
      const scene=project.scene,value=renderState(item.sourceLabel),selected=treeSelection||scene?.selectedIds||[];
      if(scene&&value!==null)void changeRendered(selected.includes(item.id)?selected:[item.id],!value).catch(ctx.error);
    }),holdoutBtn=button('',()=>toggleObjectRestriction(item,'holdout',!objFlags.holdout));
    row.toggleAttribute('data-collection-excluded',objFlags.excluded);
    row.toggleAttribute('data-object-unselectable',!objFlags.selectable);
    row.toggleAttribute('data-object-holdout',objFlags.holdout);
    row.dataset.sceneObjectId=String(item.id);
    if(hasChildren&&!filtered){const fold=button('',event=>setFold(item.id,open,event.shiftKey));fold.className='outline-disclosure';fold.innerHTML=arrow;fold.setAttribute('aria-expanded',String(open));fold.setAttribute('aria-label',(open?'折叠 ':'展开 ')+item.label);fold.title='Shift + 单击递归展开或折叠';row.append(fold);}
    else{const slot=el('span','outline-disclosure-space');if(hasChildren){slot.classList.add('outline-disclosure');slot.dataset.expanded='';slot.innerHTML=arrow;}row.append(slot);}
    name.classList.add('editor-layer-name');name.setAttribute('aria-label',item.label);const icon=el('span','editor-object-icon');icon.innerHTML=workspaceIcons.meshObject;name.append(icon,el('span','editor-object-label',item.label));name.ondblclick=()=>project.scene?.frame(item.id);
    selectableBtn.classList.add('editor-visibility','editor-selectable');
    selectableBtn.innerHTML=workspaceIcons[objFlags.selectable?'selectable':'selectableOff'];
    selectableBtn.disabled=objFlags.inheritedUnselectable||!!project.scene?.dragging;
    selectableBtn.setAttribute('aria-pressed',String(objFlags.selectable));
    selectableBtn.title=objFlags.inheritedUnselectable?'由所属集合锁定不可选':(objFlags.selectable?'锁定防误选 ':'允许选中 ')+item.label;
    selectableBtn.setAttribute('aria-label',selectableBtn.title);
    eye.classList.add('editor-visibility','editor-eye-visibility');
    render.classList.add('editor-visibility','editor-render-visibility');
    holdoutBtn.classList.add('editor-visibility','editor-holdout-visibility');
    holdoutBtn.innerHTML=workspaceIcons[objFlags.holdout?'holdout':'holdoutOff'];
    holdoutBtn.disabled=objFlags.inheritedHoldout||!!project.scene?.dragging;
    holdoutBtn.setAttribute('aria-pressed',String(objFlags.holdout));
    holdoutBtn.title=objFlags.inheritedHoldout?'由所属集合启用阻隔':(objFlags.holdout?'关闭阻隔 ':'启用阻隔（路径追踪抠透明洞） ')+item.label;
    holdoutBtn.setAttribute('aria-label',holdoutBtn.title);
    row.append(name,selectableBtn,eye,render,holdoutBtn);
    row.draggable=true;
    row.ondragstart=event=>{
      const scene=project.scene;
      if(!scene||scene.dragging||event.target.closest('.editor-visibility,.outline-disclosure,input')){event.preventDefault();return;}
      const currentSel=treeSelection||scene.selectedIds||[];
      const pickOnDrop=!currentSel.includes(item.id);
      const ids=pickOnDrop?[item.id]:currentSel;
      const sourceLabels=ids.map(id=>items.find(x=>x.id===id)?.sourceLabel).filter(Boolean);
      if(!sourceLabels.length){event.preventDefault();return;}
      const nodes=ids.map(id=>rowFor(id)).filter(Boolean);
      startOutlineDrag({kind:'objects',ids,sourceLabels,nodes,pickOnDrop});
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('application/x-arachne-scene-objects',JSON.stringify(sourceLabels));
    };
    row.ondragend=clearOutlineDrag;
    // Collection headers may change while the object row stays mounted.
    bindOutlineDrop(row,ownerCol,()=>ownerCol?(list.querySelector(`[data-scene-collection-id="${CSS.escape(ownerCol)}"]`)||row):(sceneRoot||row));
    return {row,name,eye,render,item,label:item.label,sourceLabel:item.sourceLabel,visibility:null,rendered:undefined,signature:''};
  }
  // A rebuild replaces collection and restriction buttons. Match the
  // original control exactly so Space cannot toggle a different column.
  function focusedOutlineControl(){
    const focus=document.activeElement;
    if(!list.contains(focus)||focus===list)return null;
    if(focus===sceneRoot)return 'button.editor-outline-root';
    const row=focus.closest('.editor-layer-row');
    if(!row||row.parentElement!==list)return null;
    const attribute=['data-scene-object-id','data-scene-collection-id','data-outline-key'].find(attr=>row.hasAttribute(attr));
    const control=['button.outline-disclosure','.outline-col-exclude','.editor-layer-name','.editor-selectable',
      '.editor-eye-visibility','.editor-render-visibility','.editor-holdout-visibility','.editor-camera-view-toggle'].find(selector=>focus.matches(selector));
    return attribute&&control?'['+attribute+'="'+CSS.escape(row.getAttribute(attribute))+'"] > '+control:null;
  }
  function rebuildRows(query,filterIds){
    const focusSelector=focusedOutlineControl();
    const scroll=restoredScroll?list.scrollTop:state.scroll||0;restoredScroll||=items.length>0;
    const previous=new Map(rowViews),nextRows=[];
    rowViews.clear();extraRows.clear();sceneRoot=null;
    collectionViews.length=0;
    const customSearch=!!query&&(opts.exactMatch||opts.caseSensitive);
    const filtered=filtering(),rows=outlineRows(items,{query:customSearch?'':query,collapsed:[...closed],filterIds}),expanded=!rootClosed||filtered;
    const index=sceneRestrictionIndex(project.document?.paint.sceneCollections);
    const colData=index.data;
    function appendObjectRow(entry){
      const {item,hasChildren,expanded,matched,depth,ancestorGuides,hasNext}=entry;
      const flags=index.objectFlags(item.sourceLabel),owner=colData.members[item.sourceLabel]??null;
      const key=JSON.stringify([owner,flags,!!project.scene?.dragging,hasChildren,hasChildren&&filtered,hasChildren&&expanded]);
      let view=previous.get(item.id);
      if(view?.item!==item||view.key!==key){
        view=makeObjectRow(entry,filtered,flags,owner);
        view.key=key;
      }
      const guide=JSON.stringify([depth,ancestorGuides,hasNext]);
      if(view.guide!==guide){
        const indent=makeGuideIndent(ancestorGuides,hasNext);
        if(view.guide)view.row.firstElementChild.replaceWith(indent);
        else view.row.prepend(indent);
        view.guide=guide;view.row.dataset.outlineDepth=String(depth);
      }
      view.row.toggleAttribute('data-ancestor-match',!matched);
      rowViews.set(item.id,view);nextRows.push(view.row);
    }
    const paint=project.document?.paint,activeEl=selectedExtra();
    const bookmarks=paint?.renderBookmarks||[],lights=paint?.renderLighting?.preset==='custom'?paint.renderLighting.lights:[];
    const activeBookmark=activeRenderBookmark(paint);
    const standaloneCamera=!!paint?.renderCamera&&!activeBookmark;
    const cameraSelected=id=>activeEl?.kind==='camera'&&(activeEl.id===id||(id===activeBookmark?.id&&activeEl.id==='main'));
    const lightSelected=id=>activeEl?.kind==='light'&&activeEl.id===id;
    const showCamera=opts.showObjects&&opts.showCameras;
    const cameraQuery=matchesCameraType(query);
    const hasCamera=standaloneCamera&&showCamera&&passesExtraFilter(cameraSelected('main'))&&cameraQuery;
    const bookmarkCameras=showCamera?bookmarks.filter(entry=>passesExtraFilter(cameraSelected(entry.id))&&(cameraQuery||textMatches(entry.name,query))):[];
    const lightQuery=matchesLightType(query);
    const customLights=opts.showObjects&&opts.showLights?lights.filter(light=>passesExtraFilter(lightSelected(light.id),light)&&(lightQuery||textMatches(light.name,query))):[];
    // Row callbacks can outlive an undo or a rig edit. Never retain the
    // previous skeleton's skin weights through the outliner.
    const rigs=skeletons(),bones=rigs.length?(paint?.animation?.bones||[]).map(({id,name,parent,armature})=>({id,name,parent,armature})):[];
    const selectedRig=bones.find(b=>b.id===animation.joint)?.armature;
    const shownRigs=opts.showObjects?rigs.filter(r=>passesExtraFilter(selectedRig===r.id)&&
      (!query||textMatches(r.name,query)||textMatches('骨架',query)||textMatches('armature',query)||
        bones.some(b=>b.armature===r.id&&textMatches(b.name,query)))):[];
    totalObjects=rigs.length+items.length+Number(standaloneCamera)+bookmarks.length+lights.length;
    const selectedLight=lights.find(light=>lightSelected(light.id));
    const selectedCamera=standaloneCamera&&cameraSelected('main')?{name:'摄像机'}:bookmarks.find(entry=>cameraSelected(entry.id));
    activeExtra=selectedLight?{name:selectedLight.name,light:selectedLight}:selectedCamera;
    matches=filtered?rows.filter(row=>row.matched).length+Number(hasCamera)+bookmarkCameras.length+customLights.length+shownRigs.length:totalObjects;
    const sortByName=(a,b)=>String(a).localeCompare(String(b),'zh-CN',{numeric:true});
    const sortedCols=cols=>opts.sortAlpha?[...cols].sort((a,b)=>sortByName(a.name,b.name)):cols;
    const sortedRows=entries=>opts.sortAlpha?[...entries].sort((a,b)=>sortByName(a.item.label,b.item.label)):entries;
    const shownCols=opts.showCollections?colData.collections:[];
    const namedCols=query?shownCols.filter(col=>textMatches(col.name,query)):[];
    collectionMatches=namedCols.length;
    if(totalObjects||shownCols.length){
      const root=sceneRoot=filtered?el('div'):button('',event=>setFold(null,expanded,event.shiftKey));root.className='editor-outline-root';root.toggleAttribute('data-expanded',expanded);
      if(!filtered){root.setAttribute('aria-expanded',String(expanded));root.setAttribute('aria-label',expanded?'折叠场景':'展开场景');root.title='Shift + 单击递归展开或折叠 · 右键新建集合';}
      const disclosure=el('span','outline-disclosure');disclosure.innerHTML=arrow;
      const icon=el('span','editor-object-icon');icon.innerHTML=areaIcons.collection;
      const count=el('span','outline-fold-count',totalObjects+' 个物体');
      root.append(disclosure,icon,el('span','','场景集合'),count);nextRows.push(root);
      bindOutlineDrop(root,null);
    }
    if(expanded){
      const scene=project.scene;
      const byCol=new Map();
      const rootObjects=[];
      for(const r of rows){
        const assigned=opts.showCollections?(colData.members[r.item.sourceLabel]??null):null;
        if(assigned&&shownCols.some(c=>c.id===assigned)){
          if(!byCol.has(assigned))byCol.set(assigned,[]);
          byCol.get(assigned).push(r);
        }else rootObjects.push(r);
      }
      const includedColIds=new Set([...byCol.keys(),...namedCols.map(col=>col.id)]);
      const visibleCols=filtered&&shownCols.length
        ?outlineRows(shownCols,{filterIds:includedColIds}).map(row=>row.item):shownCols;
      const itemsById=new Map(items.map(item=>[item.id,item]));
      const childColsOf=parentId=>sortedCols(visibleCols.filter(c=>(c.parentId??null)===parentId));
      const topCols=childColsOf(null);
      const sortedRootObjects=sortedRows(rootObjects);
      const sortedBookmarks=opts.sortAlpha?[...bookmarkCameras].sort((a,b)=>sortByName(a.name,b.name)):bookmarkCameras;
      const sortedLights=opts.sortAlpha?[...customLights].sort((a,b)=>sortByName(a.name,b.name)):customLights;
      const extraSceneRows=(hasCamera?1:0)+sortedBookmarks.length+sortedLights.length+shownRigs.length;

      function renderCollection(col,guides,hasNextSibling){
        const childCols=childColsOf(col.id);
        const colRows=sortedRows(byCol.get(col.id)||[]);
        const memberIds=collectionObjectIds(colData,col.id,items);
        const colFlags=index.collectionFlags(col.id);
        const isOpen=filtered||!colClosed.has(col.id)||!!outlineDrag?.opened.has(col.id);
        const hasKids=childCols.length>0||colRows.length>0;
        const row=el('div','editor-layer-row editor-collection-row');
        row.dataset.sceneCollectionId=col.id;
        row.toggleAttribute('data-collection-excluded',colFlags.excluded);
        row.toggleAttribute('data-object-unselectable',!colFlags.selectable);
        row.toggleAttribute('data-object-holdout',colFlags.holdout);
        row.append(makeGuideIndent(guides,hasNextSibling));
        if(hasKids&&!filtered){
          const fold=button('',event=>setCollectionFold(col.id,isOpen,event.shiftKey),'Shift + 单击递归展开或折叠');
          fold.className='outline-disclosure';fold.innerHTML=arrow;
          fold.setAttribute('aria-expanded',String(isOpen));fold.setAttribute('aria-label',(isOpen?'折叠 ':'展开 ')+col.name);
          row.append(fold);
        }else{
          const slot=el('span','outline-disclosure-space');
          if(hasKids){slot.classList.add('outline-disclosure');slot.dataset.expanded='';slot.innerHTML=arrow;}
          row.append(slot);
        }
        const excludeInput=document.createElement('input');
        excludeInput.type='checkbox';excludeInput.className='outline-col-exclude';
        excludeInput.checked=!colFlags.excluded;
        excludeInput.disabled=colFlags.inheritedExcluded||!!scene?.dragging;
        excludeInput.title=colFlags.inheritedExcluded?'由父级集合排除':(colFlags.excluded?'启用集合 ':'从视图与渲染排除集合 ')+col.name;
        excludeInput.setAttribute('aria-label',excludeInput.title);
        excludeInput.onclick=event=>event.stopPropagation();
        excludeInput.onchange=()=>{
          const origin=project.origin();if(!origin)return;
          void project.commands([{op:'sceneCollections',action:'setFlag',id:col.id,flag:'excluded',value:!excludeInput.checked}],origin,{rebase:true}).catch(ctx.error);
        };
        row.append(excludeInput);
        const nameBtn=button('',()=>{
          const current=project.scene;
          if(!current||current.dragging)return;
          const sel=outlineCollectionSelection(memberIds,current.visibility,colFlags.excluded);
          if(sel.length)selectRows(sel,sel[0]);
        },col.name+' · 点击选中集合内物体，右键管理集合');
        nameBtn.classList.add('editor-layer-name');nameBtn.setAttribute('aria-label',col.name);
        const icon=el('span','editor-object-icon');icon.innerHTML=areaIcons.collection;
        nameBtn.append(icon,el('span','editor-object-label',col.name));
        if(!isOpen&&memberIds.length)nameBtn.append(el('span','outline-fold-count',String(memberIds.length)));
        const selBtn=button('',()=>{
          const origin=project.origin();if(!origin||scene?.dragging)return;
          void project.commands([{op:'sceneCollections',action:'setFlag',id:col.id,flag:'selectable',value:!colFlags.selectable}],origin,{rebase:true}).catch(ctx.error);
        },colFlags.inheritedUnselectable?'由父级集合锁定不可选':(colFlags.selectable?'锁定集合内物体防误选 ':'允许选中集合内物体 ')+col.name);
        selBtn.className='editor-visibility editor-selectable';
        selBtn.innerHTML=workspaceIcons[colFlags.selectable?'selectable':'selectableOff'];
        selBtn.setAttribute('aria-pressed',String(colFlags.selectable));
        selBtn.disabled=colFlags.inheritedUnselectable||!!scene?.dragging;
        const members=memberIds.map(id=>itemsById.get(id));
        const eye=button('',()=>project.scene?.setVisibility(memberIds,!switches.visible));
        eye.className='editor-visibility editor-eye-visibility';
        const renderBtn=button('',()=>void changeRendered(memberIds,!switches.rendered).catch(ctx.error));
        renderBtn.className='editor-visibility editor-render-visibility';
        const switches={members,name:col.name,eye,renderBtn};
        collectionViews.push(switches);
        const holdBtn=button('',()=>{
          const origin=project.origin();if(!origin||scene?.dragging)return;
          void project.commands([{op:'sceneCollections',action:'setFlag',id:col.id,flag:'holdout',value:!colFlags.holdout}],origin,{rebase:true}).catch(ctx.error);
        },colFlags.inheritedHoldout?'由父级集合启用阻隔':(colFlags.holdout?'关闭集合阻隔 ':'启用集合阻隔（Holdout 抠洞） ')+col.name);
        holdBtn.className='editor-visibility editor-holdout-visibility';
        holdBtn.innerHTML=workspaceIcons[colFlags.holdout?'holdout':'holdoutOff'];
        holdBtn.setAttribute('aria-pressed',String(colFlags.holdout));
        holdBtn.disabled=colFlags.inheritedHoldout||!!scene?.dragging;
        row.append(nameBtn,selBtn,eye,renderBtn,holdBtn);
        nextRows.push(row);
        row.draggable=true;
        row.ondragstart=event=>{
          if(project.scene?.dragging||event.target.closest('.editor-visibility,.outline-disclosure,input')){event.preventDefault();return;}
          startOutlineDrag({kind:'collection',id:col.id,nodes:[row]});
          event.dataTransfer.effectAllowed='move';
          event.dataTransfer.setData('application/x-arachne-scene-collection',col.id);
        };
        row.ondragend=clearOutlineDrag;
        bindOutlineDrop(row,col.id);
        if(isOpen){
          const nextGuides=[...guides,hasNextSibling];
          const totalKids=childCols.length+colRows.length;
          let idx=0;
          for(const child of childCols){renderCollection(child,nextGuides,++idx<totalKids);}
          for(const entry of colRows){
            appendObjectRow({...entry,ancestorGuides:[...nextGuides,...entry.ancestorGuides],hasNext:++idx<totalKids});
          }
        }
      }

      const topTotal=topCols.length+sortedRootObjects.length+extraSceneRows;
      let topIndex=0;
      for(const col of topCols){renderCollection(col,[],++topIndex<topTotal);}
      for(const entry of sortedRootObjects){
        appendObjectRow({...entry,hasNext:++topIndex<topTotal});
      }
      if(hasCamera){
        const inCam=!!scene?.inCameraView?.();
        const isSelected=cameraSelected('main');
        const row=el('div','editor-layer-row editor-scene-extra-row editor-scene-camera-row');
        row.dataset.sceneCamera='main';
        row.setAttribute('data-active-camera','');
        row.toggleAttribute('data-active-object',isSelected);
        row.toggleAttribute('data-camera-viewing',inCam);
        row.append(makeGuideIndent([],++topIndex<topTotal),el('span','outline-disclosure-space'));
        const nameBtn=extraNameButton(row,{kind:'camera',id:'main'},'活动摄像机 · 单击选中调整属性，双击进入相机视图');
        nameBtn.classList.add('editor-layer-name');nameBtn.setAttribute('aria-label','摄像机');
        nameBtn.ondblclick=()=>void project.scene?.activateCamera?.('main',{enterView:true,toggleIfActive:false});
        const icon=el('span','editor-object-icon');icon.innerHTML=workspaceIcons.renderCamera;
        nameBtn.append(icon,el('span','editor-object-label','摄像机'));
        const camBtn=button('',()=>void project.scene?.activateCamera?.('main',{enterView:true,toggleIfActive:true}),inCam?'退出相机视图（小键盘 0）':'活动摄像机 · 单击进入相机视图');
        camBtn.className='editor-visibility editor-camera-view-toggle';camBtn.setAttribute('aria-pressed',String(inCam));camBtn.innerHTML=workspaceIcons.renderCamera;
        const holdoutSpacer=el('span','editor-visibility editor-holdout-visibility');holdoutSpacer.setAttribute('aria-hidden','true');
        row.append(nameBtn,camBtn,holdoutSpacer);nextRows.push(row);
      }
      for(const entry of sortedBookmarks){
        const isActiveCam=activeBookmark?.id===entry.id;
        const inCam=isActiveCam&&!!scene?.inCameraView?.();
        const isSelected=cameraSelected(entry.id);
        const row=el('div','editor-layer-row editor-scene-extra-row editor-scene-camera-row');
        row.dataset.sceneCameraBookmark=entry.id;
        row.toggleAttribute('data-active-camera',isActiveCam);
        row.toggleAttribute('data-active-object',isSelected);
        row.toggleAttribute('data-camera-viewing',inCam);
        row.append(makeGuideIndent([],++topIndex<topTotal),el('span','outline-disclosure-space'));
        const nameBtn=extraNameButton(row,{kind:'camera',id:entry.id},entry.name+(isActiveCam?' · 当前活动摄像机':'')+' · 单击选中，双击切换进入视角');
        nameBtn.classList.add('editor-layer-name');nameBtn.setAttribute('aria-label',entry.name);
        nameBtn.ondblclick=()=>void project.scene?.activateCamera?.(entry.id,{enterView:true,toggleIfActive:false});
        const icon=el('span','editor-object-icon');icon.innerHTML=workspaceIcons.renderCamera;
        nameBtn.append(icon,el('span','editor-object-label',entry.name));
        const camBtn=button('',()=>void project.scene?.activateCamera?.(entry.id,{enterView:true,toggleIfActive:true}),isActiveCam?(inCam?'退出相机视图（小键盘 0）':'当前活动摄像机 · 单击进入视图'):'设为活动摄像机并进入视图 · '+entry.name);
        camBtn.className='editor-visibility editor-camera-view-toggle';camBtn.setAttribute('aria-pressed',String(inCam));camBtn.innerHTML=workspaceIcons.renderCamera;
        const holdoutSpacer=el('span','editor-visibility editor-holdout-visibility');holdoutSpacer.setAttribute('aria-hidden','true');
        row.append(nameBtn,camBtn,holdoutSpacer);nextRows.push(row);
      }
      for(const light of sortedLights){
        const isSelected=lightSelected(light.id);
        const row=el('div','editor-layer-row editor-scene-extra-row editor-scene-light-row');
        row.dataset.sceneLightId=light.id;
        row.toggleAttribute('data-active-object',isSelected);
        row.toggleAttribute('data-light-disabled',!light.enabled);
        row.append(makeGuideIndent([],++topIndex<topTotal),el('span','outline-disclosure-space'));
        const toggleLight=()=>{
          const origin=project.origin(),lighting=project.document?.paint.renderLighting;
          if(!origin||lighting?.preset!=='custom')return;
          const nextLights=lighting.lights.map(l=>l.id===light.id?{...l,enabled:!l.enabled}:l);
          void project.commands([{op:'renderLighting',lighting:{...lighting,lights:nextLights}}],origin).catch(ctx.error);
        };
        const nameBtn=extraNameButton(row,{kind:'light',id:light.id},light.name+' · 单击选中调整灯光属性，右键重命名或删除');
        nameBtn.classList.add('editor-layer-name');nameBtn.setAttribute('aria-label',light.name);
        const icon=el('span','editor-object-icon');icon.innerHTML=workspaceIcons[lightIconFor(light)];
        nameBtn.append(icon,el('span','editor-object-label',light.name));
        const eye=button('',toggleLight,light.enabled?'停用灯光':'启用灯光');
        eye.className='editor-visibility editor-eye-visibility';eye.innerHTML=workspaceIcons[light.enabled?'eye':'hidden'];
        const renderSpacer=el('span','editor-visibility editor-render-visibility');renderSpacer.setAttribute('aria-hidden','true');
        const holdoutSpacer=el('span','editor-visibility editor-holdout-visibility');holdoutSpacer.setAttribute('aria-hidden','true');
        row.append(nameBtn,eye,renderSpacer,holdoutSpacer);nextRows.push(row);
      }
      for(const rig of shownRigs){
        const members=bones.filter(b=>b.armature===rig.id),open=filtered||!foldedRigs.has(rig.id);
        const more=++topIndex<topTotal;
        const toggle=()=>{
          if(open)foldedRigs.add(rig.id);else foldedRigs.delete(rig.id);
          structureKey='';sync();
        };
        const row=el('div','editor-layer-row editor-scene-extra-row');
        const fold=button('',toggle,(open?'折叠 ':'展开 ')+rig.name);
        fold.className='outline-disclosure';fold.innerHTML=arrow;fold.disabled=filtered;
        fold.setAttribute('aria-expanded',String(open));
        const label=button('',()=>members.length?animation.selectJoint(members[0].id,false):toggle(),'骨架 '+rig.name);
        label.className='editor-layer-name';
        const icon=el('span','editor-object-icon');icon.innerHTML=areaIcons.collection;
        label.append(icon,el('span','editor-object-label',rig.name),el('span','outline-fold-count',members.length+' 根骨骼'));
        row.append(makeGuideIndent([],more),fold,label);nextRows.push(row);
        if(!open)continue;
        const visit=(parent,guides)=>{
          const children=members.filter(b=>(b.parent||'')===parent);
          children.forEach((b,i)=>{
            const next=i+1<children.length;
            const item=el('div','editor-layer-row editor-scene-extra-row');
            const pick=button('',e=>animation.selectJoint(b.id,e.shiftKey),'选择骨骼 '+b.name);
            pick.className='editor-layer-name';pick.setAttribute('aria-label','选择骨骼 '+b.name);
            const icon=el('span','editor-object-icon');
            icon.innerHTML='<svg viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.6"><path d="m4 16 3-8 9-4-4 9zM4 16l12-12"/></svg>';
            pick.append(icon,el('span','editor-object-label',b.name));
            item.toggleAttribute('data-active-object',b.id===animation.joint);
            item.append(makeGuideIndent(guides,next),el('span','outline-disclosure-space'),pick);nextRows.push(item);
            visit(b.id,[...guides,next]);
          });
        };
        visit('',[more]);
      }
    }
    if(!matches&&!(filtered?collectionMatches:shownCols.length))nextRows.push(el('p','editor-message',project.scene?'没有匹配的物体':'三维视口载入后显示场景物体'));
    previous.clear();
    const keep=new Set(nextRows);
    for(const child of [...list.children])if(!keep.has(child))child.remove();
    let cursor=list.firstChild;
    for(const row of nextRows){
      if(row===cursor)cursor=cursor.nextSibling;
      else list.insertBefore(row,cursor);
    }
    if(scroll)list.scrollTop=scroll;
    ctx.title.textContent=totalObjects+' 个物体';
    if(focusSelector){
      const nextFocus=lastScene?.binding===project.scene?.binding&&list.querySelector(focusSelector);
      // Replacing a button does not mean the pointer returned to this editor.
      restoringOutlineFocus=true;
      try{(nextFocus&&!nextFocus.disabled?nextFocus:list).focus({preventScroll:true});}
      finally{restoringOutlineFocus=false;}
    }
  }
  function sync(){
    const scene=project.scene,source=scene?.sceneItems||empty,aliases=project.document?.paint.objectNames,query=search.value.trim();
    loadRenderFlags();
    clear.hidden=!search.value;
    if(sourceItems!==source||names!==aliases){
      sourceItems=source;names=aliases;const next=source.map(item=>({...item,sourceLabel:item.label,label:aliases?.[item.label]||item.label})),serialized=JSON.stringify(next);
      if(serialized!==itemKey){items=next;itemKey=serialized;itemVersion++;}
    }
    // Freeze both the object selection and any camera or light when the
    // outliner is independent. Never reuse object IDs after a model change.
    if(!opts.syncSelection&&treeSelection===null&&scene){
      treeSelection=[...scene.selectedIds];treeActive=scene.activeId;treeExtra=project.sceneElement;
    }
    // Selection and visibility updates should keep row identity, scroll and keyboard focus.
    const selection=new Set(treeSelection||scene?.selectedIds||empty),active=activeId();
    const customSearch=!!query&&(opts.exactMatch||opts.caseSensitive);
    const needIds=hasTypeOrStateFilter()||customSearch;
    const filterIds=!needIds?null:items.filter(item=>passesFilter(item.id,scene,selection)&&(!customSearch||matchesObjectName(item,query))).map(item=>item.id);
    const colKey=JSON.stringify(project.document?.paint.sceneCollections||null);
    const rigs=skeletons();
    const rigKey=rigs.length?[rigs.map(a=>[a.id,a.name]),animation.joint,project.document.paint.animation.bones?.map(b=>[b.id,b.armature,b.parent,b.name])]:null;
    const extraKey=JSON.stringify([rigKey,activeRenderBookmark(project.document?.paint)?.id,project.document?.paint.renderCamera||null,!!scene?.inCameraView?.(),selectedExtra()||null,project.document?.paint.renderBookmarks||[],project.document?.paint.renderLighting?.preset==='custom'?project.document.paint.renderLighting.lights:null]);
    const optsKey=JSON.stringify(opts);
    const structure=JSON.stringify([scene?.projectId,scene?.binding,!!scene,itemVersion,query,rootClosed,[...closed],[...colClosed],[...(outlineDrag?.opened||empty)],filterIds,colKey,extraKey,optsKey]),rebuilt=structure!==structureKey;
    addCollectionBtn.disabled=!project.document||!!scene?.dragging;
    syncFilterControls();
    if(rebuilt){structureKey=structure;rebuildRows(query,filterIds===null?null:new Set(filterIds));}
    const renderKey=JSON.stringify([renderSource,!!renderFlags,renderPending,project.document?.paint.renderVisibility]);
    if(!rebuilt&&lastScene===scene&&lastTree===treeSelection&&lastActive===treeActive&&lastRenderKey===renderKey)return;
    lastRenderKey=renderKey;
    lastScene=scene;lastTree=treeSelection;lastActive=treeActive;
    show.disabled=!scene||scene.dragging||!scene.hasHidden;locate.disabled=!scene||scene.dragging||(active==null&&!activeExtra);
    for(const view of collectionViews){
      const {members,name,eye,renderBtn}=view;
      const {visible,rendered}=collectionSwitches(members,scene?.visibility,renderState);
      if(view.visible!==visible){
        view.visible=visible;
        eye.innerHTML=workspaceIcons[visible||!members.length?'eye':'hidden'];
        eye.title=(visible?'隐藏集合 ':'显示集合 ')+name;
        eye.setAttribute('aria-label',eye.title);
      }
      if(view.rendered!==rendered){
        view.rendered=rendered;
        renderBtn.innerHTML=workspaceIcons[rendered===false?'renderCameraOff':'renderCamera'];
        renderBtn.title=(rendered===null?'渲染显隐集合 ':rendered?'从渲染排除集合 ':'加入渲染集合 ')+name;
        renderBtn.setAttribute('aria-label',renderBtn.title);
      }
      eye.disabled=!members.length||!scene||scene.dragging;
      renderBtn.disabled=eye.disabled||renderPending||rendered===null;
    }
    for(const [id,view] of rowViews){
      const selected=selection.has(id),current=selected&&id===active,visibility=scene.visibility.get(id),visible=visibility==='visible',dragging=!!scene.dragging;
      const rendered=renderState(view.sourceLabel),signature=String(selected)+current+visibility+dragging+rendered+renderPending;
      if(signature===view.signature)continue;view.signature=signature;
      const {row,name,eye,render,label}=view;row.toggleAttribute('data-active-object',current);row.toggleAttribute('data-selected-object',selected);row.toggleAttribute('data-object-hidden',!visible);
      if(current)name.setAttribute('aria-current','true');else name.removeAttribute('aria-current');name.setAttribute('aria-pressed',String(selected));name.disabled=dragging;name.title=label;
      if(view.visibility!==visibility){view.visibility=visibility;eye.innerHTML=workspaceIcons[visible?'eye':'hidden'];eye.setAttribute('aria-label',(visible?'隐藏 ':'显示 ')+label);eye.title=(visibility==='inherited'?'父级已隐藏 · ':visibility==='outside'?'局部视图外 · ':visible?'隐藏 ':'显示 ')+label;}
      eye.disabled=dragging||visibility==='inherited'||visibility==='outside';
      if(view.rendered!==rendered){
        view.rendered=rendered;row.toggleAttribute('data-render-excluded',rendered===false);
        render.innerHTML=workspaceIcons[rendered===false?'renderCameraOff':'renderCamera'];
        render.setAttribute('aria-label',(rendered===true?'从渲染排除 ':rendered===false?'加入渲染 ':'渲染显隐 ')+label);
        render.setAttribute('aria-pressed',String(rendered===true));
        render.title=render.getAttribute('aria-label');
      }
      render.disabled=dragging||renderPending||rendered===null;
    }
    outlineSummary=scene?(treeSelection===null?'':'仅大纲　')+(filtering()?matches+' / '+totalObjects:totalObjects)+' 个物体'+(collectionMatches?'　'+collectionMatches+' 个集合':'')+'　'+(selection.size+Number(!!activeExtra)+Number(!!rigs.length&&!!animation.joint&&project.document.paint.animation.bones?.some(b=>b.armature&&b.id===animation.joint)))+' 已选':'等待三维视口';
    if(!outlineDropTarget)status.textContent=outlineSummary;
  }
  search.oninput=changed;
  search.onkeydown=event=>{if(event.key==='Escape'&&search.value){event.preventDefault();event.stopPropagation();clearSearch();}};
  const unsub=project.subscribe(event=>{
    const scene=project.scene;
    const sceneChanged=event.kind==='scene'&&(scene?.owner!==lastScene?.owner||scene?.binding!==lastScene?.binding||
      opts.syncSelection&&scene?.selectionKey!==lastScene?.selectionKey);
    if(sceneChanged||(event.kind==='sceneElement'&&project.sceneElement&&opts.syncSelection)){
      treeSelection=treeActive=treeExtra=null;
    }else if(event.kind==='scene'&&scene&&!scene.dragging&&opts.syncSelection&&outlineSelectionReady(treeSelection,lastScene?.visibility,scene.visibility,lastScene?.blockedIds,scene.blockedIds)){
      const ids=treeSelection,id=treeActive;
      treeSelection=null;treeActive=null;
      scene.selectMany(ids,id);
      return;
    }
    sync();
  });
  const detachJoint=animation.observeJoint(sync);
  sync();headerControls(ctx,toolbar);
  return {sync,getState:()=>({query:search.value,objectFilter:opts.objectFilter,outlineOptions:{...opts},scroll:list.scrollTop,rootCollapsed:rootClosed,collapsed:[...closed],collapsedCollections:[...colClosed]}),dispose(){renderDisposed=true;clearOutlineDrag();detachJoint();unsub();contextMenu.dispose();}};
}
function createConsoleEditor(ctx){
  const {host,project,state}=ctx,toolbar=el('div','editor-toolbar'),input=el('textarea','editor-console-input'),log=el('div','editor-console-log');host.classList.add('editor-console');input.setAttribute('aria-label','工程命令 JSON');input.spellcheck=false;input.value=state.text||JSON.stringify([{op:'base',patch:{color:'#637e89',metallic:.15,roughness:.62}}],null,2);
  let records=state.records||[],pending=false;
  function record(text){records.push(new Date().toLocaleTimeString()+' '+text);records=records.slice(-40);log.textContent=records.join('\n');ctx.onChange();}
  const run=button('执行命令',async()=>{if(pending)return;const origin=project.origin();try{const ops=JSON.parse(input.value);if(!Array.isArray(ops))throw Error('请输入制作命令数组');pending=true;run.disabled=true;const doc=await project.commands(ops,origin);record(`已保存 ${ops.length} 条命令 · r${doc?.revision??project.document.revision}`);}catch(error){record('失败：'+error.message);}finally{pending=false;run.disabled=false;}});
  toolbar.append(button('读取工程',()=>record(JSON.stringify({id:project.document?.id,revision:project.document?.revision,layers:project.document?.paint.layers.length,materials:Object.keys(project.document?.paint.materials||{}),brushes:Object.keys(project.document?.paint.brushes||{})},null,2))),run,button('撤销',()=>project.travel('undo').catch(error=>record(error.message))),button('清空日志',()=>{records=[];log.textContent='';ctx.onChange();}));
  const hint=el('p','editor-message','本机工程命令与 MCP 共用修订和撤销。输入制作命令数组后执行。');host.append(toolbar,hint,input,log);input.oninput=ctx.onChange;log.textContent=records.join('\n');
  function sync(){ctx.title.textContent=project.document?'r'+project.document.revision+'　本机命令':'未打开工程';}
  const unsub=project.subscribe(sync);sync();headerControls(ctx,toolbar);return {sync,isEditing:()=>pending,getState:()=>({text:input.value,records}),dispose:unsub};
}
