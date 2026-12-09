import {imageColorSpaces} from './image-color-spaces.mjs';
import {fillPngSpaceSelect} from './render-limits.mjs';
import {legacyBlendNotice,usesLegacyBlend} from './model-compatibility.mjs';
import {defaultExrSpace,fillExrSpaceSelect} from './render-exr-color.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {connectDesktopWorkspace} from './paint-desktop-workspace.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';
import {compositionKey} from './text-input.mjs';
import {connectPaintSettings,policyRevisionKey} from './paint-desktop-settings.mjs';
import {setupProjectFiles} from './paint-project-files.mjs';
import {textureExportPresets} from './texture-export-presets.mjs';
import {maskEffectLabels,maskEffectBlends,maskEffectBlendLabel,maskEffectLimit,maskGeneratorFields,newMaskEffect} from './paint-mask-effects.mjs';
import {setupTaskMonitor} from './paint-task-monitor.mjs';
import {filterSearch,searchTerms} from './search-picker.mjs';
import {setupProjectWelcome} from './paint-project-welcome.mjs';
import {setupWorkspaceLayouts} from './paint-workspace-layouts.mjs';
import {setupCommandPicker} from './paint-command-picker.mjs';
import {setupRenderCameraBatch} from './render-camera-batch.mjs';
import {setupPaintColorPicker} from './paint-color-picker.mjs';
import {setupProjectPicker} from './paint-project-picker.mjs';
import {paintChannels,channelSpecs,effectiveValues,channelBlendChoices,layerChannelBlend} from './paint-channels.mjs';
import {installPaintTooltips} from './paint-tooltips.mjs';
import {setupPaintAreas} from './paint-area-adapter.mjs';
import {createContextActions} from './area-chrome.mjs';
import {propertyHeading,propertySection,propertyChannelSwitch,propertyColorValue} from './paint-properties.mjs';
import {evaluateBrushGraph} from './paint-library.mjs';
import {createPaintLibrary} from './paint-library-ui.mjs';
import {setupPaintHistory} from './paint-history.mjs';
import {createShaderEditor} from './paint-shader-editor.mjs';
import {jobViews} from './job-views.mjs';
import {createRenderPreferences,deliveryEditorValues,updateDeliveryOptions,captureDeliverySettings,captureRenderPreset,sameDeliveryCamera} from './paint-delivery-options.mjs';
import {createNativeWorkbench,notifyNativeProject} from './native-workbench.mjs';
import {projectionIsCurrent} from './paint-surface-state.mjs';
import {showGeometryStatus} from './paint-geometry-status.mjs';
import {createViewport} from './viewport3d.mjs';
import {createUVSelection} from './paint-uv-selection.mjs';
import {createPaintModeling} from './paint-modeling.mjs';
import {createModelOutliner} from './paint-model-outliner.mjs';
import {createMeshMapDialog,bindNormalBakeDialog} from './mesh-map-dialog.mjs';
import {createMaskEditor} from './paint-mask.mjs';
import {createPaintRenderResults} from './paint-render-results.mjs';
import {readViewportSampling,viewportSamplingDefaults,viewportSamplingKey,updateViewportSampling} from './viewport-sampling.mjs';
import {renderProgressLabel} from './render-progress-ui.mjs';
import {checkRenderAppearance,matchesRenderAppearance,renderAppearanceDefaults,renderLooks} from './render-appearance.mjs';
import {checkRenderLighting,renderLightingDefaults} from './render-lighting.mjs';
import {checkRenderOptics,renderOpticsDefaults} from './render-optics.mjs';
import {checkRenderRegion,renderRegionPixels} from './render-region.mjs';
import {renderFormatLabel} from './render-output-ui.mjs';
import {createImageViewer} from './image-viewer.mjs';
import {createPaintTextEditor} from './paint-text-editor.mjs';
import {createLiveView} from './paint-live-view.mjs';
import {createSurfaceTools} from './paint-tools.mjs';
import {setupPaintLayout} from './paint-layout.mjs';
import {setupPaintDisplay} from './paint-display.mjs';
import {setupWorkspaceMotion} from './paint-workspace-motion.mjs';
import {drawingToolKey,loadPreferences,applyAppearance} from './paint-preferences.mjs';
import {setupPaintSettings} from './paint-settings.mjs';
import {enhanceSelectMenu,setSelectValue,syncSelectMenu} from './paint-select.mjs';
import {scrubNumber} from './studio-fields.mjs';
import {channelMenuIcon,decorateWorkspaceButtons,workspaceIcons} from './workspace-icons.mjs';
import {layerParent,layerChildren,layerIsVisible,layerLockOwner,materialLayerRows,paintAnchorSources,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {libraryFill,materialDragType} from './smart-material-placement.mjs';
import {createMaterialLayerDrag,materialLayerDrop} from './material-layer-drag.mjs';
import {navigationCommand,laptopViewCommand,setNavigationPreferences,projectionCamera} from './viewport-navigation.mjs';
import {canvasZoomPercent,canvasScale,zoomCanvas,resizeCanvas} from './paint-canvas-navigation.mjs';
import {createPaintColors,maskGray} from './paint-colors.mjs';
import {createMaskThumbnails} from './paint-mask-thumbnails.mjs';
import {startAssetDrag,currentAssetDrag,endAssetDrag,hasAssetDrag,readAssetDrag} from './paint-asset-drag.mjs';

const $=id=>document.getElementById(id);
for(const key of document.querySelectorAll('.app-menus kbd[data-shortcut]'))key.textContent=menuShortcut(key.dataset.shortcut);
const [desktopSettings,desktopWorkspace]=await Promise.all([connectPaintSettings(window,localStorage),connectDesktopWorkspace(window)]);
let preferences=desktopSettings?.initial?.preferences||loadPreferences(localStorage);
applyAppearance(preferences);
const names={...Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].name])),x:'横向中心',y:'纵向中心',scale:'缩放',rotation:'旋转角度'};
const geometryStatusNodes={status:$('model-geometry-status'),retry:$('model-geometry-retry'),log:$('model-geometry-log')};
geometryStatusNodes.retry.onclick=()=>run(async()=>{await post('model-prepare');liveView.refresh();});
let shaderEditor=null,historyPanel=null,libraryUI=null,areaSystem=null,taskMonitor=null,cameraBatch=null;
let autoTimer=null,inspectChannel=false,inspectMask=false,isolatedLayerId=null,activeMaskEffect=null;
const collapsedMaskEffects=new Set();
let draggedStackEffect=null,stackEffectMarker=null,copiedMaskSource=null;
let paintTarget='material';
const channelShortLabels={color:'色',metallic:'金',roughness:'粗',normal:'法',height:'高',emission:'发',alpha:'透',ao:'遮'};
const maskGeneratorKinds=new Set(['edgeWear','surfaceNoise','height','facing']);
const maskEffectIcon=kind=>maskGeneratorKinds.has(kind)?'wand':kind==='levels'?'adjustment':kind==='invert'?'maskInvert':kind==='anchor'?'chain':'mask';
const colorPreferenceKey='arachne-paint-colors-v1';
let savedColors;try{savedColors=JSON.parse(localStorage.getItem(colorPreferenceKey));}catch{}
const paintColors=createPaintColors(savedColors);
let uvPose={scale:1,x:0,y:0},uvPan=null;
let locatingUV=false,uvPin=null;
let uvHandHeld=false,showUVGuide=true,placingText=false;
let uvZoomTool=false,uvZoomDirection='in',uvPointerInside=false,uvZoomMode='fit';
let savingImageStroke=false;
let doc=null,jobs=[],selected=null,busy=false,polling=false,view='uv',textureKey='',selectedAsset=null,drag=null,transform='move';
const projectWrites=new Map(),projectSaveErrors=new Map();
const autoSaveKey='arachne-project-autosave-v1',autoSaveControl=$('project-autosave');
const autoSaveIntervals=[...document.querySelectorAll('[data-autosave-minutes]')];
const defaultAutoSave={enabled:true,minutes:5};
function readAutoSave(){
  try{
    const saved=JSON.parse(localStorage.getItem(autoSaveKey));
    if(saved&&typeof saved.enabled==='boolean'&&autoSaveIntervals.some(button=>+button.dataset.autosaveMinutes===saved.minutes))
      return saved;
  }catch{}
  return defaultAutoSave;
}
let autoSave=preferences.autoSave??readAutoSave(),savingAutoSave=false;
let checkpoint=null,checkpointSaving=false,checkpointError='',nextAutoSave=0;
const checkpointReadDelay=5000;
let checkpointRead=null,checkpointReadError='',nextCheckpointRead=0;
let snapshotTag=null,projectGeneration=0,refreshSequence=0,appliedRefresh=0;
let selection=new Set(),selectionAnchor=null,layerRename=null;
let assetGridKey='';
const canvasAssetSizes=new Map();
let approvedPreviewId=null,approvedRenderSettings=null,propertyDraft=null,pendingBackupId=null;
let collapsedFolders=new Set(),revealedDrop=null;
const areaButtons=[...document.querySelectorAll('[data-area-mode]')];
const addLayerControls=['fill','paint-layer','add-folder','decal','uv-text-tool'].map($);
const lockOwner=layer=>doc&&layerLockOwner(doc.paint.layers,layer);
const canAddLayer=()=>doc&&!lockOwner(selectedFolder());
let layerSelectionGeneration=0,displacedLayer=null;
const materialLayerDrag=createMaterialLayerDrag({
  read:()=>doc,
  selection:()=>[...selection],
  canDrag:()=>!busy&&!maskEditor.isOpen()&&!surfaceTools.isEditing(),
  commit:(operation,{id,revision})=>run(()=>api('/api/projects/'+id+'/paint/commands',{revision,operations:[operation]})),
  applyShelfMaterial:async(type,resource,placement,{id,revision})=>{
    if(type===materialDragType&&(resource.projectId!==id||resource.revision!==revision))
      return run(()=>{throw Error('材质或工程已变化，请重新拖动');});
    if(type===materialDragType&&resource.libraryRevision===undefined)
      return run(()=>selectNewLayers([libraryFill(doc.paint,resource.id,{placement})]));
    const generation=layerSelectionGeneration;
    let imported;
    const saved=await run(async()=>{imported=await api('/api/projects/'+id+'/paint/library-import',{
      revision,libraryRevision:resource.libraryRevision??resource.revision,id:resource.id,placement
    });});
    if(saved&&doc?.id===id&&generation===layerSelectionGeneration){
      setSelection([imported.layerId??imported.resource.id],{followMaterial:false});render(true);areaSystem?.materialSelectionChanged();
    }
    return saved;
  }
});
function syncBusyControls(){
  libraryUI?.sync();shaderEditor?.sync();historyPanel?.sync();areaSystem?.busyChanged();taskMonitor?.sync();
  for(const form of document.querySelectorAll('form[data-material-properties]'))syncPropertySaving(form);
  $('open-settings').disabled=busy;
  for(const control of $('empty').querySelectorAll('button'))control.disabled=busy;
  for(const control of [...areaButtons,$('upload'),$('open-image-file')])control.disabled=busy||!doc;
  for(const control of addLayerControls)control.disabled=busy||!canAddLayer();
  syncModelExportControl();
  renderDrawingLayerSettings();
}
function syncPropertySaving(form){
  form.inert=busy;
  form.setAttribute('aria-busy',String(busy));
}
function renderDrawingLayerSettings(){
  const item=doc&&selection.size===1?layer():null;
  const channel=$('layer-channel').value,blendChannel=channel||'color';
  const available=!!item&&!lockOwner(item)&&!busy&&!uvSelection.isTransforming()&&!surfaceTools.isEditing();
  const blend=$('drawing-layer-blend'),opacity=$('drawing-layer-opacity');
  opacity.disabled=!available||!!channel&&!item?.channels?.[channel];
  blend.disabled=opacity.disabled||item?.kind==='group';
  const blendMode=layerChannelBlend(item,blendChannel);
  if(blend.dataset.channel!==blendChannel){
    blend.dataset.channel=blendChannel;
    blend.replaceChildren(...channelBlendChoices(blendChannel).map(([value,label])=>new Option(label,value)));
  }
  const inactive=channel&&item&&!item.channels?.[channel]?' · 当前图层未启用':'';
  blend.title=channelSpecs[blendChannel].name+'混合'+inactive;
  opacity.title=(channel?channelSpecs[channel].name+'不透明度':'整层不透明度')+inactive;
  if(!busy&&blend.value!==blendMode)setSelectValue(blend,blendMode);
  else syncSelectMenu(blend);
  if(!busy&&document.activeElement!==opacity&&!$('drawing-opacity-label').classList.contains('scrubbing'))
    opacity.value=Number(((channel?item?.channelOpacity?.[channel]??1:item?.opacity??1)*100).toFixed(2));
}
const areaViews={modeling:'three',material:'split',drawing:'uv'};
let workArea='modeling',modelWireframe=false;
view=areaViews[workArea];
let marqueeArmed=false,modelMarquee=null;
const workbenchSessionKey='arachne-paint-session-v1';
function restoreWorkbenchSession(){
  try{return JSON.parse(localStorage.getItem(workbenchSessionKey))||{};}
  catch{return {};}
}
function rememberWorkbenchSession(){
  if(!doc)return;
  try{localStorage.setItem(workbenchSessionKey,JSON.stringify({projectId:doc.id,workArea:areaSystem?.workspace||workArea}));}catch{}
  notifyNativeProject(window,doc);
}
const startingArea=preferences.startupArea==='last'?restoreWorkbenchSession().workArea:preferences.startupArea;
if(Object.hasOwn(areaViews,startingArea)){workArea=startingArea;view=areaViews[workArea];}
const workspaceMotion=setupWorkspaceMotion({switcher:document.querySelector('.area-switch'),workspace:$('workspace'),initialArea:workArea,initialMotion:preferences.motion});
let viewportLoad=null;
const viewport=createViewport({
  selectionCenter:()=>modeler.selectionCenter(),
  host:$('viewport'),animateAxes:true,onStatus:text=>$('viewport-status').textContent=text,
  onModelingPick:event=>{
    if(workArea!=='modeling')return false;
    modeler.pick(event);
    return true;
  }
});
const modelElements=[...document.querySelectorAll('[data-model-element]')];
const modelTools=[...document.querySelectorAll('[data-model-tool]')];
let modelExporting=false;
const modelOutliner=createModelOutliner({
  select:(id,extend)=>modeler.selectObject(id,extend),
  frame:id=>modeler.frameSelection(id),
  toggleVisibility:id=>modeler.toggleVisibility(id),
  showAll:()=>modeler.showAll(),
  applyNumeric:values=>modeler.applyNumeric(values)
});
const modeler=createPaintModeling(state=>{
  const {mode,element,tool,dragging,summary,activeId,topologyState,localActive}=state;
  modelOutliner.update(state);
  setSelectValue($('model-mode'),mode);
  $('model-mode').disabled=dragging;
  syncSelectMenu($('model-mode'));
  $('model-elements').hidden=mode!=='edit';
  for(const control of [...modelElements,...modelTools]){
    control.disabled=dragging;
    control.setAttribute('aria-pressed',String(control.dataset.modelElement===element||control.dataset.modelTool===tool));
  }
  $('model-status').textContent=summary;
  renderProjectState();
  $('model-status').dataset.topology=topologyState;
  $('model-status').title=topologyState==='fallback'?'原拓扑读取失败，当前使用视口三角网格':
    topologyState==='partial'?'部分几何使用视口三角网格':'建模修改随工程自动保存，可在材质区继续涂装';
  $('model-frame-selection').disabled=dragging||activeId===undefined;
  $('model-local-view').disabled=dragging||(!localActive&&activeId===undefined);
  $('model-local-view').setAttribute('aria-pressed',String(localActive));
  $('model-local-view').title=localActive?'退出局部视图 · /':'隔离所选物体 · /';
}, {
  read:()=>doc,
  travel:async direction=>{
    try{
      doc=await api(route()+'/'+direction,{revision:doc.revision});approvedPreviewId=null;
      viewport.syncDocument(doc);render();schedulePreview(true);
    }catch(error){if(error.status===409)await refresh();throw error;}
  },
  save:async (modeling,revision,id)=>{
    if(doc?.id!==id)throw Error('当前工程已切换');
    try{
      const next=await api(route()+'/model',{revision,modeling});
      if(doc?.id!==id)throw Error('当前工程已切换');
      doc=next;approvedPreviewId=null;
      viewport.syncDocument(doc);render();schedulePreview(true);
    }catch(error){if(error.status===409)await refresh();throw error;}
  }
});
$('model-frame-selection').onclick=()=>modeler.frameSelection();
$('model-local-view').onclick=()=>modeler.toggleLocalView();
$('model-mode').onchange=()=>modeler.setMode($('model-mode').value);
for(const control of modelElements)control.onclick=()=>modeler.setElement(control.dataset.modelElement);
for(const control of modelTools)control.onclick=()=>modeler.setTool(control.dataset.modelTool);
const route=()=>'/api/projects/'+doc.id+'/paint';
const hasPendingProjectWrites=()=>[...projectWrites.values()].some(count=>count>0);
const hasActiveEdits=()=>!!(document.querySelector('.workspace-range-field[data-dragging],.workspace-range-field[data-editing],[data-document-dirty]')||
  propertyDraft||layerRename||modelMarquee||modeler.isDragging()||surfaceTools.isEditing()||uvSelection.isDragging()||uvSelection.isTransforming()||
  maskEditor.isOpen()||paintTextEditor.isOpen||areaSystem?.isEditing());
function syncModelExportControl(){
  const hasModelEdits=!!doc?.modeling?.steps?.length;
  $('model-export').hidden=doc?.source.format!=='glb'&&!hasModelEdits;
  $('model-export').disabled=(!hasModelEdits&&doc?.source.format!=='glb')||busy||modelExporting||hasPendingProjectWrites();
}
function renderLastProjectSave(){
  const time=$('project-last-save'),savedAt=doc&&checkpoint?.savedAt;
  let label='—';
  if(savedAt){
    const date=new Date(savedAt),seconds=Math.max(0,Math.floor((Date.now()-date.getTime())/1000));
    label=seconds<10?'刚刚保存':seconds<60?seconds+' 秒前':seconds<3600?Math.floor(seconds/60)+' 分钟前':
      seconds<86400?Math.floor(seconds/3600)+' 小时前':Math.floor(seconds/86400)+' 天前';
    if(time.dateTime!==savedAt){
      time.dateTime=savedAt;
      time.title='上次保存 · '+date.toLocaleString();
    }
  }else{
    time.removeAttribute('datetime');
    time.removeAttribute('title');
  }
  if(time.textContent!==label)time.textContent=label;
}
function renderProjectState(){
  const status=$('project-save-state');
  const strokes=areaSystem?.strokeSaveStatus()||[];
  const pending=checkpointSaving||slowProjectWrite||strokes.some(item=>item.saving);
  const strokeError=strokes.find(item=>item.failure)?.failure.message;
  const layoutError=desktopWorkspace?.failure?.message||areaSystem?.areas.layoutSaveError?.message;
  const projectError=projectSaveErrors.get(doc?.id)||checkpointError;
  const failure=strokeError||projectError||checkpointReadError||layoutError;
  const failureLabel=strokeError?'笔触未保存':projectError?'工程保存失败':checkpointReadError?'无法读取保存状态':'布局未保存';
  const dirty=!!doc&&doc.revision!==checkpoint?.revision;
  const state=!doc?'empty':pending?'saving':failure?'error':desktopWorkspace?.saving?'saving':dirty?'draft':'saved';
  const label={empty:'',saving:pending?'正在保存…':'正在保存布局…',
    error:failureLabel,draft:'未保存到正式工程',saved:'已保存'}[state];
  status.parentElement.toggleAttribute('data-dirty',dirty);
  $('project-save-button').toggleAttribute('data-dirty',dirty);
  status.dataset.state=state;if(status.textContent!==label)status.textContent=label;
  status.title=failure?failureLabel+'：'+failure:dirty?'修改已保留在恢复草稿中':'正式工程已保存';
  $('project-save-button').disabled=$('save-workbench').disabled=!doc||checkpointSaving;
  renderLastProjectSave();
  $('open-project-details').disabled=$('open-project-copy').disabled=!doc;
  $('open-image-file').disabled=!doc||busy;
  $('project-detail-name').textContent=doc?.name||'未打开工程';
  $('project-detail-id').textContent=doc?.id||'—';
  $('project-detail-color').textContent=imageColorSpaces.find(([id])=>id===doc?.paint.workingColorSpace)?.[1]??'—';
  $('project-detail-updated').textContent=checkpoint?.savedAt?new Date(checkpoint.savedAt).toLocaleString():'—';
  $('update-project-model').hidden=doc?.source.format!=='glb';
  syncModelExportControl();
}
const renderOnlyOps=new Set(['renderCamera','renderBookmark','renderLighting','renderAppearance','renderPreset','renderOptics','renderRegion','renderVisibility','sceneCollections']);
let slowProjectWrite=false,slowWriteTimer=null;
function syncSlowWriteIndicator(){
  const active=(projectWrites.get(doc?.id)||0)>0;
  if(!active){
    if(slowWriteTimer){clearTimeout(slowWriteTimer);slowWriteTimer=null;}
    if(slowProjectWrite){slowProjectWrite=false;renderProjectState();}
    return;
  }
  if(!slowProjectWrite&&!slowWriteTimer){
    slowWriteTimer=setTimeout(()=>{
      slowWriteTimer=null;
      if((projectWrites.get(doc?.id)||0)>0){slowProjectWrite=true;renderProjectState();}
    },350);
  }
}
async function api(url,data,signal){
  const write=data!==undefined&&!data?.preview&&!data?.history&&url.match(/^\/api\/projects\/([^/]+)\/paint\/(?:commands|model|mesh-edit|undo|redo|assets|text|library-import|image-layer-bake|mesh-bake|mesh-mask)$/);
  const id=write?.[1];
  if(id&&savingImageStroke&&!data.strokeRequestId)throw Error('正在保存笔触，请稍后再试');
  if(id){projectWrites.set(id,(projectWrites.get(id)||0)+1);syncSlowWriteIndicator();}
  try{
    const response=await fetch(url,data===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal,
      ...(data?.strokeRequestId?{signal:AbortSignal.timeout(15000)}:{})});
    const result=await responseJson(response);
    if(id){
      projectSaveErrors.delete(id);
      if(url.endsWith('/commands')&&result.id===id&&result.revision===data.revision+1&&
         data.operations?.length&&data.operations.every(({op})=>renderOnlyOps.has(op)))
        areaSystem?.retainMaterialForRenderEdit(id,data.revision,result.revision);
    }
    return result;
  }catch(error){if(id&&!signal?.aborted)projectSaveErrors.set(id,error.message);throw error;}
  finally{if(id){projectWrites.set(id,projectWrites.get(id)-1);syncSlowWriteIndicator();renderProjectState();}}
}
async function responseJson(response){
  const value=await response.json();
  if(!response.ok)throw Object.assign(Error(value.error),{status:response.status});
  return value;
}
function element(tag,text){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
function localButton(text,action){const node=element('button',text);node.type='button';node.onclick=action;return node;}
function button(text,action){return localButton(text,()=>run(action));}
function link(text,url){const node=element('a',text);node.href=url;return node;}
function layer(){return doc.paint.layers.find(l=>l.id===selected);}
function setSelection(ids=[], {current=ids.at(-1)??null,anchor=current,followMaterial=true}={}){
  layerSelectionGeneration++;displacedLayer=null;
  const leavingMask=paintTarget==='mask';
  selection=new Set(ids);selected=current;selectionAnchor=anchor;inspectMask=false;activeMaskEffect=null;
  paintTarget='material';
  const materialId=doc?.paint.layers.find(l=>l.id===current)?.materialId;
  if(materialId&&followMaterial)libraryUI?.select('materials',materialId);
  if(leavingMask){$('brush-erase').checked=false;surfaceTools.setMode(layer()?.kind==='paint'?'paint':'orbit');}
  if(isolatedLayerId&&current!==isolatedLayerId&&!isLayerUnder(doc?.paint.layers.find(item=>item.id===current),isolatedLayerId)){
    isolatedLayerId=null;
  }
}
function selectLayer(l,event,filteredRows){
  const active=layer(),parent=layerParent(l);
  if(active&&layerParent(active)===parent){
    if(event.shiftKey){
      const visible=filteredRows&&new Set(filteredRows.map(row=>row.layer.id));
      const siblings=layerChildren(doc.paint.layers,parent).map(item=>item.id).filter(id=>!visible||visible.has(id));
      const anchor=[selectionAnchor,active.id,l.id].find(id=>siblings.includes(id));
      const start=siblings.indexOf(anchor),end=siblings.indexOf(l.id);
      setSelection(siblings.slice(Math.min(start,end),Math.max(start,end)+1),{current:l.id,anchor});return;
    }
    if(event.metaKey||event.ctrlKey){
      if(selection.has(l.id))setSelection([...selection].filter(id=>id!==l.id));
      else setSelection([...selection,l.id]);
      return;
    }
  }
  setSelection([l.id]);
}
function selectMaterialLayerById(id,event,filteredRows){
  const item=doc?.paint.layers.find(layer=>layer.id===id);
  if(!item||maskEditor.isOpen()||surfaceTools.isEditing())return;
  selectLayer(item,event,filteredRows);
  render(true);
  areaSystem?.materialSelectionChanged();
}
function rememberMaterialTarget(){
  const key='arachne-material-target:'+doc.id;
  const value=JSON.stringify({layerId:layer()?.id??null,target:paintTarget});
  try{if(localStorage.getItem(key)!==value)localStorage.setItem(key,value);}catch{}
}
async function selectSurfaceTarget(id,mode){
  let item=doc?.paint.layers.find(layer=>layer.id===id);
  if(!item&&doc&&!doc.paint.layers.length&&canAddLayer()&&!busy){
    if(mode==='paint'){
      if(!await run(()=>addAndSelect(materialLayerOperation('paint'))))return false;
      item=layer();
      if(!item||item.kind!=='paint')return false;
      areaSystem?.materialSelectionChanged();
      $('status').textContent='';
      return true;
    }
    if(mode==='mask'||mode==='fill'){
      if(!await run(()=>addAndSelect({op:'add',kind:'fill',parentId:selectedParent(),patch:{maskEnabled:true,maskBase:1}})))return false;
      item=layer();
      if(!item)return false;
      return selectMaskTarget(item,{mode});
    }
  }
  if(!item||selection.size!==1){
    $('status').textContent=selection.size>1
      ?'当前同时选中了多个图层，请先在「材质图层」里单选一层'
      :doc?.paint.layers.length?'请先在「材质图层」里点选一个图层':'还没有材质图层，请先新建填充层或绘制层';
    return false;
  }
  if(mode==='mask'||mode==='fill')return selectMaskTarget(item,{mode});
  if(item.kind!=='paint'){
    $('status').textContent=(item.kind==='group'?'文件夹':'填充层')+'不能直接手绘颜色，请切到「蒙版绘制」或新建「材质绘制层」';
    return false;
  }
  selectMaterialLayerById(id,{});
  return true;
}
function inspectedMask(){return inspectMask?layer():null;}
function renderPaintColors(){
  const target=paintTarget==='mask'?'mask':'paint',pair=paintColors.pair(target);
  for(const slot of ['foreground','background']){
    const input=$(slot+'-color');input.value=pair[slot];
    input.toggleAttribute('data-color-gray',target==='mask');
    input.parentElement.title=(slot==='foreground'?'前景色':'背景色')+' · '+pair[slot].toUpperCase()+(target==='mask'?' · 蒙版灰度':'');
  }
  for(const input of document.querySelectorAll('[data-paint-foreground]')){
    input.value=paintColors.pair('paint').foreground;
    const readout=input.closest('label')?.querySelector('.property-color-value');
    if(readout)readout.textContent=input.value.toUpperCase();
  }
  $('paint-color-controls').dataset.target=target;
  const gray=maskGray(paintColors.pair('mask')[paintTarget==='mask'&&$('brush-erase').checked?'background':'foreground']),custom=$('brush-ink').querySelector('[value=custom]');
  custom.hidden=gray===0||gray===1;custom.textContent='灰度 '+Math.round(gray*100)+'%';
  const value=gray===0?'0':gray===1?'1':'custom';
  if($('brush-ink').value!==value)setSelectValue($('brush-ink'),value);
}
function changePaintColors(change,target=paintTarget==='mask'?'mask':'paint'){
  if(surfaceTools.isEditing())return;
  change(target);
  try{localStorage.setItem(colorPreferenceKey,JSON.stringify(paintColors.snapshot()));}catch{}
  renderPaintColors();surfaceTools.render();renderCanvasChrome();
}
function assetUrl(id){return route()+'/assets/'+id;}
const assetViewer=createImageViewer({resolve:id=>{
  const asset=doc?.paint.assets[id];
  if(!asset)return null;
  const size=asset.width&&asset.height?' · '+asset.width+'×'+asset.height:'';
  return {id,url:assetUrl(id),title:asset.name+size};
}});
function filteredAssets(assets){
  const terms=searchTerms($('asset-search').value);
  return filterSearch(assets.filter(asset=>!isSelectionAsset(asset)),terms,asset=>asset.name);
}
function showAsset(id,from,visibleAssets){
  if(!doc?.paint.assets[id])return;
  const galleryIds=visibleAssets||filteredAssets(Object.values(doc.paint.assets)).map(asset=>asset.id);
  assetViewer.open(id,{from,galleryIds});
}
$('asset-view').onclick=()=>showAsset(selectedAsset,$('asset-view'));
function maskOptions(l){return {projectId:doc.id,revision:doc.revision,layer:l,source:l.mask?assetUrl(l.mask):null};}
function command(operations){return post('commands',{operations});}
function post(action,extra={}){return api(route()+'/'+action,{revision:doc.revision,...extra});}
function edit(patch){return command([{op:'update',id:layer().id,patch}]);}
function clearPropertyDraft(){
  if(!propertyDraft)return;
  propertyDraft=null;
  updatePaintDraft(null);
}
function livePropertyField(text,type,value,makePatch,options={},selectedLayer=layer()){
  const operation=value=>({op:'update',id:selectedLayer.id,patch:makePatch(value)});
  return field(text,type,value,null,{...options,previewOperation:operation});
}
function field(text,type,value,change,options={}){
  const {dragSpeed,previewOperation,previewMask=false,...attributes}=options;
  const label=element('label',type==='number'?'':text),input=element(type==='select'?'select':'input');
  input.setAttribute('aria-label',text);
  if(type==='select')for(const [id,name] of options.choices)input.append(new Option(name,id));
  else {input.type=type;if(type==='number')Object.assign(input,{step:'any',...attributes});}
  if(type==='checkbox')input.checked=value;else input.value=value??'';
  const currentValue=()=>type==='checkbox'?input.checked:type==='number'?input.valueAsNumber:input.value;
  const restoreValue=()=>{
    if(type==='checkbox')input.checked=value;
    else input.value=value??'';
    if(type==='select')syncSelectMenu(input);
  };
  const snapshot=previewOperation?{projectId:doc.id,revision:doc.revision}:null;
  const isCurrent=()=>doc?.id===snapshot.projectId&&doc.revision===snapshot.revision&&input.isConnected;
  function previewValue(next){
    const context=areaSystem?.materialDraftContext()??liveContext();
    if(!isCurrent()||!context||context.inspectMask&&!previewMask||busy||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    if(!input.validity.valid||next===value||type==='number'&&!Number.isFinite(next)){
      if(propertyDraft===input)clearPropertyDraft();
      return;
    }
    propertyDraft=input;
    updatePaintDraft(previewOperation(next));
  }
  const draft=()=>previewValue(currentValue());
  input.onchange=()=>{
    if(snapshot&&(!isCurrent()||uvSelection.isTransforming())){
      restoreValue();
      if(propertyDraft===input)clearPropertyDraft();
      return;
    }
    void run(async()=>{
      const next=currentValue();
      try{
        if(snapshot){
          const {projectId,revision}=snapshot;
          await api('/api/projects/'+projectId+'/paint/commands',{revision,operations:[previewOperation(next)]});
        }else await change(next);
      }catch(error){
        restoreValue();
        if(propertyDraft===input)clearPropertyDraft();
        throw error;
      }
    }).then(ok=>{
      if(!ok&&input.isConnected)restoreValue();
      if(!ok&&propertyDraft===input)clearPropertyDraft();
    });
  };
  if(snapshot){
    if(type==='color'){
      input.beginColorPreview=()=>next=>{
        if(next!==null)previewValue(next);
        else if(propertyDraft===input)clearPropertyDraft();
      };
    }
    input.oninput=draft;
    input.onblur=()=>{if(propertyDraft===input&&!busy)clearPropertyDraft();};
    input.onkeydown=event=>{
      if(event.key!=='Escape'||propertyDraft!==input)return;
      event.preventDefault();
      event.stopPropagation();
      input.value=value;
      clearPropertyDraft();
    };
  }
  label.append(input);
  if(type==='number'){
    const caption=element('span',text);
    label.prepend(caption);
    const span=attributes.max-attributes.min;
    input.dataset.scrubSpeed=String(dragSpeed??(Number.isFinite(span)?Math.min(.05,span/200):.05));
    scrubNumber(caption,input,{
      speed:Number(input.dataset.scrubSpeed),
      canStart:()=>!busy&&!surfaceTools.isEditing()&&!maskEditor.isOpen()&&(!snapshot||!uvSelection.isTransforming()),
      onDraft:snapshot?draft:undefined
    });
  }
  if(type==='select')enhanceSelectMenu(input);
  return label;
}
$('properties').onsubmit=event=>event.preventDefault();

const maskEditor=createMaskEditor(async({projectId,revision,layerId,name,data})=>{
  await api('/api/projects/'+projectId+'/paint/assets',{revision,maskLayerId:layerId,name,data});
  await refresh();
});
const paintTextEditor=createPaintTextEditor(async(state,text,error)=>{
  const {projectId,revision,placement,layerId,documentId,onSaved}=state;
  let result;
  const saved=await run(async()=>{
    if(doc?.id!==projectId)throw Error('工程已切换，请重新打开文字编辑');
    result=await api('/api/projects/'+projectId+'/paint/text',{revision,placement,layerId,documentId,text});
    if(documentId!==undefined)return;
    setSelection([result.layerId]);
    if(placement&&collapsedFolders.delete(placement.parentId))saveCollapsedFolders();
    setSelectValue($('source'),'live');setSelectValue($('channel'),'color');setSelectValue($('compare-preview'),'');
    if(result.document.revision===doc.revision)render();
  },error);
  if(saved)onSaved?.(result.layerId);
  return saved;
},{
  readFonts:()=>doc?.paint.textFonts??{},
  importFont:async(state,file)=>{
    if(file.size>32*1024*1024)throw Error('字体不能超过 32 MiB');
    const data=await fileBase64(file);
    let result;
    const saved=await run(async()=>{
      if(doc?.id!==state.projectId)throw Error('工程已切换，请重新打开文字编辑');
      result=await api('/api/projects/'+state.projectId+'/paint/fonts',{revision:state.revision,name:file.name,data});
    },$('paint-text-dialog').querySelector('[role=alert]'));
    if(!saved)throw Error($('paint-text-dialog').querySelector('[role=alert]').textContent||'请结束当前操作后再添加字体');
    return result;
  }
});
function viewportReady(){
  return !!doc&&$('viewport').dataset.projectId===doc.id&&$('viewport').dataset.state==='ready';
}
function liveContext(){
  if(!doc||$('source').value!=='live')return null;
  // The modular editors own live compositing while the legacy canvas is parked.
  if(areaSystem&&$('live-uv').closest('#editor-parking,[inert]'))return null;
  const {id,revision}=doc,inspectMask=inspectedMask()?.id,isolatedLayer=isolatedLayerId||undefined;
  return {id,revision,modeling:!!doc.modeling?.steps?.length||Object.keys(doc.paint.surfaceBindings||{}).some(key=>key!=='original'),inspectMask,isolatedLayer,channel:$('channel').value,solo:inspectChannel,
    preview3D:!$('viewport').hidden&&viewportReady(),
    detail:preferences.autoDetail,detailDelay:preferences.detailDelay,
    key:JSON.stringify([id,revision,inspectMask,isolatedLayer])};
}
const liveView=createLiveView({viewport,canvas:$('live-uv'),guide:$('uv-guide'),context:liveContext,
  onStatus:(text,error,detail)=>{
    $('viewport-status').textContent=text;$('viewport-status').dataset.error=String(!!error);
    if(!detail)return;
    const output=$('live-resolution'),{size,revision,phase,message,failedSize}=detail;
    output.hidden=phase==='hidden';output.dataset.phase=phase;
    output.dataset.resolution=String(size);output.dataset.revision=String(revision??'');
    output.textContent=(size?`${size} × ${size}${size===4096?' · 4K':''}`:'实时预览')+
      (phase==='refining'?' · 正在提升到 4K…':phase==='retrying'?' · 预览暂不可用，正在重试…':phase==='error'?` · ${failedSize===4096?'4K 更新失败':'预览更新失败'}`:phase==='fast'?(preferences.autoDetail?' · 快速预览':' · 快速预览 · 自动 4K 已关闭'):'');
    output.title=message||`当前实际预览${size?` ${size} × ${size}`:''}${revision===undefined?'':` · r${revision}`}；${preferences.autoDetail?'停笔后自动提升到 4K':'自动 4K 提升已关闭'}，交付仍需确认同版烘焙。`;
    $('retry-live-detail').hidden=phase!=='error';$('retry-live-detail').textContent=failedSize===4096?'重试 4K':'重试预览';
  }});
function updatePaintDraft(operation){if(areaSystem&&!areaSystem.acceptExternalDraft(operation))return;liveView.update(operation);areaSystem?.draftPreview(operation);}
$('retry-live-detail').onclick=()=>liveView.retryDetail();
shaderEditor=createShaderEditor({host:$('shader-editor'),read:()=>doc,busy:()=>busy||modeler.isDragging(),
  readTarget:()=>libraryUI?.target(),onIdle:()=>libraryUI?.sync(),
  draft:(graph,origin)=>{
    if(origin?.target?.library==='brushes'){
      const saved=doc?.paint.brushes?.[origin.target.id]?.graph;
      if(graph||saved)surfaceTools.setSettings(evaluateBrushGraph(graph||saved));
    }else updatePaintDraft(graph?(origin?.target?{op:'library',library:origin.target.library,id:origin.target.id,action:'update',patch:{graph}}:{op:'shader',graph}):null);
  },
  viewAsset:(id,from)=>showAsset(id,from),
  importImage:(file,nodeId,origin)=>run(async()=>{
    if(doc.id!==origin.id)throw Error('当前工程已切换');
    const data=await pngData(file);
    await api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,nodeId,...(origin.target?{materialId:origin.target.id}:{}),name:file.name,data});
  },$('shader-error')),
  save:(graph,origin,basePatch)=>run(async()=>{
    if(doc.id!==origin.id)throw Error('当前工程已切换');
    const edit=origin.target?{op:'library',library:origin.target.library,id:origin.target.id,action:'update',patch:{graph}}:
      basePatch?{op:'base',patch:basePatch}:{op:'shader',graph};
    await api(route()+'/commands',{revision:origin.revision,operations:[edit]});
    approvedPreviewId=null;
  },$('shader-error'))});
let placeImage=null,replaceProjection=null;
const surfaceTools=createSurfaceTools({viewport,host:$('viewport'),uvHost:$('uv-view'),isHandHeld:()=>uvHandHeld||uvZoomTool,onIdle:()=>libraryUI?.sync(),
  uvClip:()=>uvSelection.clip(),
  context:()=>{
    const selected=doc&&selection.size===1?layer():null;
    const enabled=!!liveContext()&&!busy&&!maskEditor.isOpen()&&!$('delivery-dialog').open;
    return {layer:selected?{...selected,visible:layerIsVisible(doc.paint.layers,selected),
      locked:!!lockOwner(selected),projectionCurrent:projectionIsCurrent(doc,selected)}:null,
      id:doc?.id,revision:doc?.revision,
      brushColor:workArea==='drawing'?paintColors.pair('paint').foreground:undefined,
      maskValue:maskGray(paintColors.pair('mask')[$('brush-erase').checked?'background':'foreground']),
      maskTarget:paintTarget==='mask',
      enabled:enabled&&workArea==='material'&&!$('viewport').hidden&&viewportReady(),
      uvEnabled:enabled&&workArea==='drawing'};
  },
  preview:(op,state)=>{if(state.id===doc?.id&&state.revision===doc.revision)updatePaintDraft(op);},
  commit:(op,state)=>void run(async()=>{
    try{await api('/api/projects/'+state.id+'/paint/commands',{revision:state.revision,operations:[op]});}
    catch(error){updatePaintDraft(null);throw error;}
  }),
  place:(projector,hit)=>{if(replaceProjection)void run(()=>replaceSurfaceProjection(projector,hit));else if(placeImage)void run(()=>placeSurfaceAsset(placeImage,projector,hit));},
  sample:(hit,state)=>{
    const values=liveView.sampleMaterial(hit.u,hit.v);
    if(!values){$('status').textContent='等待当前修订的实时材质加载';return false;}
    if(workArea==='drawing'){
      changePaintColors(()=>paintColors.set('paint','foreground',values.color));return true;
    }
    void run(()=>api('/api/projects/'+state.id+'/paint/commands',{revision:state.revision,
      operations:[{op:'update',id:state.layer.id,patch:{values}}]}));
    return true;
  },
  swapInk:()=>changePaintColors(target=>paintColors.swap(target),'mask')
});
libraryUI=createPaintLibrary({host:$('paint-library'),read:()=>doc,fillDestination,uploadMaps:importProjectMaps,
  saveMap:(ops,origin)=>areaSystem.project.commands(ops,origin),
  selectedImage:()=>selectedAsset,
  onImportedImage:id=>{selectedAsset=id;renderAssets();renderAssetRoles();},
  prepareSmartApply,
  importResource:async(item,libraryRevision,placement)=>{const origin={id:doc.id,revision:doc.revision};let result;const ok=await run(async()=>{result=await api('/api/projects/'+origin.id+'/paint/library-import',{revision:origin.revision,libraryRevision,id:item.id,placement});});return ok===true?result:false;},
  canEdit:()=>!!doc&&!busy&&!shaderEditor?.isEditing()&&!surfaceTools.isEditing()&&!modeler.isDragging()&&!maskEditor.isOpen(),
  selectedLayer:()=>layer(),brushSettings:()=>areaSystem?.brushSettings()||surfaceTools.getSettings(),applyBrush:settings=>surfaceTools.setSettings(settings),
  write:operations=>run(()=>command(operations),null,{lightweight:true}),
  openNodes:()=>{
    areaSystem?.areas.openEditor('shader');
    areaSystem?.areas.editors().find(editor=>editor.kind==='shader')?.showResource();
  },
  changed:options=>{updatePaintDraft(null);shaderEditor?.sync();areaSystem?.resourceChanged(options);},
  applyMaterial:applyLibraryFill
});
const uvSelection=createUVSelection({
  pane:$('uv-view'),canvas:$('live-uv'),isHandHeld:()=>uvHandHeld||uvZoomTool,
  context:()=>{
    const selectedLayer=doc&&selection.size===1?layer():null;
    const active=workArea==='drawing'&&!!liveContext();
    const interactive=active&&!busy&&!maskEditor.isOpen()&&!$('delivery-dialog').open&&!surfaceTools.isEditing();
    const image=selectedLayer?.space==='uv'?canvasImageState(selectedLayer):null;
    const painted=selectedLayer?.kind==='paint'&&!!selectedLayer.strokes?.length;
    const editable=interactive&&!!selectedLayer&&!lockOwner(selectedLayer)&&layerIsVisible(doc.paint.layers,selectedLayer);
    return {active,interactive,id:selectedLayer?.id,projectId:doc?.id,revision:doc?.revision,image,
      maskInspection:inspectMask,canTransform:editable&&!inspectMask&&(painted||!!image),
      canClear:editable&&!inspectMask&&painted,
      canFillMaterial:editable&&!inspectMask&&selectedLayer.kind==='paint',canFillMask:editable};
  },
  activate:()=>{
    if(!doc||workArea!=='drawing'||busy||surfaceTools.isEditing()||maskEditor.isOpen())return false;
    activateSurface('orbit');
    return true;
  },
  preview:operation=>{maskThumbnails.pause();updatePaintDraft(operation);},
  fillOperation:(rect,target,value,polygon)=>surfaceTools.fillUV(rect,target,value,polygon),
  commit:(operation,state)=>run(async()=>{
    try{await api('/api/projects/'+state.projectId+'/paint/commands',{revision:state.revision,operations:[operation]});}
    catch(error){updatePaintDraft(null);throw error;}
  })
});
const maskThumbnails=createMaskThumbnails({context:()=>doc,
  canRun:()=>!busy&&!surfaceTools.isEditing()&&!uvSelection.isDragging()&&!uvSelection.isTransforming()&&!modeler.isDragging()&&!maskEditor.isOpen()&&!shaderEditor?.isEditing()});
function canvasImageState(layer){
  const asset=doc.paint.assets[layer.image];
  const size=asset?.width&&asset?.height?[asset.width,asset.height]:canvasAssetSizes.get(layer.image);
  if(size===undefined&&asset){
    const id=layer.image,img=new Image();
    canvasAssetSizes.set(id,null);
    img.onload=()=>{
      canvasAssetSizes.set(id,[img.naturalWidth,img.naturalHeight]);
      uvSelection.render();
    };
    img.src=assetUrl(id);
  }
  if(!size)return null;
  return {x:layer.x,y:layer.y,scale:layer.scale,rotation:layer.rotation,stretch:layer.uvScale||[1,1],size};
}
function setTextPlacement(active){
  if(placingText===active)return;
  placingText=active;
  $('uv-text-tool').setAttribute('aria-pressed',String(active));
  $('uv-view').toggleAttribute('data-text-placement',active);
  surfaceTools.render();
}
function chooseTextTool(){
  if(!canAddLayer()||workArea!=='drawing'||busy||surfaceTools.isEditing()||uvSelection.isDragging()||
     uvSelection.isTransforming()||maskEditor.isOpen()||paintTextEditor.isOpen||$('delivery-dialog').open)return false;
  if(placingText){setTextPlacement(false);return true;}
  inspectMask=false;
  activateSurface('orbit');
  setTextPlacement(true);
  $('uv-view').focus({preventScroll:true});
  return true;
}
$('uv-text-tool').onclick=chooseTextTool;
function editTextLayer(layer){
  if(busy||lockOwner(layer)||uvSelection.isTransforming()||surfaceTools.isEditing()||maskEditor.isOpen())return;
  setTextPlacement(false);
  paintTextEditor.open({projectId:doc.id,revision:doc.revision,layerId:layer.id},layer);
}
function activateSurface(mode){
  if(selection.size>1&&['paint','mask','fill','sample'].includes(mode))return;
  if(surfaceTools.isEditing()||mode==='sample'&&(layer()?.kind!=='paint'||paintTarget==='mask'))return;
  if(layer()?.kind==='group'&&mode==='paint')return;
  if(workArea==='modeling'||(workArea==='drawing'&&['place','fill'].includes(mode)))return;
  if(['mask','fill'].includes(mode)&&layer()&&!hasLayerMask(layer())){void selectMaskTarget(layer(),{mode});return;}
  if(['mask','fill'].includes(mode))paintTarget='mask';
  else if(mode==='paint')paintTarget='material';
  if(mode==='fill')$('brush-erase').checked=false;
  setUVZoomTool(false);
  setUVLocateMode(false);
  if(workArea==='drawing')uvSelection.stop();
  setTextPlacement(false);
  if(!['orbit','mask'].includes(mode))inspectMask=false;
  inspectChannel=false;
  setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
  if($('channel').value==='coverage')setSelectValue($('channel'),'color');
  if(workArea==='material'&&(view==='projection'||view==='uv'&&mode!=='orbit'))showView('three');
  surfaceTools.setMode(mode);
  render();
}
for(const tool of ['orbit','paint','mask','fill','sample'])$('surface-'+tool).onclick=()=>activateSurface(tool);
$('surface-paint').onclick=()=>chooseBrush(false);
$('uv-eraser-tool').onclick=()=>chooseBrush(true);
function chooseBrush(erase){
  if(!doc||busy||!(layer()?.kind==='paint'||paintTarget==='mask'&&layer())||surfaceTools.isEditing()||uvSelection.isDragging())return;
  $('brush-erase').checked=erase;
  activateSurface(paintTarget==='mask'?'mask':'paint');
}
$('brush-ink-color').onchange=()=>{
  const color=$('brush-ink-color').value;
  if(workArea==='drawing'){changePaintColors(()=>paintColors.set('paint','foreground',color));return;}
  void run(()=>{
    const selectedLayer=layer();
    if(selectedLayer?.kind==='paint')return edit({values:{...selectedLayer.values,color}});
  });
};
for(const slot of ['foreground','background'])$(slot+'-color').onchange=()=>{
  const value=$(slot+'-color').value;
  changePaintColors(target=>paintColors.set(target,slot,value));
};
$('swap-paint-colors').onclick=()=>changePaintColors(target=>paintColors.swap(target));
$('reset-paint-colors').onclick=()=>changePaintColors(target=>paintColors.reset(target));
$('brush-ink').onchange=()=>{
  const value=$('brush-ink').value;
  if(value!=='custom')changePaintColors(()=>paintColors.set('mask',$('brush-erase').checked?'background':'foreground',value==='1'?'#ffffff':'#000000'),'mask');
};
const effectAxes=[['z','朝上'],['-z','朝下'],['x','X 正向'],['-x','X 负向'],['y','Y 正向'],['-y','Y 负向']];
const meshMaps=createMeshMapDialog({read:()=>doc,api,refresh,assetUrl});
bindNormalBakeDialog({read:()=>doc,refresh,assetUrl});
function appendMaskEffectParameters(body,effect,label,mode,sources,change,numeric,summary=null){
  body.append(field(label+'合成','select',mode,blend=>change({blend}),{choices:maskEffectBlends}),
    numeric('opacity',label+'强度',{min:0,max:1}));
  if(effect.kind==='anchor'){
    body.append(field('来源锚点','select',effect.source,source=>change({source}),{choices:sources.map(layer=>[layer.id,layer.name])}),
      field('锚点取样','select',effect.channel,channel=>change({channel}),{choices:[['coverage','颜色笔触覆盖'],['luminance','颜色亮度']]}));
    if(summary)summary.textContent=sources.find(layer=>layer.id===effect.source)?.name||summary.textContent;
  }else if(effect.kind==='levels'){
    body.append(numeric('black','输入黑点',{min:0,max:effect.white-.0001}),numeric('white','输入白点',{min:effect.black+.0001,max:1}),
      numeric('gamma','中间调',{min:.1,max:5}));
  }else if(['height','facing'].includes(effect.kind)){
    body.append(field(label+'方向','select',effect.axis,axis=>change({axis}),{choices:effectAxes}),
      numeric('center','阈值',{min:0,max:1}),numeric('feather','过渡',{min:.01,max:1}));
  }else if(Object.hasOwn(maskGeneratorFields,effect.kind)){
    for(const {key,label:fieldLabel,choices,min,max,step,dragSpeed} of maskGeneratorFields[effect.kind])
      body.append(choices?field(fieldLabel,'select',effect[key],value=>change({[key]:value}),{choices}):numeric(key,fieldLabel,{min,max,step,dragSpeed}));
  }
}
function renderMaskEffects(form,l,editTarget,liveField){
  const effects=l.maskEffects||[],stack=element('section'),states=form.propertySections??={};
  const sources=paintAnchorSources(doc.paint.layers,l).reverse();
  let dragged=null,marker=null;
  const key='effect:'+doc.id+':'+l.id+':',idFor=(effect,index)=>effect.id||'legacy-'+index;
  const stateKey=(effect,index)=>key+idFor(effect,index);
  stack.className='mask-effects';
  stack.setAttribute('aria-label','蒙版效果 · '+l.name);
  const header=element('div');header.className='mask-effects-heading';
  header.append(element('strong','蒙版效果'));
  if(effects.length)header.append(element('small','自下而上'));
  stack.append(header);
  function applyEffects(next){
    return editTarget({maskEffects:next.map(effect=>{
      if(effect.id)return effect;
      const id=crypto.randomUUID(),i=effects.indexOf(effect);
      if(i>=0&&Object.hasOwn(states,stateKey(effect,i)))states[key+id]=states[stateKey(effect,i)];
      return {...effect,id};
    })});
  }
  function clearDrop(){
    marker?.removeAttribute('data-effect-drop');marker=null;
  }
  function effectDrop(event,row,index){
    if(dragged===null)return null;
    event.preventDefault();event.stopPropagation();
    if(dragged===index){event.dataTransfer.dropEffect='none';clearDrop();return null;}
    const bounds=row.getBoundingClientRect();
    const side=event.clientY<bounds.top+bounds.height/2?'above':'below';
    const remaining=effects.filter((_,i)=>i!==dragged);
    // Rows are displayed in reverse execution order.
    remaining.splice(remaining.indexOf(effects[index])+(side==='above'?1:0),0,effects[dragged]);
    if(remaining.every((effect,i)=>effect===effects[i])){event.dataTransfer.dropEffect='none';clearDrop();return null;}
    if(marker!==row)clearDrop();
    marker=row;row.dataset.effectDrop=side;event.dataTransfer.dropEffect='move';
    return remaining;
  }
  if(effects.length<maskEffectLimit){
    const add=field('添加效果','select','',kind=>{
      if(!kind)return;
      const effect={...newMaskEffect(kind),id:crypto.randomUUID()};
      if(maskGeneratorKinds.has(kind)&&!l.mask&&(l.maskBase??1)===0&&!effects.length&&!l.maskStrokes?.length)effect.blend='replace';
      if(kind==='anchor'){
        if(!sources.length)throw Error('先在同一文件夹下方的材质绘制层中打开「图层设置 → 发布涂装锚点」');
        Object.assign(effect,{source:sources[0].id,channel:'coverage',blend:'replace'});
      }
      states[key+effect.id]=true;
      activeMaskEffect={layerId:l.id,effectId:effect.id};
      return applyEffects([...effects,effect]);
    },{choices:[['','添加效果…'],...Object.entries(maskEffectLabels)]});
    add.classList.add('mask-effects-add');add.firstChild.remove();header.append(add);
  }
  for(const [index,effect] of [...effects.entries()].reverse()){
    const section=element('section'),row=element('div'),body=element('div'),label=maskEffectLabels[effect.kind];
    const state=stateKey(effect,index);
    section.className='mask-effect';row.className='mask-effect-row';body.className='mask-effect-parameters';
    section.dataset.effectId=idFor(effect,index);
    section.toggleAttribute('data-disabled',!effect.enabled);
    const controls=element('div');controls.className='mask-effect-actions';
    const toggle=localButton('',()=>{
      states[state]=body.hidden;updateOpen();
      form.dispatchEvent(new Event('property-section-change'));
    });
    toggle.className='mask-effect-toggle';toggle.dataset.lockAction='view';
    toggle.setAttribute('aria-label','参数 · '+label);
    toggle.innerHTML=workspaceIcons.chevron;
    toggle.append(element('strong',label));
    const mode=effect.blend||'replace',summary=element('small',maskEffectBlendLabel(mode));
    summary.className='mask-effect-mode';toggle.append(summary);
    body.setAttribute('role','group');body.setAttribute('aria-label','蒙版效果参数 · '+l.name+' › '+label);
    function updateOpen(){
      const open=states[state]??index===effects.length-1;
      toggle.setAttribute('aria-expanded',String(effect.enabled&&open));
      body.hidden=!effect.enabled||!open;
      section.toggleAttribute('data-open',!body.hidden);
    }
    updateOpen();
    toggle.disabled=!effect.enabled;
    if(effects.length>1){
      const grip=localButton('',()=>{});
      grip.className='mask-effect-grip';grip.draggable=true;grip.innerHTML=workspaceIcons.grip;
      grip.setAttribute('aria-label','拖动排序 · '+label);grip.title='拖动排序 · '+label;
      grip.tabIndex=-1; // The adjacent Up/Down buttons retain keyboard access.
      grip.ondragstart=event=>{
        if(grip.disabled||busy||!event.dataTransfer){event.preventDefault();return;}
        event.stopPropagation();
        dragged=index;section.dataset.effectDragging='';
        event.dataTransfer.effectAllowed='move';
        event.dataTransfer.setData('application/x-arachne-mask-effect',idFor(effect,index));
      };
      grip.ondragend=()=>{dragged=null;clearDrop();delete section.dataset.effectDragging;};
      row.ondragover=event=>effectDrop(event,row,index);
      row.ondragleave=event=>{if(marker===row&&!row.contains(event.relatedTarget))clearDrop();};
      row.ondrop=event=>{
        const next=effectDrop(event,row,index);
        dragged=null;clearDrop();
        if(next)void run(()=>applyEffects(next));
      };
      row.append(grip);
    }
    row.append(toggle);
    const replaceEffect=patch=>({maskEffects:effects.map((item,i)=>i===index?{...item,...patch}:item)});
    const change=patch=>editTarget(replaceEffect(patch));
    const enabled=field('启用'+label,'checkbox',effect.enabled,enabled=>change({enabled}));
    enabled.classList.add('mask-effect-enabled');enabled.firstChild.remove();enabled.title='启用'+label;
    controls.append(enabled);
    function action(name,icon,handler,disabled=false){
      const control=button('',handler);control.className='mask-effect-action';
      control.innerHTML=workspaceIcons[icon];control.title=name;control.setAttribute('aria-label',name);control.disabled=disabled;controls.append(control);
    }
    for(const [delta,text,icon] of [[1,'上移','moveUp'],[-1,'下移','moveDown']]){
      action(text+label,icon,()=>{
        const next=effects.slice();
        [next[index],next[index+delta]]=[next[index+delta],next[index]];
        return applyEffects(next);
      },index+delta<0||index+delta>=effects.length);
    }
    action('复制'+label,'copy',()=>{
      const id=crypto.randomUUID(),next=effects.slice();
      next.splice(index+1,0,{...structuredClone(effect),id});
      states[key+id]=false;
      return applyEffects(next);
    },effects.length>=maskEffectLimit);
    action('删除'+label,'trash',()=>applyEffects(effects.filter((_,i)=>i!==index)));
    row.append(controls);
    const numeric=(key,name,options)=>liveField(name,'number',effect[key],value=>replaceEffect({[key]:value}),{...options,previewMask:true});
    appendMaskEffectParameters(body,effect,label,mode,sources,change,numeric,summary);
    section.append(row,body);stack.append(section);
  }
  if(effects.length){
    const order=field('手绘修正','select',l.maskStrokeOrder||'before',maskStrokeOrder=>editTarget({maskStrokeOrder}),
      {choices:[['before','在效果前'],['after','在效果后']]});
    order.classList.add('mask-stroke-order');
    order.title='在效果后应用笔触，可直接遮盖或恢复最终蒙版';
    stack.append(order);
  }
  return stack;
}
function propertyMapPicker({label,title,value,choices,icon,onChange}){
  const select=element('select');
  select.setAttribute('aria-label',label);select.title=title;
  for(const [id,name] of choices)select.append(new Option(name,id));
  select.value=value??'';
  const restore=()=>{select.value=value??'';syncSelectMenu(select);};
  select.onchange=()=>{
    if(busy){restore();return;}
    void run(async()=>onChange(select.value)).then(ok=>{if(!ok&&select.isConnected)restore();});
  };
  const host=element('span');host.className='property-map-host';host.append(select);
  enhanceSelectMenu(select,{menuClass:'property-map-menu',iconOnly:true,triggerIcon:icon});
  const wrapper=host.firstElementChild;
  wrapper.classList.add('property-map-picker');
  return wrapper;
}
function propertySlotCard({assetId=null,documentId=null,channelLabel='',picker=null,onClear=null}){
  const card=element('div');card.className='property-slot-card';
  const asset=assetId?doc.paint.assets[assetId]:null;
  const imageDoc=documentId?doc.paint.imageDocuments?.[documentId]:null;
  if(asset){
    const control=localButton('',()=>showAsset(assetId,control));
    control.className='property-image-slot';control.dataset.lockAction='view';
    control.setAttribute('aria-label','查看贴图 · '+asset.name);
    control.title=asset.name+'（'+asset.width+' × '+asset.height+'）· 点击查看大图';
    const thumbnail=element('img');thumbnail.className='property-slot-thumb';
    thumbnail.src=assetUrl(assetId);thumbnail.alt='';thumbnail.loading='lazy';
    const text=element('span');text.className='property-slot-info';
    text.append(element('strong',asset.name),element('small',asset.width+' × '+asset.height));
    control.append(thumbnail,text);card.append(control);
  }else if(imageDoc){
    const control=localButton('',()=>areaSystem?.openImage(documentId));
    control.className='property-image-slot property-doc-slot';control.dataset.lockAction='view';
    control.setAttribute('aria-label','编辑图像文档 · '+imageDoc.name);
    control.title=imageDoc.name+' · 图像文档，点击打开编辑';
    const badge=element('span');badge.className='property-slot-doc-thumb';badge.innerHTML=workspaceIcons.image;
    const text=element('span');text.className='property-slot-info';
    text.append(element('strong',imageDoc.name),element('small','图像文档 · 实时绑定'));
    control.append(badge,text);card.append(control);
  }
  const actions=element('div');actions.className='property-slot-actions';
  if(imageDoc&&areaSystem){
    const editBtn=localButton('',()=>areaSystem.openImage(documentId));
    editBtn.className='property-slot-action';editBtn.dataset.lockAction='view';
    editBtn.innerHTML=workspaceIcons.pen;editBtn.title='编辑图像文档';editBtn.setAttribute('aria-label','编辑图像文档');
    actions.append(editBtn);
  }
  if(picker)actions.append(picker);
  if(onClear){
    const clearBtn=button('',onClear);
    clearBtn.className='property-slot-action property-slot-clear';
    clearBtn.innerHTML=workspaceIcons.close;clearBtn.title='清除'+channelLabel+'贴图，恢复数值';
    clearBtn.setAttribute('aria-label','清除'+channelLabel+'贴图');
    actions.append(clearBtn);
  }
  if(actions.childElementCount)card.append(actions);
  return card;
}
function renderProperties(form=$('properties'),scope=null){
  form.dataset.materialProperties='';syncPropertySaving(form);
  if(!scope||form.contains(propertyDraft))clearPropertyDraft();
  const scoped=scope!==null,l=scoped?doc.paint.layers.find(item=>item.id===scope.layerId):layer();
  if(scoped&&(scope.projectId!==doc.id||scope.layerId!=null&&!l)){
    form.replaceChildren(element('p','固定的材质图层不可用'));return;
  }
  if(!l){
    const empty=element('div');empty.className='property-empty-state';
    const hasLayers=!!doc.paint.layers.length;
    empty.append(element('p',hasLayers?'当前未选中材质图层，可在上方点选一层或新建：':'还没有材质图层，新建一层即可调材质或手绘：'));
    const actions=element('div');actions.className='property-empty-actions';
    const makeBtn=(label,icon,handler)=>{
      const btn=localButton('',handler);
      btn.innerHTML=(workspaceIcons[icon]||'')+'<span>'+label+'</span>';
      btn.disabled=!canAddLayer();
      return btn;
    };
    actions.append(
      makeBtn('新建填充层','fillLayer',()=>void run(()=>addAndSelect(materialLayerOperation('fill')))),
      makeBtn('新建绘制层','brush',()=>void run(async()=>{
        const docId=doc.id,existing=new Set(doc.paint.layers.map(item=>item.id));
        const result=await addAndSelect(materialLayerOperation('paint'));
        const created=result.paint.layers.find(item=>!existing.has(item.id));
        await refresh();
        if(doc?.id===docId&&created?.id===selected){
          if(areaSystem)areaSystem.openMaterialPainting();
          else activateSurface('paint');
        }
      }))
    );
    if(hasLayers){
      const top=layerChildren(doc.paint.layers,null).at(-1)||doc.paint.layers.at(-1);
      const pick=localButton('选中顶层图层',()=>{if(top)selectMaterialLayerById(top.id,{});});
      pick.className='property-empty-secondary';
      actions.append(pick);
    }
    empty.append(actions);
    form.replaceChildren(empty);
    return;
  }
  const revision=doc.revision,projectId=doc.id;
  const checkTarget=()=>{
    if(!form.isConnected||doc?.id!==projectId||doc.revision!==revision||scope?.layerId!=null&&!doc.paint.layers.some(item=>item.id===scope.layerId))throw Error('属性目标或工程修订已变化，请重新编辑');
  };
  const commandTarget=scoped?operations=>{checkTarget();return api('/api/projects/'+projectId+'/paint/commands',{revision,operations});}:command;
  const editTarget=scoped?patch=>commandTarget([{op:'update',id:l.id,patch}]):edit;
  const liveField=(text,type,value,makePatch,options)=>livePropertyField(text,type,value,makePatch,options,l||null);
  const showActions=()=>{
    const section=propertySection(form,'actions','图层操作',{open:false});
    appendLayerFolderPicker(section,[l],commandTarget);
    section.append(layerActions(l,{issue:commandTarget,add:scoped?(...operations)=>{checkTarget();return addAndSelect(...operations);}:addAndSelect}));
  };
  const ensureSelected=()=>{if(scoped&&l&&(selected!==l.id||selection.size!==1)){setSelection([l.id]);render();}};
  const values=effectiveValues(l.values||doc.paint.base);
  const choices=Object.values(doc.paint.assets).filter(asset=>!isSelectionAsset(asset)).map(a=>[a.id,a.name]);
  form.replaceChildren();
  if(!scoped&&selection.size>1){
    propertyHeading(form,{name:'已选 '+selection.size+' 个图层',type:'多选'});
    const actions=element('div');actions.className='bar';
    for(const visible of [true,false]){
      actions.append(button(visible?'显示所选':'隐藏所选',()=>command([...selection].map(id=>({op:'update',id,patch:{visible}})))));
    }
    const group=button('收进新文件夹',groupSelection),duplicate=button('复制所选',duplicateSelection);
    const items=doc.paint.layers.filter(item=>selection.has(item.id));
    group.disabled=items.some(lockOwner);
    duplicate.disabled=items.some(item=>{const owner=lockOwner(item);return !!owner&&owner!==item;});
    actions.append(group,duplicate);
    const section=propertySection(form,'selection','图层操作');
    appendLayerFolderPicker(section,items,commandTarget);
    section.append(actions);return;
  }
  const maskTarget=(scoped?scope.target:paintTarget)==='mask'&&!!l;
  const focusedEffectId=maskTarget?(scoped?scope.effectId:(activeMaskEffect?.layerId===l.id?activeMaskEffect.effectId:null)):null;
  const maskEffectsList=l.maskEffects||[];
  const focusedEffectIndex=focusedEffectId?maskEffectsList.findIndex((effect,i)=>(effect.id||'legacy-'+i)===focusedEffectId):-1;
  if(maskTarget&&focusedEffectIndex>=0){
    const effect=maskEffectsList[focusedEffectIndex];
    const label=maskEffectLabels[effect.kind]||effect.kind;
    const mode=effect.blend||'replace';
    const sources=paintAnchorSources(doc.paint.layers,l).reverse();
    propertyHeading(form,{name:label,type:l.name+' · 蒙版效果',icon:maskEffectIcon(effect.kind),scope:undefined});
    const nav=element('div');nav.className='property-effect-bar';
    const back=localButton('',()=>{
      activeMaskEffect=null;
      render();areaSystem?.materialSelectionChanged();
    });
    back.className='property-effect-back';back.dataset.lockAction='view';
    back.innerHTML=workspaceIcons.return+'<span>返回蒙版</span>';
    back.title='返回查看完整蒙版设置';
    const replaceEffect=patch=>({maskEffects:maskEffectsList.map((item,i)=>i===focusedEffectIndex?{...item,...patch}:item)});
    const change=patch=>editTarget(replaceEffect(patch));
    const applyEffects=next=>editTarget({maskEffects:next});
    const enabledToggle=field('启用','checkbox',effect.enabled,enabled=>change({enabled}));
    enabledToggle.classList.add('property-effect-enabled');
    const ops=element('div');ops.className='property-effect-ops';
    const opBtn=(name,icon,handler,disabled=false)=>{
      const control=button('',handler);control.className='mask-effect-action';
      control.innerHTML=workspaceIcons[icon];control.title=name;control.setAttribute('aria-label',name);control.disabled=disabled;ops.append(control);
    };
    for(const [delta,text,icon] of [[1,'上移','moveUp'],[-1,'下移','moveDown']]){
      opBtn(text+label,icon,()=>{
        const next=maskEffectsList.slice();
        [next[focusedEffectIndex],next[focusedEffectIndex+delta]]=[next[focusedEffectIndex+delta],next[focusedEffectIndex]];
        return applyEffects(next);
      },focusedEffectIndex+delta<0||focusedEffectIndex+delta>=maskEffectsList.length);
    }
    opBtn('复制'+label,'copy',()=>{
      const id=crypto.randomUUID(),next=maskEffectsList.slice();
      next.splice(focusedEffectIndex+1,0,{...structuredClone(effect),id});
      activeMaskEffect={layerId:l.id,effectId:id};
      return applyEffects(next);
    },maskEffectsList.length>=maskEffectLimit);
    opBtn('删除'+label,'trash',()=>{
      activeMaskEffect=null;
      return applyEffects(maskEffectsList.filter((_,i)=>i!==focusedEffectIndex));
    });
    nav.append(back,enabledToggle,ops);
    form.append(nav);
    const section=propertySection(form,'focused-effect',label+'参数',{open:true});
    const numeric=(key,name,options)=>liveField(name,'number',effect[key],value=>replaceEffect({[key]:value}),{...options,previewMask:true});
    appendMaskEffectParameters(section,effect,label,mode,sources,change,numeric);
    renderPropertyLock(form,l||null,scoped?1:selection.size);
    return;
  }
  propertyHeading(form,{name:l.name,
    type:maskTarget?'蒙版':({fill:'填充',paint:'绘制',decal:'投影',group:'文件夹'}[l?.kind]||'填充'),
    icon:maskTarget?'mask':({paint:'brush',decal:'image',group:'fillLayer'}[l?.kind]||'fillLayer'),
    scope:undefined});
  function addMaskProperties(){
    const mask=propertySection(form,maskTarget?'mask-edit':'mask','蒙版',{open:maskTarget,hint:hasLayerMask(l)?'已添加':undefined});
    if(l.mask&&doc.paint.assets[l.mask]){
      const maskRow=element('div');maskRow.className='property-channel-slot-row property-mask-slot-row';
      const head=element('div');head.className='property-channel-head';head.title='灰度蒙版 · 线性';
      head.append(element('span','灰度蒙版'),element('small','线性'));
      const picker=propertyMapPicker({
        label:'灰度蒙版',title:'更换灰度蒙版贴图',value:l.mask,choices:[['','无'],...choices],
        icon:workspaceIcons.chevron,onChange:value=>editTarget({mask:value||null})
      });
      maskRow.append(head,propertySlotCard({assetId:l.mask,channelLabel:'灰度蒙版',picker,onClear:()=>editTarget({mask:null})}));
      mask.append(maskRow);
    }else mask.append(field('灰度蒙版','select',l.mask,mask=>editTarget({mask:mask||null}),{choices:[['','无'],...choices]}));
    if(!l.mask)mask.append(field('蒙版底色','select',String(l.maskBase??1),value=>editTarget({maskBase:Number(value)}),
      {choices:[['1','白色 · 显示'],['0','黑色 · 遮盖']]}));
    if(hasLayerMask(l))mask.append(field('使用蒙版','checkbox',l.maskEnabled!==false,maskEnabled=>editTarget({maskEnabled})));
    mask.append(localButton('网格贴图…',()=>{if(!busy)meshMaps.open(l);}));
    mask.append(button('编辑图片蒙版…',()=>maskEditor.open(maskOptions(l))));
    mask.append(localButton(areaSystem?'在三维视口中绘制蒙版':workArea==='drawing'?'在画布上绘制蒙版':'在模型上绘制蒙版',()=>{
      ensureSelected();
      if(areaSystem)void selectMaskTarget(l);
      else if(!busy&&!maskEditor.isOpen())activateSurface('mask');
    }));
    mask.append(renderMaskEffects(form,l,editTarget,liveField));
  }
  if(l?.kind==='group'){
    if(!maskTarget){
      const general=propertySection(form,'folder','文件夹设置');
      const visibility=field('显示文件夹','checkbox',l.visible,visible=>editTarget({visible}));
      visibility.dataset.lockAction='visibility';
      general.append(field('名称','text',l.name,name=>editTarget({name})),visibility,
        liveField('文件夹不透明度','number',l.opacity??1,opacity=>({opacity}),{min:0,max:1}));
    }
    addMaskProperties();
    showActions();
    renderPropertyLock(form,l||null,scoped?1:selection.size);
    return;
  }
  if(l){
    const general=propertySection(form,'layer','图层设置',{open:false});
    if(l.kind==='paint')general.append(field('发布涂装锚点','checkbox',!!l.anchorPoint,anchorPoint=>editTarget({anchorPoint})));
    general.append(field('颜色混合','select',layerChannelBlend(l,'color'),blend=>editTarget({blend}),
      {choices:channelBlendChoices('color')}));
    const visibility=field('可见','checkbox',l.visible,visible=>editTarget({visible}));
    visibility.dataset.lockAction='visibility';
    general.append(field('名称','text',l.name,name=>editTarget({name})),visibility,
      liveField('整层不透明度','number',l.opacity,opacity=>({opacity}),{min:0,max:1}));
  }
  if(!maskTarget&&l.kind==='fill'){
    const tiling=l.tiling||{repeat:1,rotation:0,offsetX:0,offsetY:0};
    const projection=l.fillProjection||{mode:'uv',scale:1,rotation:[0,0,0],blend:.5};
    const tri=projection.mode==='triplanar';
    const group=propertySection(form,'uv','填充投影',{open:tri||!!l.tiling||!!l.materialId||!!Object.keys(l.maps||{}).length});
    group.append(field('投影方式','select',projection.mode,mode=>editTarget({fillProjection:{...projection,mode}}),
      {choices:[['uv','UV'],['triplanar','三平面']]}));
    if(tri){
      group.append(liveField('投影缩放','number',projection.scale,scale=>({fillProjection:{...projection,scale}}),
        {min:.03125,max:20,dragSpeed:.01}));
      for(const [i,axis] of ['X','Y','Z'].entries()){
        group.append(liveField('旋转 '+axis+' (°)','number',projection.rotation[i],angle=>({
          fillProjection:{...projection,rotation:projection.rotation.map((v,j)=>i===j?angle:v)}
        }),{min:-360,max:360,dragSpeed:.5}));
      }
      group.append(liveField('轴向混合','number',projection.blend,blend=>({fillProjection:{...projection,blend}}),{min:0,max:1,dragSpeed:.01}));
    }else group.append(field('重复平铺','checkbox',!!l.tiling,enabled=>editTarget({tiling:enabled?tiling:null})));
    if(!tri&&l.tiling){
      const separate=tiling.repeatY!==undefined;
      group.append(field('独立控制 X / Y','checkbox',separate,enabled=>{
        const {repeatY,...common}=tiling;
        return editTarget({tiling:enabled?{...common,repeatY:tiling.repeat}:common});
      }));
      for(const [key,label,min,max,speed] of [
        ['repeat',separate?'横向重复':'重复次数',.05,32,.035],
        ...(separate?[['repeatY','纵向重复',.05,32,.035]]:[]),
        ['rotation','旋转角度',-360,360,.5],['offsetX','横向偏移',-1,1,.008],['offsetY','纵向偏移',-1,1,.008]
      ])group.append(liveField(label,'number',tiling[key],value=>({tiling:{...tiling,[key]:value}}),{min,max,dragSpeed:speed}));
    }
  }
  const material=maskTarget?null:propertySection(form,'material','材质');
  const channels=element('div');channels.className='property-channel-switches';channels.setAttribute('role','group');channels.setAttribute('aria-label','材质通道');
  material?.append(channels);
  if(!maskTarget&&l?.kind==='fill'){
    const source=element('div');source.className='property-material-source';material.append(source);
    source.append(field('引用材质','select',l.materialId||'',async materialId=>{await editTarget({materialId:materialId||null});if(materialId)libraryUI.select('materials',materialId);},
      {choices:[['','独立材质值'],...Object.entries(doc.paint.materials||{}).map(([id,m])=>[id,m.name])]}));
    if(l.materialId){
      const linkedMat=doc.paint.materials?.[l.materialId];
      const card=element('div');card.className='property-slot-card property-linked-card';
      const openBtn=localButton('',()=>libraryUI.select('materials',l.materialId));
      openBtn.className='property-image-slot property-doc-slot';openBtn.dataset.lockAction='view';
      openBtn.title='在节点编辑器中查看或编辑此引用材质';
      const badge=element('span');badge.className='property-slot-doc-thumb';badge.innerHTML=workspaceIcons.material;
      const text=element('span');text.className='property-slot-info';
      text.append(element('strong',linkedMat?.name||'已引用材质'),element('small','材质库引用 · 点击编辑节点'));
      openBtn.append(badge,text);
      const actions=element('div');actions.className='property-slot-actions';
      const editBtn=localButton('',()=>libraryUI.select('materials',l.materialId));
      editBtn.className='property-slot-action';editBtn.dataset.lockAction='view';
      editBtn.innerHTML=workspaceIcons.pen;editBtn.title='编辑材质节点';editBtn.setAttribute('aria-label','编辑材质节点');
      const detachBtn=button('',()=>editTarget({materialId:null}));
      detachBtn.className='property-slot-action property-slot-clear';
      detachBtn.innerHTML=workspaceIcons.close;detachBtn.title='断开引用，恢复独立材质值';detachBtn.setAttribute('aria-label','断开引用材质');
      actions.append(editBtn,detachBtn);
      card.append(openBtn,actions);
      source.append(card);
    }
  }
  for(const key of paintChannels){
    if(!material)break;
    const enabled=l.channels[key]===true;
    const toggle=field('启用'+names[key],'checkbox',enabled,value=>editTarget({channels:{...l.channels,[key]:value}}));
    const pill=propertyChannelSwitch(toggle,names[key]);
    pill.title=names[key]+' · Alt 点击独选此通道';
    pill.addEventListener('click',event=>{
      if(!event.altKey)return;
      event.preventDefault();event.stopPropagation();
      if(busy||lockOwner(l))return;
      const alreadySolo=paintChannels.every(k=>!!l.channels[k]===(k===key));
      const standard=new Set(['color','metallic','roughness','normal','height']);
      const next=Object.fromEntries(paintChannels.map(k=>[k,alreadySolo?standard.has(k):k===key]));
      void run(()=>editTarget({channels:next}),null,{lightweight:true});
    },true);
    channels.append(pill);
    if(!enabled||l?.materialId)continue;
    const section=element('fieldset');section.className='property-channel';section.dataset.channel=key;
    const spaceFull=channelSpecs[key].srgb?'sRGB':key==='normal'?'OpenGL 切线空间':'线性';
    const spaceShort=channelSpecs[key].srgb?'sRGB':key==='normal'?'切线':'线性';
    section.append(element('legend',names[key]));
    const canAssignMap=l&&!l.materialId&&l.kind!=='paint'&&(key!=='color'||l.kind==='fill');
    const mapAssetId=l?.maps?.[key]||(key==='color'&&l?.kind==='decal'?l.image:null);
    const mapDocId=l?.documentMaps?.[key]||null;
    const hasAssignedSlot=!!(mapAssetId&&doc.paint.assets[mapAssetId])||!!(mapDocId&&doc.paint.imageDocuments?.[mapDocId]);
    const mapChoices=canAssignMap?[['','使用数值'],...choices,...(l.kind==='fill'?Object.entries(doc.paint.imageDocuments??{}).map(([id,d])=>['document:'+id,'图像文档 · '+d.name]):[])]:null;
    const applyMapValue=asset=>{
      const maps={...l.maps},documentMaps={...l.documentMaps};delete maps[key];delete documentMaps[key];
      if(asset.startsWith('document:'))documentMaps[key]=asset.slice(9);else if(asset)maps[key]=asset;
      return editTarget({maps,...(l.kind==='fill'?{documentMaps}:{})});
    };
    if(hasAssignedSlot){
      const row=element('div');row.className='property-channel-slot-row';
      const head=element('div');head.className='property-channel-head';head.title=names[key]+' · '+spaceFull;
      head.append(element('span',names[key]),element('small',spaceShort));
      const currentMapVal=mapDocId?'document:'+mapDocId:l?.maps?.[key]||'';
      const picker=canAssignMap?propertyMapPicker({
        label:names[key]+'贴图',title:'更换'+names[key]+'贴图或图像文档',value:currentMapVal,
        choices:mapChoices,icon:workspaceIcons.chevron,onChange:applyMapValue
      }):null;
      const canClear=canAssignMap&&!(key==='color'&&l?.kind==='decal');
      row.append(head,propertySlotCard({
        assetId:mapDocId?null:mapAssetId,
        documentId:mapDocId,
        channelLabel:names[key],
        picker,
        onClear:canClear?()=>applyMapValue(''):null
      }));
      section.append(row);
    }else{
      const type=channelSpecs[key].type==='color'?'color':'number',range={min:0,max:1};
      const patch=value=>({values:{...values,[key]:value}});
      let control;
      if(l?.kind==='paint'&&key==='color'&&(workArea==='drawing'||areaSystem)){
        control=field('前景色',type,paintColors.pair('paint').foreground,
          value=>changePaintColors(()=>paintColors.set('paint','foreground',value),'paint'),range);
        control.querySelector('input').dataset.paintForeground='true';
      }else control=l?.kind==='paint'
        ?field(names[key],type,values[key],value=>editTarget(patch(value)),range)
        :liveField(names[key],type,values[key],patch,range);
      if(control.matches('label:has(input[type=color])'))propertyColorValue(control);
      control.classList.add('property-channel-value');
      const caption=control.querySelector(':scope>span:first-child:not(.workspace-range-field)');
      if(caption)caption.title=names[key]+' · '+spaceFull;
      if(canAssignMap){
        const uniformRow=element('div');uniformRow.className='property-channel-uniform';
        const picker=propertyMapPicker({
          label:names[key]+'贴图',title:'指定'+names[key]+'贴图或图像文档',value:'',
          choices:mapChoices,icon:workspaceIcons.image,onChange:applyMapValue
        });
        uniformRow.append(control,picker);
        section.append(uniformRow);
      }else section.append(control);
    }
    material.append(section);
  }
  if(material&&l?.materialId&&Object.keys(doc.paint.imageDocuments??{}).length){
    const bound=Object.keys(l.documentMaps??{}).length;
    const drawings=propertySection(form,'linked-drawings','绘制贴图',{open:bound>0});
    const docs=Object.entries(doc.paint.imageDocuments).map(([id,image])=>[id,image.name]);
    for(const key of paintChannels){
      if(!l.channels[key])continue;
      const documentId=l.documentMaps?.[key]||'';
      drawings.append(field(names[key],'select',documentId,id=>{
        const documentMaps={...l.documentMaps};
        if(id)documentMaps[key]=id;else delete documentMaps[key];
        return editTarget({documentMaps});
      },{choices:[['','沿用库材质'],...docs]}));
      if(documentId)drawings.append(localButton('编辑'+names[key]+'贴图',()=>areaSystem.openImage(documentId)));
    }
  }
  if(!maskTarget&&(areaSystem||workArea==='material')&&l.kind==='paint')material.append(localButton('在三维视口中绘制',()=>{
    ensureSelected();
    if(areaSystem){areaSystem.openMaterialPainting();return;}else if(!selectWorkArea('drawing'))return;
    activateSurface('paint');
  }));
  if(!maskTarget&&l.kind==='decal'){
    const projection=propertySection(form,'projection',l.space==='uv'?'图像变换':'投影');
    if(l.text)projection.append(localButton('编辑文字…',()=>editTextLayer(l)));
    else projection.append(field(l.space==='uv'?'画布图片':'贴花 PNG','select',l.image,image=>editTarget({image}),{choices}));
    if(l.projector){
      if(!projectionIsCurrent(doc,l))projection.append(element('small','贴花已随模型保留；重新放置可调整位置。'));
      for(const [key,label,min,max] of [['size','投影尺寸',.02,40],['depth','前后深度',.005,15],['rotation','旋转角度',-36000,36000]])
        projection.append(liveField(label,'number',l.projector[key],value=>({projector:{...l.projector,[key]:value}}),
          {min,max,dragSpeed:key==='rotation'?.5:undefined}));
      for(const [index,axis] of ['X','Y','Z'].entries())
        projection.append(liveField('位置 '+axis,'number',Number(l.projector.center[index].toFixed(5)),value=>{
          const center=l.projector.center.slice();center[index]=value;
          return {projector:{...l.projector,center}};
        },{min:-1000,max:1000,dragSpeed:.02}));
      if(areaSystem||workArea==='material')projection.append(localButton('在模型上重新放置',()=>{
        ensureSelected();
        if(areaSystem){areaSystem.reproject(l.id);return;}
        replaceProjection={projectId:doc.id,revision:doc.revision,layerId:l.id};
        activateSurface('place');$('status').textContent='在模型上点击新的贴花落点，Esc 取消';
      }));
      if(areaSystem||workArea==='material')projection.append(button('投影对齐当前视角',()=>{
        if(areaSystem?!areaSystem.deliveryViewport():!viewportReady())throw Error('请先打开三维视图');
        const {normal,up}=deliveryViewport().viewFrame();
        return editTarget({projector:{...l.projector,normal,up}});
      }));
    }else for(const [key,range] of Object.entries({
      x:{min:0,max:1},y:{min:0,max:1},scale:{min:.01,max:4},rotation:{dragSpeed:.5}
    })){
      const label=l.space==='uv'?{x:'画布位置 X',y:'画布位置 Y',scale:'图片缩放',rotation:'旋转角度'}[key]:names[key];
      projection.append(liveField(label,'number',l[key],value=>({[key]:value}),range));
    }
  }
  addMaskProperties();
  showActions();
  renderPropertyLock(form,l||null,scoped?1:selection.size);
}
function renderPropertyLock(form=$('properties'),active=layer(),count=selection.size){
  const owner=lockOwner(active);
  if(!owner||count!==1)return;
  const note=element('small',owner===active?'图层已锁定':'由「'+owner.name+'」锁定');
  note.className='property-lock-note';
  form.firstElementChild.after(note);
  for(const control of form.querySelectorAll('button,input,select,textarea')){
    const action=control.closest('[data-lock-action]')?.dataset.lockAction;
    if(!['view','visibility'].includes(action)&&(action!=='duplicate'||owner!==active))control.disabled=true;
  }
}
function appendLayerFolderPicker(section,items,issue){
  const layers=doc.paint.layers,parent=layerParent(items[0]),ids=items.map(item=>item.id);
  if(items.some(item=>layerParent(item)!==parent||lockOwner(item)))return;
  const choices=[['','顶层']],byId=new Map(layers.map(item=>[item.id,item])),paths=new Map();
  for(const folder of layers.filter(item=>item.kind==='group')){
    const prefix=paths.get(layerParent(folder));
    const path=prefix?prefix+' / '+folder.name:folder.name;
    paths.set(folder.id,path);
    if(folder.id===parent||materialLayerDrop(layers,ids,folder.id,'inside'))choices.push([folder.id,path]);
  }
  if(choices.length===1)return;
  section.append(field('所属文件夹','select',parent||'',async value=>{
    const op=value?materialLayerDrop(layers,ids,value,'inside'):{op:'arrange',ids,parentId:null,placement:'above'};
    if(!op||value===(parent||''))return;
    await issue([op]);
    let expanded=false;
    for(let folder=byId.get(value);folder;folder=byId.get(layerParent(folder))){
      if(collapsedFolders.delete(folder.id))expanded=true;
    }
    if(expanded){saveCollapsedFolders();renderLayers();}
  },{choices}));
}
function layerActions(l,{issue=command,add=addAndSelect}={}){
  const siblings=layerChildren(doc.paint.layers,layerParent(l)),index=siblings.indexOf(l),bar=element('div');
  bar.className='bar';
  for(const [label,delta] of [['上移',1],['下移',-1]]){
    const neighbor=siblings[index+delta];
    const move=button(label,()=>issue([{op:'arrange',id:l.id,parentId:layerParent(l),
      anchorId:neighbor.id,placement:delta>0?'above':'below'}]));
    move.disabled=!neighbor;bar.append(move);
  }
  if(layerParent(l)){
    const parent=doc.paint.layers.find(item=>item.id===layerParent(l));
    bar.append(button('移出文件夹',()=>issue([{op:'arrange',id:l.id,parentId:layerParent(parent),
      anchorId:parent.id,placement:'above'}])));
  }
  bar.append(button('收进新文件夹',()=>add({op:'group',id:l.id})));
  const duplicate=button(l.kind==='group'?'复制文件夹':'复制层',()=>add({op:'duplicate',id:l.id}));
  duplicate.dataset.lockAction='duplicate';
  bar.append(duplicate);
  bar.append(button(l.kind==='group'?'解散文件夹':'删除层',()=>issue([{op:'remove',id:l.id}])));
  return bar;
}
const isPreview=j=>['paint-preview','paint-draft'].includes(j.type);
const previews=()=>jobs.filter(j=>isPreview(j)&&j.status==='completed')
  .sort((a,b)=>b.revision-a.revision||Number(a.type==='paint-draft')-Number(b.type==='paint-draft'));
const current=()=>previews().find(j=>j.revision===doc.revision&&j.type==='paint-preview'&&
  Object.keys(doc.paint.textureSets??{}).every(name=>Object.hasOwn(j.textureSetBakes??{},name)));
const previewLabel=j=>j.type==='paint-draft'?'1K 试算':'4K 预览';
async function renderTexture(){
  const j=previews()[0],mode=$('source').value,channel=$('channel').value;
  $('uv-guide-toggle').hidden=mode!=='live';
  $('uv-guide').hidden=mode!=='live'||!showUVGuide||channel==='coverage';
  if(mode==='live'){
    textureKey='';
    $('texture').hidden=true;$('live-uv').hidden=false;$('uv-unavailable').hidden=true;
    $('uv-wipe-control').hidden=$('uv-wipe-overlay').hidden=true;
    $('uv-version').textContent=inspectMask?'表面蒙版 · '+layer()?.name:
      isolatedLayerId?'独显 · '+doc.paint.layers.find(item=>item.id===isolatedLayerId)?.name:
      channel==='coverage'?'红色保护 · 黄色共享 UV · 青色写入':'实时 UV · '+names[channel];
    $('inspect-channel').disabled=inspectMask;
    $('inspect-channel').setAttribute('aria-pressed',String(inspectChannel&&!inspectMask));
    liveView.refresh();
    return;
  }
  $('live-uv').hidden=true;
  liveView.clear();
  const original='/api/projects/'+doc.id+'/viewport/base';
  const url=mode==='original'?original:j?.colorUrl||original;
  const materialUrls=mode==='preview'?j?.materialUrls:null;
  const inspectionUrl=channel==='color'?url:channel==='coverage'?(mode==='preview'?j?.coverageUrl:null):materialUrls?.[channel];
  const reference=previews().find(job=>job.id===$('compare-preview').value);
  const uvUrl=reference?(channel==='color'?reference.colorUrl:channel==='coverage'?reference.coverageUrl:reference.materialUrls?.[channel]):inspectionUrl;
  $('texture').hidden=!uvUrl;
  $('uv-unavailable').hidden=!!uvUrl;
  if(uvUrl&&$('texture').getAttribute('src')!==uvUrl)$('texture').src=uvUrl;
  const wiping=!!(reference&&uvUrl&&inspectionUrl);
  $('uv-wipe-control').hidden=!wiping;
  $('uv-wipe-overlay').hidden=!wiping;
  if(wiping&&$('uv-wipe-texture').getAttribute('src')!==inspectionUrl)$('uv-wipe-texture').src=inspectionUrl;
  $('uv-version').textContent=reference?`对照 · ${previewLabel(reference)} r${reference.revision}${wiping?' / 当前':''}`:
    mode==='original'?'原贴图':j?`${previewLabel(j)} r${j.revision}`:'原贴图';
  $('inspect-channel').disabled=!inspectionUrl;
  const solo=inspectChannel&&!!inspectionUrl;
  $('inspect-channel').setAttribute('aria-pressed',String(solo));
  const displayUrl=solo?inspectionUrl:doc.source.format==='glb'&&(mode==='original'||!j)?null:url;
  const displayMaps=solo?null:materialUrls;
  const key=JSON.stringify([displayUrl,displayMaps,solo]);
  if(key===textureKey||$('viewport').hidden||!viewportReady())return;
  textureKey=key;
  await viewport.setTextureSource({textureUrl:displayUrl,materialUrls:displayMaps,
    activeChannels:mode==='preview'?j?.paintReport?.activeChannels:undefined,
    textureRevision:mode==='preview'?(j?.revision??null):null,
    textureLabel:solo?'通道检查 · '+(names[channel]||'写入诊断'):'PBR 涂装'});
  if(textureKey===key)viewport.setUnlit(solo);
}
function syncLayerSelection(){
  const maskId=paintTarget==='mask'?selected:null;
  for(const row of $('layers').querySelectorAll('.layer-row')){
    const {layerId}=row.dataset;
    row.toggleAttribute('data-active-layer',layerId===selected);
    row.querySelector('.layer-select').setAttribute('aria-pressed',String(selection.has(layerId)));
    row.querySelector('.layer-thumb')?.toggleAttribute('data-active',selection.size===1&&selected===layerId&&paintTarget==='material');
    row.toggleAttribute('data-isolated-layer',layerId===isolatedLayerId);
    if(isolatedLayerId){
      const item=doc.paint.layers.find(layer=>layer.id===layerId);
      row.toggleAttribute('data-isolated-away',layerId!==isolatedLayerId&&!isLayerUnder(item,isolatedLayerId));
    }else row.removeAttribute('data-isolated-away');
    const mask=row.querySelector('.layer-mask[aria-pressed]');
    if(mask)mask.setAttribute('aria-pressed',String(maskId===layerId));
  }
  for(const sub of $('layers').querySelectorAll('.layer-effect-row')){
    const active=paintTarget==='mask'&&selected===sub.dataset.effectLayerId&&
      activeMaskEffect?.layerId===selected&&activeMaskEffect?.effectId===sub.dataset.effectId;
    sub.toggleAttribute('data-active-effect',active);
    sub.querySelector('.layer-effect-select')?.setAttribute('aria-pressed',String(active));
  }
  $('exit-layer-isolation').hidden=!isolatedLayerId;
  maskThumbnails.sync();
}
function openEffectSection(layerId,effectId){
  if(!doc||!effectId)return;
  const key='effect:'+doc.id+':'+layerId+':'+effectId;
  for(const form of document.querySelectorAll('#properties,.editor-properties[data-material-properties]')){
    form.propertySections??={};
    form.propertySections[key]=true;
    form.propertySections['mask-edit']=true;
  }
}
async function focusMaskEffect(item,effectId){
  if(!item||!effectId)return;
  openEffectSection(item.id,effectId);
  const ok=await selectMaskTarget(item,{preserveEffect:effectId});
  if(!ok)return;
  requestAnimationFrame(()=>{
    const selector='.mask-effect[data-effect-id="'+CSS.escape(effectId)+'"]';
    document.querySelector('.editor-properties[data-material-properties] '+selector+' , #properties '+selector)
      ?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
}
async function selectMaskTarget(item,{altKey=false,mode='mask',maskBase=undefined,preserveEffect=null}={}){
  if(!item||busy||workArea==='modeling'&&!areaSystem||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
  const hadMask=hasLayerMask(item);
  if(!hadMask){
    if(lockOwner(item))return;
    const base=maskBase!==undefined?maskBase:(altKey?0:(item.maskBase??1));
    if(!await run(()=>command([{op:'update',id:item.id,patch:{maskEnabled:true,maskBase:base}}])))return;
    item=doc.paint.layers.find(layer=>layer.id===item.id);if(!item)return;
  }
  const shouldInspect=hadMask&&altKey;
  const wasInspected=inspectedMask()?.id===item.id;
  isolatedLayerId=null;setSelection([item.id]);paintTarget='mask';
  activeMaskEffect=preserveEffect?{layerId:item.id,effectId:preserveEffect}:null;
  $('brush-erase').checked=false;
  inspectMask=shouldInspect&&!wasInspected;activateSurface(mode);render();areaSystem?.materialSelectionChanged();areaSystem?.maskTarget({openViewport:!shouldInspect,mode});
  if(!areaSystem&&workArea==='drawing')$('uv-view').focus({preventScroll:true});
  return true;
}
const smartMaskPresets=[
  {id:'edgeChipping',label:'边缘掉漆',title:'凸边磨损 + 色阶锐化',build:()=>[
    {...newMaskEffect('edgeWear'),id:crypto.randomUUID(),edge:'convex',angle:22,width:2.5,softness:.45,blend:'replace'},
    {...newMaskEffect('levels'),id:crypto.randomUUID(),black:.2,white:.78,gamma:1}
  ]},
  {id:'cavityDirt',label:'缝隙积垢',title:'凹边积垢 + 表面噪声打散',build:()=>[
    {...newMaskEffect('edgeWear'),id:crypto.randomUUID(),edge:'concave',angle:18,width:4.5,softness:.7,blend:'replace'},
    {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:42,threshold:.42,softness:.4,blend:'multiply',opacity:.85}
  ]},
  {id:'topDust',label:'顶部积灰',title:'朝上表面 + 表面噪声',build:()=>[
    {...newMaskEffect('facing'),id:crypto.randomUUID(),axis:'z',center:.62,feather:.28,blend:'replace'},
    {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:32,threshold:.45,softness:.45,blend:'multiply',opacity:.75}
  ]},
  {id:'bottomGrime',label:'底部泥渍',title:'底部渐变 + 表面噪声',build:()=>[
    {...newMaskEffect('height'),id:crypto.randomUUID(),axis:'-z',center:.32,feather:.28,blend:'replace'},
    {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:28,threshold:.44,softness:.4,blend:'multiply',opacity:.85}
  ]},
  {id:'surfaceMottle',label:'表面斑驳',title:'表面噪声 + 色阶对比',build:()=>[
    {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:24,threshold:.48,softness:.35,blend:'replace'},
    {...newMaskEffect('levels'),id:crypto.randomUUID(),black:.24,white:.76,gamma:1}
  ]}
];
function availableCopiedMask(target){
  if(!copiedMaskSource||copiedMaskSource.projectId!==doc?.id||!target||copiedMaskSource.layerId===target.id)return null;
  const source=doc.paint.layers.find(l=>l.id===copiedMaskSource.layerId);
  return source&&hasLayerMask(source)?source:null;
}
function copyLayerMask(item){
  if(!doc||!item||!hasLayerMask(item))return;
  copiedMaskSource={projectId:doc.id,layerId:item.id,name:item.name};
  $('status').textContent='已复制「'+item.name+'」的蒙版';
}
async function pasteLayerMask(item,origin){
  const source=availableCopiedMask(item);
  if(!source||!item||lockOwner(item))return;
  if(await run(()=>command([{op:'transferMask',id:item.id,sourceId:source.id,copy:true}]))&&(!origin||doc?.id===origin.id)){
    collapsedMaskEffects.delete(item.id);
    const current=doc.paint.layers.find(l=>l.id===item.id);
    if(current)await selectMaskTarget(current);
  }
}
async function applySmartMaskPreset(item,preset,origin){
  if(!item||lockOwner(item))return;
  const effects=preset.build();
  const patch={maskEnabled:true,maskBase:0,mask:null,maskEffects:effects};
  const ops=hasLayerMask(item)?[{op:'removeMask',id:item.id},{op:'update',id:item.id,patch}]:[{op:'update',id:item.id,patch}];
  if(await run(()=>command(ops))&&(!origin||doc?.id===origin.id)){
    collapsedMaskEffects.delete(item.id);
    const current=doc.paint.layers.find(l=>l.id===item.id);
    if(current)await focusMaskEffect(current,effects[0].id);
  }
}
function smartMaskMenuItems(item,editable,guard,origin){
  return smartMaskPresets.map(preset=>({
    label:preset.label,
    icon:'wand',
    title:preset.title,
    enabled:editable,
    run:guard(()=>applySmartMaskPreset(item,preset,origin))
  }));
}
const materialMaskMenu=createContextActions('蒙版操作',error=>void run(()=>{throw error;}));
materialMaskMenu.bindTrigger($('add-layer-mask'));
$('add-layer-mask').onclick=event=>{
  const item=selection.size===1?layer():null;
  if(!doc||!item||busy||lockOwner(item)||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
  if(event.altKey){void selectMaskTarget(item,{maskBase:0});return;}
  const origin={id:doc.id,revision:doc.revision};
  const guard=action=>()=>{if(doc?.id!==origin.id||doc.revision!==origin.revision||busy)throw Error('工程已更新，请重新打开蒙版菜单');return action();};
  const edit=(label,icon,action,enabled=true)=>({label,icon,enabled,run:guard(()=>run(action))});
  const act=(label,icon,action,enabled=true)=>({label,icon,enabled,run:guard(action)});
  const hasMask=hasLayerMask(item);
  const copied=availableCopiedMask(item);
  const addMaskWith=value=>async()=>{
    if(await run(()=>command([{op:'update',id:item.id,patch:{maskEnabled:true,maskBase:value}}]))&&doc?.id===origin.id){
      const current=doc.paint.layers.find(l=>l.id===item.id);
      if(current)await selectMaskTarget(current);
    }
  };
  const smartSub={label:'智能蒙版预设',icon:'wand',enabled:true,children:smartMaskMenuItems(item,true,guard,origin)};
  const actions=hasMask?[
    act('编辑蒙版','mask',()=>selectMaskTarget(item)),
    act('反相蒙版','maskInvert',()=>invertLayerMask(item,origin)),
    act('清空为黑色蒙版','maskClear',()=>clearLayerMask(item,0)),
    act('清空为白色蒙版','maskClear',()=>clearLayerMask(item,1)),
    edit(item.maskEnabled===false?'启用蒙版':'停用蒙版','mask',()=>command([{op:'update',id:item.id,patch:{maskEnabled:item.maskEnabled===false}}])),
    null,
    smartSub,
    {label:'复制蒙版',icon:'copy',enabled:true,run:()=>copyLayerMask(item)},
    ...(copied?[act('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(item,origin))]:[]),
    null,
    edit('删除蒙版','trash',()=>command([{op:'removeMask',id:item.id}]))
  ]:[
    act('添加黑色蒙版','mask',addMaskWith(0)),
    act('添加白色蒙版','mask',addMaskWith(1)),
    null,
    smartSub,
    {label:'添加蒙版生成器 / 效果',icon:'wand',enabled:(item.maskEffects?.length||0)<maskEffectLimit,children:maskEffectMenuItems(item,true,guard,origin)},
    ...(copied?[null,act('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(item,origin))]:[])
  ];
  materialMaskMenu.open(event,hasMask?'蒙版操作':'添加蒙版',actions,{anchor:$('add-layer-mask')});
};
async function addQuickMaskEffect(item,kind,origin){
  if(!item||lockOwner(item))return;
  const effects=item.maskEffects||[];
  if(effects.length>=maskEffectLimit)throw Error('单个图层最多添加 '+maskEffectLimit+' 个蒙版效果');
  const hadMask=hasLayerMask(item);
  const isGenerator=maskGeneratorKinds.has(kind);
  const effect={...newMaskEffect(kind),id:crypto.randomUUID()};
  if(kind==='anchor'){
    const sources=paintAnchorSources(doc.paint.layers,item).reverse();
    if(!sources.length)throw Error('先在同一文件夹下方的材质绘制层中打开「图层设置 → 发布涂装锚点」');
    Object.assign(effect,{source:sources[0].id,channel:'coverage',blend:'replace'});
  }
  const blankBlack=!hadMask?(isGenerator||kind==='anchor'):(!item.mask&&(item.maskBase??1)===0&&!effects.length&&!item.maskStrokes?.length);
  if(isGenerator&&blankBlack)effect.blend='replace';
  const patch={maskEffects:[...effects,effect]};
  if(!hadMask){
    patch.maskEnabled=true;
    patch.maskBase=(isGenerator||kind==='anchor')?0:1;
  }else if(item.maskEnabled===false){
    patch.maskEnabled=true;
  }
  if(await run(()=>command([{op:'update',id:item.id,patch}]))&&(!origin||doc?.id===origin.id)){
    collapsedMaskEffects.delete(item.id);
    const current=doc.paint.layers.find(layer=>layer.id===item.id);
    if(current)await focusMaskEffect(current,effect.id);
  }
}
async function invertLayerMask(item,origin){
  if(!item||!hasLayerMask(item)||lockOwner(item))return;
  const effects=item.maskEffects||[];
  const pureSolid=!item.mask&&!effects.length&&!item.maskStrokes?.length;
  if(pureSolid){
    const nextBase=(item.maskBase??1)===0?1:0;
    await run(()=>command([{op:'update',id:item.id,patch:{maskBase:nextBase,maskEnabled:true}}]));
    return;
  }
  if(effects.length>=maskEffectLimit)throw Error('单个图层最多添加 '+maskEffectLimit+' 个蒙版效果');
  const effect={...newMaskEffect('invert'),id:crypto.randomUUID()};
  if(await run(()=>command([{op:'update',id:item.id,patch:{maskEffects:[...effects,effect],maskEnabled:true}}]))&&(!origin||doc?.id===origin.id)){
    const current=doc.paint.layers.find(layer=>layer.id===item.id);
    if(current)await focusMaskEffect(current,effect.id);
  }
}
function clearLayerMask(item,maskBase=item?.maskBase??0){
  if(!item||!hasLayerMask(item)||lockOwner(item))return;
  return run(()=>command([{op:'removeMask',id:item.id},{op:'update',id:item.id,patch:{maskEnabled:true,maskBase}}]));
}
function deleteMaterialLayers(ids){
  if(!doc||!ids.length)return;
  const items=doc.paint.layers.filter(layer=>ids.includes(layer.id));
  if(!items.length||items.some(lockOwner))return;
  return run(()=>command(items.map(item=>({op:'remove',id:item.id}))));
}
function deleteCurrentMaterialTarget(){
  if(!doc||busy||!selection.size||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
  const active=selection.size===1?layer():null;
  if(active&&!lockOwner(active)&&paintTarget==='mask'){
    if(activeMaskEffect?.layerId===active.id){
      const effects=active.maskEffects||[];
      const idx=effects.findIndex((effect,i)=>(effect.id||'legacy-'+i)===activeMaskEffect.effectId);
      if(idx>=0){
        activeMaskEffect=null;
        return run(()=>command([{op:'update',id:active.id,patch:{maskEffects:effects.filter((_,i)=>i!==idx)}}]));
      }
    }
    if(hasLayerMask(active)){
      activeMaskEffect=null;
      return run(()=>command([{op:'removeMask',id:active.id}]));
    }
  }
  return deleteMaterialLayers([...selection]);
}
$('delete-material-layer').onclick=()=>{void deleteCurrentMaterialTarget();};
$('layers').addEventListener('keydown',event=>{
  if(event.key!=='Delete'&&event.key!=='Backspace')return;
  if(event.target.closest('input,select,textarea'))return;
  event.preventDefault();
  void deleteCurrentMaterialTarget();
});
function clearLayerIsolation(){
  if(!isolatedLayerId)return;
  isolatedLayerId=null;
  syncLayerSelection();
  areaSystem?.sync();
  void renderTexture();
}
function clearMaterialInspection(){
  if(inspectMask){inspectMask=false;render(true);}
  else clearLayerIsolation();
}
function toggleLayerIsolation(item){
  if(busy||workArea==='modeling'&&!areaSystem||maskEditor.isOpen()||paintTextEditor.isOpen||surfaceTools.isEditing()||
     uvSelection.isDragging()||uvSelection.isTransforming())return;
  const next=isolatedLayerId===item.id?null:item.id;
  setSelection([item.id]);
  isolatedLayerId=next;
  setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
  render(true);
}
$('exit-layer-isolation').onclick=clearLayerIsolation;
function endLayerRename(restoreFocus=false){
  if(!layerRename)return null;
  const pending=layerRename;
  layerRename=null;
  pending.input.onblur=null;
  pending.input.remove();
  pending.button.hidden=false;
  if(restoreFocus)pending.button.focus({preventScroll:true});
  return pending;
}
function startLayerRename(id){
  if(!doc||busy||workArea==='modeling'&&!areaSystem||maskEditor.isOpen()||$('delivery-dialog').open||
     surfaceTools.isEditing()||uvSelection.isTransforming())return false;
  const item=doc.paint.layers.find(l=>l.id===id);
  const row=[...$('layers').children].find(node=>node.dataset.layerId===id);
  if(!item||!row||lockOwner(item))return false;
  if(layerRename?.id===id){layerRename.input.focus();return true;}
  endLayerRename();
  if(selection.size!==1||selected!==id){setSelection([id]);render(true);}
  const button=row.querySelector('.layer-select'),input=element('input');
  input.className='layer-inline-name';
  input.maxLength=100;
  input.value=item.name;
  input.setAttribute('aria-label','重命名图层');
  button.after(input);
  button.hidden=true;
  const pending={input,button,id,initial:item.name,projectId:doc.id,revision:doc.revision};
  layerRename=pending;
  function finish(save,focus){
    if(layerRename!==pending)return;
    const name=input.value.trim();
    endLayerRename(focus);
    if(!save||!name||name===pending.initial)return;
    const {projectId,revision}=pending;
    void run(()=>api('/api/projects/'+projectId+'/paint/commands',{revision,
      operations:[{op:'update',id,patch:{name}}]})).then(()=>{
      if(focus&&doc?.id===projectId){
        [...$('layers').children].find(node=>node.dataset.layerId===id)
          ?.querySelector('.layer-select')?.focus({preventScroll:true});
      }
    });
  }
  input.onblur=()=>finish(true,false);
  input.onkeydown=event=>{
    if(compositionKey(event)||!['Enter','Escape'].includes(event.key))return;
    event.preventDefault();
    finish(event.key==='Enter',true);
  };
  input.focus({preventScroll:true});
  input.select();
  return true;
}
function revealPlacedLayer(id){
  const stack=$('layers'),selector='[data-layer-id="'+CSS.escape(id)+'"]';
  if(!stack.querySelector(selector)&&layerSearch.value.trim()){
    revealedDrop=id;
    renderLayers();
  }
  stack.querySelector(selector)?.scrollIntoView({block:'nearest',inline:'nearest'});
}
const layerPlacementView={
  filterText:()=>layerSearch.value,
  openFolder:id=>{if(collapsedFolders.delete(id)){saveCollapsedFolders();renderLayers();}},
  revealPlaced:revealPlacedLayer
};
const stackBlank=$('layers').nextElementSibling;
materialLayerDrag.bindStackEnd(stackBlank,layerPlacementView);
function renderLayers(){
  if(revealedDrop!==selected)revealedDrop=null;
  const pending=endLayerRename();
  if(pending&&pending.input.value.trim()!==pending.initial){
    $('status').textContent='图层列表已更新，请重新命名';
  }
  const channel=$('layer-channel').value;
  const query=layerSearch.value.trim(),filtering=!!query;
  const rows=materialLayerRows(doc.paint.layers,{query,collapsed:collapsedFolders,revealId:revealedDrop});
  const stack=$('layers');
  const previous=stack.dataset.projectId===doc.id
    ?new Map([...stack.children].filter(row=>row.dataset.layerId).map(row=>[row.dataset.layerId,row]))
    :new Map();
  const focused=document.activeElement;
  let replacementFocus=null;
  stack.dataset.projectId=doc.id;
  const nodes=[];
  for(const entry of rows){
    const row=renderLayer(entry,channel,filtering,rows),old=previous.get(entry.layer.id);
    if(old){
      if(focused?.parentElement===old&&focused.matches('button')){
        replacementFocus=row.querySelector('.'+CSS.escape(focused.classList[0]));
      }
      for(const selector of ['.layer-thumb canvas','.layer-mask canvas']){
        const existing=old.querySelector(selector),replacement=row.querySelector(selector);
        if(!existing||!replacement)continue;
        const state=existing.parentElement.dataset.thumbnailState;
        if(state)replacement.parentElement.dataset.thumbnailState=state;
        replacement.replaceWith(existing);
      }
    }
    nodes.push(row);
    const effects=hasLayerMask(entry.layer)?(entry.layer.maskEffects||[]):[];
    if(effects.length&&!collapsedMaskEffects.has(entry.layer.id)){
      for(const [index,effect] of [...effects.entries()].reverse()){
        nodes.push(renderLayerEffectRow(entry,effect,index));
      }
    }
  }
  stack.replaceChildren(...nodes);
  $('layer-search-empty').hidden=!filtering||rows.length!==0;
  syncLayerSelection();
  replacementFocus?.focus({preventScroll:true});
}
function createInlineBlendSelect({value,choices,title,ariaLabel,disabled,onChange}){
  const select=element('select');
  select.className='layer-inline-blend';
  select.setAttribute('aria-label',ariaLabel);
  select.title=title;
  for(const [key,label] of choices)select.append(new Option(label,key));
  select.value=value;
  select.disabled=disabled;
  const stop=event=>event.stopPropagation();
  select.addEventListener('pointerdown',stop);
  select.addEventListener('click',stop);
  select.addEventListener('dblclick',stop);
  select.onchange=event=>{
    event.stopPropagation();
    if(!disabled&&!busy)void onChange(select.value);
  };
  select.addEventListener('wheel',event=>{
    if(disabled||busy||document.activeElement!==select)return;
    event.preventDefault();event.stopPropagation();
    const next=Math.max(0,Math.min(select.options.length-1,select.selectedIndex+(event.deltaY>0?1:-1)));
    if(next!==select.selectedIndex){select.selectedIndex=next;void onChange(select.value);}
  },{passive:false});
  return select;
}
function createInlineOpacityScrub({value,title,ariaLabel,disabled,onDraft,onCommit}){
  const initialPct=Math.round(Math.max(0,Math.min(1,value??1))*100);
  const control=element('div');
  control.className='layer-inline-opacity';
  control.tabIndex=disabled?-1:0;
  control.setAttribute('role','slider');
  control.setAttribute('aria-label',ariaLabel);
  control.setAttribute('aria-valuemin','0');
  control.setAttribute('aria-valuemax','100');
  control.setAttribute('aria-valuenow',String(initialPct));
  control.title=title+(disabled?'':' · 左右拖动调节 · 单击输入');
  control.toggleAttribute('data-disabled',disabled);
  control.style.setProperty('--opacity-pct',initialPct+'%');
  const label=element('span',String(initialPct));
  label.className='layer-opacity-value';
  control.append(label);
  let editing=false;
  const setDisplay=pct=>{
    control.style.setProperty('--opacity-pct',pct+'%');
    control.setAttribute('aria-valuenow',String(pct));
    label.textContent=String(pct);
  };
  function openInput(){
    if(editing||disabled||busy)return;
    editing=true;
    const input=element('input');
    input.type='number';input.min='0';input.max='100';input.step='1';
    input.value=String(initialPct);
    input.className='layer-opacity-input';
    input.setAttribute('aria-label',ariaLabel);
    label.hidden=true;control.append(input);
    const finish=save=>{
      if(!editing)return;
      editing=false;
      const parsed=Math.round(Math.max(0,Math.min(100,input.valueAsNumber)));
      input.remove();label.hidden=false;
      if(save&&Number.isFinite(parsed)&&parsed!==initialPct){
        setDisplay(parsed);
        void onCommit(parsed/100);
      }else setDisplay(initialPct);
    };
    input.onblur=()=>finish(true);
    input.onkeydown=event=>{
      event.stopPropagation();
      if(event.key==='Enter'){event.preventDefault();finish(true);}
      else if(event.key==='Escape'){event.preventDefault();finish(false);control.focus({preventScroll:true});}
    };
    input.onclick=event=>event.stopPropagation();
    input.onpointerdown=event=>event.stopPropagation();
    input.focus({preventScroll:true});
    input.select();
  }
  control.addEventListener('pointerdown',event=>{
    event.stopPropagation();
    if(disabled||busy||editing||event.button!==0)return;
    event.preventDefault();
    const startX=event.clientX;
    let moved=false,currentPct=initialPct;
    control.setPointerCapture(event.pointerId);
    const onMove=e=>{
      const dx=e.clientX-startX;
      if(!moved&&Math.abs(dx)<3)return;
      moved=true;
      control.dataset.scrubbing='';
      const step=e.shiftKey?.25:1;
      const next=Math.round(Math.max(0,Math.min(100,initialPct+dx*step)));
      if(next!==currentPct){
        currentPct=next;
        setDisplay(currentPct);
        onDraft?.(currentPct/100);
      }
    };
    const cleanup=(commit)=>{
      control.removeEventListener('pointermove',onMove);
      control.removeEventListener('pointerup',onUp);
      control.removeEventListener('pointercancel',onCancel);
      delete control.dataset.scrubbing;
      if(control.hasPointerCapture(event.pointerId))control.releasePointerCapture(event.pointerId);
      if(!moved){
        if(commit)openInput();
        return;
      }
      onDraft?.(null);
      if(commit&&currentPct!==initialPct)void onCommit(currentPct/100);
      else setDisplay(initialPct);
    };
    const onUp=()=>cleanup(true);
    const onCancel=()=>cleanup(false);
    control.addEventListener('pointermove',onMove);
    control.addEventListener('pointerup',onUp);
    control.addEventListener('pointercancel',onCancel);
  });
  control.addEventListener('click',event=>event.stopPropagation());
  control.addEventListener('dblclick',event=>{event.stopPropagation();openInput();});
  control.addEventListener('keydown',event=>{
    if(disabled||busy||editing)return;
    if(event.key==='Enter'){event.preventDefault();openInput();return;}
    const delta=event.key==='ArrowRight'||event.key==='ArrowUp'?(event.shiftKey?10:1):
      event.key==='ArrowLeft'||event.key==='ArrowDown'?(event.shiftKey?-10:-1):0;
    if(!delta)return;
    event.preventDefault();event.stopPropagation();
    const next=Math.max(0,Math.min(100,initialPct+delta));
    if(next!==initialPct){setDisplay(next);void onCommit(next/100);}
  });
  return control;
}
function renderLayerEffectRow({layer:l,depth,visible,lockOwner:owner},effect,index){
  const effectId=effect.id||'legacy-'+index;
  const label=maskEffectLabels[effect.kind]||effect.kind;
  const mode=effect.blend||'replace';
  const sub=element('div');
  sub.className='layer-effect-row';
  sub.dataset.effectLayerId=l.id;
  sub.dataset.effectId=effectId;
  sub.dataset.effectIndex=String(index);
  sub.style.setProperty('--layer-depth',depth);
  sub.toggleAttribute('data-effect-disabled',!effect.enabled);
  sub.toggleAttribute('data-mask-disabled',l.maskEnabled===false);
  sub.toggleAttribute('data-inherited-hidden',!l.visible||!visible);
  const branch=element('span');branch.className='layer-effect-branch';branch.setAttribute('aria-hidden','true');
  const select=localButton('',()=>{
    if(busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
    void focusMaskEffect(l,effectId);
  });
  select.className='layer-effect-select';
  select.setAttribute('aria-pressed','false');
  const anchorSource=effect.kind==='anchor'?doc.paint.layers.find(item=>item.id===effect.source)?.name:null;
  select.title=label+(anchorSource?' · '+anchorSource:'')+' · 点击编辑参数';
  const icon=element('span');icon.className='layer-effect-icon';icon.innerHTML=workspaceIcons[maskEffectIcon(effect.kind)]||'';
  const name=element('span',anchorSource?label+' · '+anchorSource:label);name.className='layer-effect-name';
  select.append(icon,name);
  const replaceEffect=patch=>({maskEffects:(l.maskEffects||[]).map((item,i)=>i===index?{...item,...patch}:item)});
  const blendControl=createInlineBlendSelect({
    value:mode,
    choices:maskEffectBlends,
    title:label+'混合模式',
    ariaLabel:label+'混合模式',
    disabled:!!owner,
    onChange:blend=>run(()=>command([{op:'update',id:l.id,patch:replaceEffect({blend})}]),null,{lightweight:true})
  });
  const opacityControl=createInlineOpacityScrub({
    value:effect.opacity??1,
    title:label+'强度',
    ariaLabel:label+'强度',
    disabled:!!owner,
    onDraft:opacity=>updatePaintDraft(opacity===null?null:{op:'update',id:l.id,patch:replaceEffect({opacity})}),
    onCommit:opacity=>run(()=>command([{op:'update',id:l.id,patch:replaceEffect({opacity})}]),null,{lightweight:true})
  });
  const toggle=localButton('',event=>{
    event.stopPropagation();
    if(owner||busy)return;
    void run(()=>command([{op:'update',id:l.id,patch:replaceEffect({enabled:!effect.enabled})}]),null,{lightweight:true});
  });
  toggle.className='layer-effect-visibility';
  toggle.innerHTML=effect.enabled?workspaceIcons.eye:workspaceIcons.hidden;
  toggle.disabled=!!owner;
  toggle.title=(effect.enabled?'停用 ':'启用 ')+label;
  toggle.setAttribute('aria-label',toggle.title);
  sub.append(branch,select,blendControl,opacityControl,toggle);
  const effects=l.maskEffects||[];
  if(!owner&&effects.length>1){
    const clearMarker=()=>{stackEffectMarker?.removeAttribute('data-effect-drop');stackEffectMarker=null;};
    const planDrop=event=>{
      if(!draggedStackEffect||draggedStackEffect.layerId!==l.id)return null;
      event.preventDefault();event.stopPropagation();
      if(draggedStackEffect.index===index){event.dataTransfer.dropEffect='none';clearMarker();return null;}
      const bounds=sub.getBoundingClientRect();
      const side=event.clientY<bounds.top+bounds.height/2?'above':'below';
      const remaining=effects.filter((_,i)=>i!==draggedStackEffect.index);
      remaining.splice(remaining.indexOf(effects[index])+(side==='above'?1:0),0,effects[draggedStackEffect.index]);
      if(remaining.every((item,i)=>item===effects[i])){event.dataTransfer.dropEffect='none';clearMarker();return null;}
      if(stackEffectMarker!==sub)clearMarker();
      stackEffectMarker=sub;sub.dataset.effectDrop=side;event.dataTransfer.dropEffect='move';
      return remaining;
    };
    sub.draggable=true;
    sub.ondragstart=event=>{
      if(busy||event.target.closest('select,input,.layer-inline-opacity')||!event.dataTransfer){event.preventDefault();return;}
      event.stopPropagation();
      draggedStackEffect={layerId:l.id,index};
      sub.dataset.effectDragging='';
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('application/x-arachne-stack-effect',l.id+':'+effectId);
    };
    sub.ondragend=()=>{draggedStackEffect=null;clearMarker();delete sub.dataset.effectDragging;};
    sub.ondragover=planDrop;
    sub.ondragleave=event=>{if(stackEffectMarker===sub&&!sub.contains(event.relatedTarget))clearMarker();};
    sub.ondrop=event=>{
      const next=planDrop(event);
      draggedStackEffect=null;clearMarker();
      if(next)void run(()=>command([{op:'update',id:l.id,patch:{maskEffects:next}}]));
    };
  }
  return sub;
}
function renderLayer({layer:l,depth,visible,lockOwner:owner,open},channel,filtering,rows){
    const folder=l.kind==='group';
    const inheritedLock=!!owner&&owner!==l;
    const hasMask=hasLayerMask(l);
    const channelInactive=!!channel&&!folder&&!l.channels?.[channel];
    const row=element('div');row.className='layer-row';row.dataset.layerId=l.id;
    row.toggleAttribute('data-folder',folder);
    row.toggleAttribute('data-has-mask',hasMask);
    row.style.setProperty('--layer-depth',depth);
    row.toggleAttribute('data-layer-hidden',!l.visible);
    row.toggleAttribute('data-inherited-hidden',l.visible&&!visible);
    row.toggleAttribute('data-channel-inactive',channelInactive);
    row.toggleAttribute('data-locked',!!owner);

    const thumbs=element('div');thumbs.className='layer-thumbs';
    if(folder){
      const collapsed=!open;
      const disclosure=localButton('',()=>{
        if(busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
        if(collapsed)collapsedFolders.delete(l.id);
        else{
          collapsedFolders.add(l.id);
          if(isLayerUnder(layer(),l.id))setSelection([l.id]);
        }
        saveCollapsedFolders();
        render();
      });
      disclosure.className='layer-disclosure';
      disclosure.innerHTML=workspaceIcons.chevron;
      disclosure.setAttribute('aria-label',(collapsed?'展开 ':'收起 ')+l.name);
      disclosure.setAttribute('aria-expanded',String(!collapsed));
      disclosure.disabled=filtering;
      thumbs.append(disclosure);
    }
    const selectRow=event=>selectMaterialLayerById(l.id,event,filtering?rows:null);
    const thumbBtn=localButton('',selectRow);
    thumbBtn.className='layer-thumb-btn';
    thumbBtn.setAttribute('aria-label','选择图层内容 · '+l.name);
    thumbBtn.title='编辑图层内容 · '+l.name;
    const thumbnail=element(l.kind==='decal'?'img':'span');
    thumbnail.className='layer-thumb';
    if(l.kind==='decal'){thumbnail.src=route()+'/assets/'+l.image;thumbnail.alt='';}
    else if(folder){thumbnail.classList.add('folder-thumb');thumbnail.toggleAttribute('data-open',open);thumbnail.innerHTML=workspaceIcons.folderThumb;}
    else if(l.kind==='paint'||l.materialId){const canvas=element('canvas');canvas.width=canvas.height=64;canvas.dataset.layerPreview='';canvas.setAttribute('aria-hidden','true');thumbnail.append(canvas);}
    else thumbnail.style.background=l.values.color;
    thumbBtn.append(thumbnail);
    thumbs.append(thumbBtn);

    let maskButton=null;
    if(hasMask){
      maskButton=localButton('',event=>{
        if(busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
        if(event.shiftKey){
          if(owner)return;
          void run(()=>command([{op:'update',id:l.id,patch:{maskEnabled:l.maskEnabled===false}}]),null,{lightweight:true});
          return;
        }
        void selectMaskTarget(l,{altKey:event.altKey});
      });
      const maskLabel='绘制蒙版 · '+l.name;
      maskButton.className='layer-mask';
      maskButton.title=maskLabel+' · Alt 单击查看 · Shift 单击启停 · 拖动移动 · Alt 拖动复制';
      maskButton.draggable=true;
      maskButton.toggleAttribute('data-mask-disabled',l.maskEnabled===false);
      maskButton.toggleAttribute('data-mask-effects',!!l.maskEffects?.length);
      maskButton.setAttribute('aria-label',maskLabel);
      const image=element('canvas');image.width=image.height=64;image.setAttribute('aria-hidden','true');
      maskButton.append(image);
      maskButton.setAttribute('aria-pressed',String(paintTarget==='mask'&&selected===l.id));
      thumbs.append(maskButton);
    }

    const node=localButton('',selectRow);
    node.className='layer-select';
    node.ondblclick=event=>{if(event.target.closest('.layer-title'))startLayerRename(l.id);};
    node.draggable=!owner;
    const meta=element('span');meta.className='layer-meta';
    const head=element('span');head.className='layer-head';
    const title=element('span',l.name);title.className='layer-title';title.title=l.name;
    head.append(title);
    if(owner){
      const lockBadge=element('span');lockBadge.className='layer-lock-badge';
      lockBadge.innerHTML=workspaceIcons.lock;
      lockBadge.title=inheritedLock?'由「'+owner.name+'」锁定':'图层已锁定（右键可解锁）';
      head.append(lockBadge);
    }
    meta.append(head);
    const submeta=element('span');submeta.className='layer-submeta';
    if(folder){
      const count=layerChildren(doc.paint.layers,l.id).length;
      if(count)submeta.append(element('span',count+' 个图层'));
    }else{
      const activeChannels=paintChannels.filter(key=>l.channels?.[key]);
      if(activeChannels.length){
        const pills=element('span');pills.className='layer-channel-pills';
        pills.title='已启用通道：'+activeChannels.map(key=>names[key]).join(' / ');
        for(const key of activeChannels){
          const pill=element('span',channelShortLabels[key]||key[0].toUpperCase());
          pill.className='layer-channel-pill';
          pill.dataset.channel=key;
          if(channel&&channel===key)pill.dataset.activeChannel='';
          pills.append(pill);
        }
        submeta.append(pills);
      }
    }
    if(l.anchorPoint){
      const anchorBadge=element('span','锚点');
      anchorBadge.className='layer-anchor-badge';
      anchorBadge.title='已发布涂装锚点，上方图层可在蒙版中「引用锚点」';
      submeta.append(anchorBadge);
    }
    const effectCount=hasMask?(l.maskEffects?.length||0):0;
    if(effectCount){
      const collapsed=collapsedMaskEffects.has(l.id);
      const badge=element('span',(collapsed?'▸ ':'▾ ')+effectCount+' 效果');
      badge.className='layer-effects-toggle';
      badge.setAttribute('role','button');
      badge.tabIndex=0;
      badge.title=(collapsed?'展开':'收起')+' '+effectCount+' 个蒙版效果';
      const toggleCollapse=event=>{
        event.stopPropagation();event.preventDefault();
        if(collapsedMaskEffects.has(l.id))collapsedMaskEffects.delete(l.id);
        else collapsedMaskEffects.add(l.id);
        renderLayers();
      };
      badge.onclick=toggleCollapse;
      badge.onkeydown=event=>{if(event.key==='Enter'||event.key===' ')toggleCollapse(event);};
      submeta.append(badge);
    }
    if(submeta.childElementCount)meta.append(submeta);
    node.append(meta);
    node.title=channel
      ?(l.channels?.[channel]?names[channel]+' · '+Math.round((l.channelOpacity?.[channel]??1)*100)+'%':names[channel]+' · 未启用')
      :'双击名称重命名 · 右键更多操作 · 拖动排序';

    const blendChannel=channel||'color';
    let blendControl;
    if(folder){
      blendControl=element('span','穿透');
      blendControl.className='layer-inline-blend-spacer';
      blendControl.title='文件夹穿透混合';
    }else{
      const modeKey=layerChannelBlend(l,blendChannel);
      blendControl=createInlineBlendSelect({
        value:modeKey,
        choices:channelBlendChoices(blendChannel),
        title:channelSpecs[blendChannel].name+'混合模式'+(channelInactive?' · 未启用':''),
        ariaLabel:l.name+' · '+channelSpecs[blendChannel].name+'混合模式',
        disabled:!!owner||channelInactive,
        onChange:blend=>run(()=>command([{op:'update',id:l.id,patch:channel&&channel!=='color'?{channelBlend:{...l.channelBlend,[channel]:blend}}:{blend}}]),null,{lightweight:true})
      });
    }

    const opacityValue=channel&&!folder?(l.channelOpacity?.[channel]??1):(l.opacity??1);
    const opacityPatch=opacity=>channel&&!folder?{channelOpacity:{...l.channelOpacity,[channel]:opacity}}:{opacity};
    const opacityControl=createInlineOpacityScrub({
      value:opacityValue,
      title:(channel&&!folder?channelSpecs[channel].name+'不透明度':'不透明度')+(channelInactive?' · 未启用':''),
      ariaLabel:l.name+' · '+(channel&&!folder?channelSpecs[channel].name+'不透明度':'不透明度'),
      disabled:!!owner||channelInactive,
      onDraft:opacity=>updatePaintDraft(opacity===null?null:{op:'update',id:l.id,patch:opacityPatch(opacity)}),
      onCommit:opacity=>run(()=>command([{op:'update',id:l.id,patch:opacityPatch(opacity)}]),null,{lightweight:true})
    });

    const visibility=localButton('',event=>{
      if(event.altKey){toggleLayerIsolation(l);return;}
      clearLayerIsolation();
      void run(()=>command([{op:'update',id:l.id,patch:{visible:!l.visible}}]),null,{lightweight:true});
    });
    visibility.className='layer-visibility';
    visibility.innerHTML=l.visible?workspaceIcons.eye:workspaceIcons.hidden;
    const visibilityLabel=(l.visible?'隐藏 ':'显示 ')+l.name;
    visibility.title=visibilityLabel+' · Alt 点击独显';
    visibility.setAttribute('aria-label',visibilityLabel);

    row.append(thumbs,node,blendControl,opacityControl,visibility);
    materialLayerDrag.bind(node,row,l.id,{...layerPlacementView,...(maskButton?{mask:maskButton}:{})});
    return row;
}
function isLayerUnder(layer,folder){
  for(let parent=layer&&layerParent(layer);parent!=null;){
    if(parent===folder)return true;
    const ancestor=doc.paint.layers.find(item=>item.id===parent);
    parent=ancestor?layerParent(ancestor):null;
  }
  return false;
}
const materialLayerMenu=createContextActions('材质图层操作',error=>void run(()=>{throw error;}));
const materialEffectMenu=createContextActions('添加蒙版效果',error=>void run(()=>{throw error;}));
materialEffectMenu.bindTrigger($('add-layer-effect'));
function maskEffectMenuItems(item,editable,guard,origin){
  const atLimit=(item.maskEffects?.length||0)>=maskEffectLimit;
  const sources=paintAnchorSources(doc.paint.layers,item).reverse();
  const make=kind=>{
    const needsAnchor=kind==='anchor'&&!sources.length;
    return {
      label:maskEffectLabels[kind]||kind,
      icon:maskEffectIcon(kind),
      enabled:editable&&!atLimit&&!needsAnchor,
      title:needsAnchor?'先在同一文件夹下方的材质绘制层中打开「发布涂装锚点」':undefined,
      run:guard(()=>addQuickMaskEffect(item,kind,origin))
    };
  };
  return [
    make('edgeWear'),
    make('surfaceNoise'),
    make('height'),
    make('facing'),
    null,
    make('levels'),
    make('invert'),
    make('anchor')
  ];
}
$('add-layer-effect').onclick=event=>{
  const item=selection.size===1?layer():null;
  if(!doc||!item||busy||lockOwner(item)||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
  const origin={id:doc.id,revision:doc.revision};
  const guard=action=>()=>{if(doc?.id!==origin.id||doc.revision!==origin.revision||busy)throw Error('工程已更新，请重新打开效果菜单');return action();};
  const items=[...maskEffectMenuItems(item,true,guard,origin)];
  if(item.kind==='paint'){
    items.push(null,{
      label:item.anchorPoint?'取消发布锚点':'添加锚点（供上方蒙版引用）',
      icon:'chain',
      enabled:true,
      run:guard(()=>run(()=>command([{op:'update',id:item.id,patch:{anchorPoint:!item.anchorPoint}}])))
    });
  }
  materialEffectMenu.open(event,'添加效果',items,{anchor:$('add-layer-effect')});
};
function openMaskEffectMenu(event,layerId,effectId){
  const item=doc?.paint.layers.find(layer=>layer.id===layerId);
  const effects=item?.maskEffects||[];
  const index=effects.findIndex((effect,i)=>(effect.id||'legacy-'+i)===effectId);
  const effect=index>=0?effects[index]:null;
  if(!item||!effect||busy||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
  event.preventDefault();event.stopPropagation();
  const origin={id:doc.id,revision:doc.revision};
  const editable=!lockOwner(item);
  const guard=action=>()=>{if(doc?.id!==origin.id||doc.revision!==origin.revision||busy)throw Error('工程已更新，请重新打开效果菜单');return action();};
  const edit=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(()=>run(action))});
  const label=maskEffectLabels[effect.kind]||effect.kind;
  const applyEffects=next=>command([{op:'update',id:item.id,patch:{maskEffects:next}}]);
  materialLayerMenu.open(event,'蒙版效果 · '+label,[
    {label:'编辑参数',icon:maskEffectIcon(effect.kind),enabled:true,run:guard(()=>focusMaskEffect(item,effectId))},
    edit(effect.enabled?'停用效果':'启用效果',effect.enabled?'hidden':'eye',
      ()=>applyEffects(effects.map((it,i)=>i===index?{...it,enabled:!it.enabled}:it)),editable),
    null,
    edit('上移效果','moveUp',()=>{
      const next=effects.slice();[next[index],next[index+1]]=[next[index+1],next[index]];
      return applyEffects(next);
    },editable&&index+1<effects.length),
    edit('下移效果','moveDown',()=>{
      const next=effects.slice();[next[index],next[index-1]]=[next[index-1],next[index]];
      return applyEffects(next);
    },editable&&index-1>=0),
    edit('复制效果','copy',()=>{
      const copyId=crypto.randomUUID(),next=effects.slice();
      next.splice(index+1,0,{...structuredClone(effect),id:copyId});
      return applyEffects(next);
    },editable&&effects.length<maskEffectLimit),
    null,
    {label:'添加蒙版生成器 / 效果',icon:'wand',enabled:editable&&effects.length<maskEffectLimit,children:maskEffectMenuItems(item,editable,guard,origin)},
    null,
    edit('删除效果','trash',()=>{
      if(activeMaskEffect?.layerId===item.id&&activeMaskEffect?.effectId===effectId)activeMaskEffect=null;
      return applyEffects(effects.filter((_,i)=>i!==index));
    },editable)
  ]);
}
function openMaterialLayerMenu(event,id,rename=startLayerRename,view=layerPlacementView){
  if(!doc||busy||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming()||event.target.closest('input,select'))return;
  const origin={id:doc.id,revision:doc.revision};
  const guard=action=>()=>{if(doc?.id!==origin.id||doc.revision!==origin.revision||busy)throw Error('工程已更新，请重新打开图层菜单');return action();};
  const edit=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(()=>run(action))});
  if(!id){
    event.preventDefault();event.stopPropagation();
    const canAdd=canAddLayer();
    const createLayer=kind=>selectNewLayers([materialLayerOperation(kind)],view);
    materialLayerMenu.open(event,'新建材质图层',[
      edit('新建填充层','fillLayer',()=>createLayer('fill'),canAdd),
      edit('新建材质绘制层','brush',async()=>{
        const docId=doc.id,existing=new Set(doc.paint.layers.map(l=>l.id));
        const result=await createLayer('paint');
        const created=result.paint.layers.find(l=>!existing.has(l.id));
        await refresh();
        if(doc?.id===docId&&created?.id===selected){
          if(areaSystem)areaSystem.openMaterialPainting();
          else activateSurface('paint');
        }
      },canAdd),
      edit('新建文件夹','folder',()=>createLayer('group'),canAdd)
    ]);
    return;
  }
  const item=doc.paint.layers.find(layer=>layer.id===id);
  if(!item)return;
  event.preventDefault();event.stopPropagation();
  if(!selection.has(item.id)){setSelection([item.id]);render(true);areaSystem?.materialSelectionChanged();}
  const ids=[...selection],items=doc.paint.layers.filter(layer=>ids.includes(layer.id)),single=items.length===1?items[0]:null;
  const name=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(action)});
  const editable=!!single&&!lockOwner(single),canGroup=items.every(layer=>!lockOwner(layer)&&layerParent(layer)===layerParent(item));
  const canCopy=items.every(layer=>{const owner=lockOwner(layer);return !owner||owner===layer;});
  const canDelete=items.every(layer=>!lockOwner(layer));
  const actions=[name('重命名…','text',()=>rename(single.id),editable,'F2'),
    edit(items.length>1?'复制所选图层':'复制图层','copy',()=>addAndSelect(...ids.map(id=>({op:'duplicate',id}))),canCopy,menuShortcut('Mod+D')),
    edit('收进新文件夹','collection',()=>addAndSelect({op:'group',ids}),canGroup,menuShortcut('Mod+G')),null,
    edit('隐藏所选图层','hidden',()=>command(ids.map(id=>({op:'update',id,patch:{visible:false}}))),items.some(layer=>layer.visible)),
    edit('显示所选图层','eye',()=>command(ids.map(id=>({op:'update',id,patch:{visible:true}}))),items.some(layer=>!layer.visible))];
  if(single){
    actions.push(name(isolatedLayerId===single.id?'退出图层独显':'独显图层','eye',()=>toggleLayerIsolation(single),true,menuShortcut('Alt+点击眼睛')));
    const owner=lockOwner(single),inheritedLock=!!owner&&owner!==single;
    actions.push(edit(single.locked?'解锁图层':'锁定图层',single.locked?'unlock':'lock',
      ()=>command([{op:'update',id:single.id,patch:{locked:!single.locked}}]),!inheritedLock));
  }
  if(single?.kind==='group')actions.push(null,name('保存为智能材质','material',()=>{
    areaSystem?.areas.openEditor('library');
    return libraryUI.saveSmart(single.id);
  }));
  if(single){
    actions.push(null);
    if(single.kind==='paint')actions.push(
      edit(single.anchorPoint?'取消发布锚点':'添加锚点（供上方引用）','chain',
        ()=>command([{op:'update',id:single.id,patch:{anchorPoint:!single.anchorPoint}}]),editable)
    );
    const copied=availableCopiedMask(single);
    const effectSubmenu={label:'添加蒙版生成器 / 效果',icon:'wand',enabled:editable&&(single.maskEffects?.length||0)<maskEffectLimit,children:maskEffectMenuItems(single,editable,guard,origin)};
    const smartSubmenu={label:'智能蒙版预设',icon:'wand',enabled:editable,children:smartMaskMenuItems(single,editable,guard,origin)};
    if(hasLayerMask(single))actions.push(
      effectSubmenu,
      smartSubmenu,
      name('编辑蒙版','mask',()=>selectMaskTarget(single)),
      name(inspectedMask()?.id===single.id?'退出蒙版查看':'查看蒙版','mask',()=>selectMaskTarget(single,{altKey:true}),true,menuShortcut('Alt+点击缩略图')),
      name('反相蒙版','maskInvert',()=>invertLayerMask(single,origin),editable),
      name('清空蒙版','maskClear',()=>clearLayerMask(single,single.maskBase??0),editable),
      edit(single.maskEnabled===false?'启用蒙版':'停用蒙版','mask',()=>command([{op:'update',id:single.id,patch:{maskEnabled:single.maskEnabled===false}}]),editable),
      {label:'复制蒙版',icon:'copy',enabled:true,run:()=>copyLayerMask(single)},
      ...(copied?[name('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(single,origin),editable)]:[]),
      edit('删除蒙版','trash',()=>command([{op:'removeMask',id:single.id}]),editable));
    else{
      for(const [label,value] of [['添加黑色蒙版',0],['添加白色蒙版',1]])actions.push(name(label,'mask',async()=>{
        if(await run(()=>command([{op:'update',id:single.id,patch:{maskEnabled:true,maskBase:value}}]))&&doc?.id===origin.id){const current=doc.paint.layers.find(layer=>layer.id===single.id);if(current)await selectMaskTarget(current);}
      },editable));
      actions.push(smartSubmenu,effectSubmenu);
      if(copied)actions.push(name('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(single,origin),editable));
    }
  }
  actions.push(null,edit(single?.kind==='group'?'解散文件夹':(items.length>1?'删除所选图层':'删除图层'),'trash',
    ()=>command(ids.map(layerId=>({op:'remove',id:layerId}))),canDelete,'Delete'));
  materialLayerMenu.open(event,single?.name||items.length+' 个图层',actions);
}
$('layers').addEventListener('contextmenu',event=>{
  const effectRow=event.target.closest('.layer-effect-row');
  if(effectRow){openMaskEffectMenu(event,effectRow.dataset.effectLayerId,effectRow.dataset.effectId);return;}
  openMaterialLayerMenu(event,event.target.closest('[data-layer-id]')?.dataset.layerId||null);
});
stackBlank?.addEventListener('contextmenu',event=>openMaterialLayerMenu(event,null));
$('layer-channel').onchange=()=>{renderLayers();renderDrawingLayerSettings();};
const layerSearch=$('layer-search'),layerSearchToggle=$('toggle-layer-search');
function setLayerSearch(open,interactive=true){
  layerSearch.hidden=!open;
  layerSearchToggle.setAttribute('aria-expanded',String(open));
  if(open){if(interactive)layerSearch.focus({preventScroll:true});return;}
  revealedDrop=null;
  const hadQuery=!!layerSearch.value;
  layerSearch.value='';
  if(interactive){
    if(hadQuery)renderLayers();
    layerSearchToggle.focus({preventScroll:true});
  }
}
// Restore this panel after the document's layer rows exist. A filter may also
// be showing the just-placed layer even when its name does not match.
function mountLayerList(state){
  const scroller=$('layers').closest('.dock-content');
  let pending=state;
  return {
    sync(){
      if(!pending||!doc||!scroller.clientHeight)return;
      const saved=pending;pending=null;
      if(saved.projectId!==doc.id)return;
      setLayerSearch(!!saved.searchOpen||!!saved.query,false);
      layerSearch.value=saved.query||'';
      revealedDrop=saved.revealedDrop===selected?selected:null;
      renderLayers();
      scroller.scrollTop=saved.scroll||0;
    },
    getState:()=>pending??{projectId:doc?.id,searchOpen:!layerSearch.hidden,query:layerSearch.value,
      revealedDrop,scroll:scroller.scrollTop}
  };
}
layerSearchToggle.onclick=()=>setLayerSearch(layerSearch.hidden);
layerSearch.oninput=()=>{revealedDrop=null;renderLayers();};
layerSearch.onkeydown=event=>{
  if(event.key==='Escape'&&!compositionKey(event)){event.preventDefault();setLayerSearch(false);}
};
function render(keepLayerRows=false){
  renderProjectState();
  syncDeliveryPreferences();
  libraryUI?.sync();shaderEditor?.sync();historyPanel?.sync();
  $('workspace').hidden=!doc;$('empty').hidden=!!doc;
  for(const id of ['preview','undo','redo','open-delivery','open-render-settings','open-paint-render','open-render-results','three','uv','split'])$(id).disabled=!doc;
  syncBusyControls();
  if(!doc)return;
  if(paintTarget==='mask'&&(!layer()||!hasLayerMask(layer()))){
    paintTarget='material';inspectMask=false;surfaceTools.setMode(layer()?.kind==='paint'?'paint':'orbit');
  }
  rememberMaterialTarget();
  $('revision').textContent='修订 '+doc.revision;
  if(isolatedLayerId&&!doc.paint.layers.some(l=>l.id===isolatedLayerId))isolatedLayerId=null;
  if(!inspectedMask())inspectMask=false;
  $('exit-mask-inspection').hidden=!inspectMask;
  if(keepLayerRows&&(!revealedDrop||revealedDrop===selected))syncLayerSelection();
  else renderLayers();
  renderProjection();
  renderAssets();renderAssetRoles();renderProperties();uvSelection.sync();renderJobs();
  surfaceTools.render();
  renderCanvasChrome();areaSystem?.sync();syncCliReceipt();
}
function renderAssetRoles(){
  const l=selection.size===1?layer():null,select=$('asset-role'),previous=select.value;
  select.hidden=false;if(select.closest('.custom-select'))select.closest('.custom-select').hidden=false;$('apply-asset').hidden=false;
  const roles=l&&!lockOwner(l)?[['mask','灰度蒙版']]:[];
  if(roles.length&&!['paint','group'].includes(l.kind)&&!l.materialId){
    if(l.kind==='fill')roles.push(['color','颜色贴图']);
    else if(!l.text)roles.push(['image','替换贴花']);
    roles.push(...paintChannels.filter(k=>k!=='color').map(k=>[k,names[k]+'贴图']));
  }
  if(canAddLayer())roles.push(['newMaskedFill','新建蒙版填充层']);
  select.replaceChildren(...(roles.length?roles:[['','选择一个图层']]).map(([key,label])=>new Option(label,key)));
  if(roles.some(([key])=>key===previous))select.value=previous;
  select.disabled=$('apply-asset').disabled=!roles.length||!selectedAsset;
  $('uv-add-image').disabled=!selectedAsset||busy||(areaSystem?!areaSystem.project.document?.paint.imageDocuments?.[areaSystem.project.imageContext?.documentId]:!canAddLayer());
  $('asset-view').disabled=!selectedAsset;
  syncAssetApplyLabel();
  syncSelectMenu(select);
}
function syncAssetApplyLabel(){
  $('apply-asset').textContent=$('asset-role').value==='newMaskedFill'?'创建填充层':'应用到材质图层';
}
$('asset-role').addEventListener('change',syncAssetApplyLabel);
function syncAssetSelection(){
  for(const item of $('assets').querySelectorAll('button[data-asset-id]')){
    item.setAttribute('aria-pressed',String(item.dataset.assetId===selectedAsset));
  }
}
function renderAssets(){
  const assets=Object.values(doc.paint.assets).filter(asset=>!isSelectionAsset(asset));
  if(!doc.paint.assets[selectedAsset])selectedAsset=null;
  const displayed=filteredAssets(assets);
  const key=JSON.stringify([doc.id,!!assets.length,displayed.map(a=>[a.id,a.name])]);
  if(key===assetGridKey){syncAssetSelection();return;}
  assetGridKey=key;
  const tiles=displayed.map(a=>{
    const img=element('img');img.alt='';img.src=route()+'/assets/'+a.id;img.draggable=false;img.loading='lazy';
    const tile=element('button');tile.type='button';tile.draggable=true;tile.dataset.assetId=a.id;
    tile.onclick=()=>{
      selectedAsset=a.id;
      syncAssetSelection();
      renderAssetRoles();
      libraryUI?.sync();
    };
    tile.ondblclick=()=>showAsset(a.id,tile);
    tile.ondragstart=event=>{
      startAssetDrag(event.dataTransfer,{projectId:doc.id,revision:doc.revision,id:a.id});
    };
    tile.ondragend=()=>{
      endAssetDrag();delete $('projection-frame').dataset.drop;delete $('viewport').dataset.drop;delete $('uv-view').dataset.drop;
    };
    tile.title=a.name+' · 双击查看大图';tile.setAttribute('aria-pressed',String(a.id===selectedAsset));
    tile.append(img,element('span',a.name));return tile;
  });
  $('assets').replaceChildren(...(tiles.length?tiles:[element('p',assets.length?'没有匹配的素材':'导入 PNG 素材')]));
}
function refreshComparison(){
  const select=$('compare-preview'),selectedId=select.value;
  const available=previews();
  const keys=['',...available.map(j=>j.id)];
  if(keys.length!==select.options.length||keys.some((key,i)=>select.options[i].value!==key)){
    select.replaceChildren(new Option('版本对照',''),...available.map(j=>
      new Option(`${previewLabel(j)} r${j.revision} · ${new Date(j.created).toLocaleTimeString()}`,j.id)));
    select.value=keys.includes(selectedId)?selectedId:'';
  }
  select.disabled=!available.length;
  syncSelectMenu(select);
}
const exportLabels={'paint-export':'交付','paint-texture-export':'工程与贴图','paint-glb-export':'GLB'};
const isPaintExport=job=>Object.hasOwn(exportLabels,job?.type);
const deliveryJobs=()=>jobs.filter(job=>isPreview(job)||isPaintExport(job));
function renderJobs(){
  refreshComparison();
  const production=deliveryJobs();
  const j=previews()[0],active=production.find(job=>['queued','running'].includes(job.status));
  const building=active&&isPreview(active)?active:null;
  $('preview-state').textContent=building?`正在生成 ${previewLabel(building)} r${building.revision}`:
    j?.revision===doc.revision?`${previewLabel(j)} r${j.revision} · ${current()?'可确认交付':'仅供定位'}`:j?`${previewLabel(j)} r${j.revision} · 待重烘焙`:'未烘焙 4K';
  $('preview-state').dataset.stale=String(j?.revision!==doc.revision);
  $('preview').disabled=!!active;
  renderDelivery(j,active,active||production[0]);
  renderPaintBackups();
  paintRenderResults.sync();
  taskMonitor?.sync();
  cameraBatch?.sync();
  for(const listener of renderResultsListeners)listener();
  void renderTexture();
}
function renderSamplingProgress(job){
  paintRenderResults.syncProgress(job);
  taskMonitor?.sync();
  for(const listener of renderResultsListeners)listener();
}
function renderPaintBackups(){
  const backups=jobs.filter(job=>job.type==='paint-backup');
  const active=backups.find(job=>['queued','running'].includes(job.status));
  const latest=backups.find(job=>job.status==='completed'&&job.archiveUrl);
  const start=$('create-paint-backup'),download=$('download-paint-backup'),log=$('paint-backup-log');
  start.disabled=!!active;
  start.querySelector('span').textContent=active?'正在生成副本…':'生成工程副本';
  download.hidden=!latest;
  if(latest){
    const safeName=doc.name.replace(/[\\/:*?"<>|]+/g,'-');
    download.href=latest.archiveUrl;
    download.download=safeName+'-r'+latest.revision+'.zip';
    download.querySelector('span').textContent='下载工程副本 · r'+latest.revision;
    download.title=latest.portable?'含原模型、图层和素材，可在另一台电脑恢复':'恢复时需要本机原登记模型';
  }
  const failed=backups[0]&&['failed','cancelled','interrupted'].includes(backups[0].status)?backups[0]:null;
  log.hidden=!failed;
  if(failed)log.href='/api/projects/'+doc.id+'/jobs/'+failed.id+'/files/run.log';
  const pending=backups.find(job=>job.id===pendingBackupId);
  if(!pending||['queued','running'].includes(pending.status))return;
  pendingBackupId=null;
  $('status').textContent=pending.status==='completed'
    ? (pending.portable?'可移植工程副本 r':'工程副本 r')+pending.revision+' 已生成，可在文件菜单下载'
    : pending.error||pending.stage;
}
function renderDelivery(j,active,last){
  const ready=current(),revision=doc.revision;
  const choose=$('delivery-preview-slot'),slots=[doc.source.material,...Object.keys(j?.textureSetBakes??{})];
  const slotKey=JSON.stringify([doc.id,slots]);
  if(choose.dataset.slots!==slotKey){
    const selected=choose.dataset.project===doc.id&&choose.value;
    choose.replaceChildren(...slots.map(name=>new Option(name,name)));
    choose.value=slots.includes(selected)?selected:slots[0];
    choose.dataset.slots=slotKey;choose.dataset.project=doc.id;syncSelectMenu(choose);
  }
  choose.closest('label').hidden=slots.length<2;
  const secondary=Object.hasOwn(j?.textureSetBakes??{},choose.value)?j.textureSetBakes[choose.value]:null,r=secondary?.report??j?.paintReport;
  const setBase=secondary?'/api/projects/'+doc.id+'/jobs/'+j.id+'/files/paint/'+secondary.directory+'/':null;
  if($('delivery-dialog').open)syncDeliveryControls();
  if(approvedPreviewId!==ready?.id){approvedPreviewId=null;approvedRenderSettings=null;}
  $('approved').checked=!!approvedPreviewId;
  $('approved').disabled=!ready||!!active;
  $('delivery').disabled=!approvedPreviewId||!approvedRenderSettings||!!active;
  $('export-textures').disabled=!ready||!!active;
  $('export-glb').disabled=!ready||!!active;
  $('export-glb').title='导出建模结果和内嵌 4K PBR 贴图';
  const scope=$('delivery-set-scope');
  scope.hidden=!Object.keys(doc.paint.textureSets??{}).length;
  if(!scope.hidden)scope.textContent=`共 ${1+Object.keys(doc.paint.textureSets).length} 套纹理。贴图 ZIP 按材质槽分目录，GLB 和正式出图使用全部已绘制的槽。`;
  const preset=$('delivery-texture-preset');
  preset.disabled=isPaintExport(active);
  syncSelectMenu(preset);
  for(const control of [...Object.values(deliveryControls),$('delivery-format')]){
    control.disabled=active?.type==='paint-export';syncSelectMenu(control);
  }
  const renderValues=deliveryEditorValues(effectiveDeliveryPreferences());
  const renderDetail=renderValues.fileFormat==='OPEN_EXR'?renderFormatLabel(renderValues.fileFormat)+' '+(renderValues.bitDepth??16)+' 位 + PNG 预览':'PNG 8 位';
  const region=renderRegionPixels(doc.paint.renderRegion,renderValues.width,renderValues.height);
  $('delivery-render-hint').textContent=(renderValues.framing==='saved'?'使用工程渲染相机。':
    approvedRenderSettings?.camera?'已固定确认时的三维视角。':renderValues.framing==='viewport'?'使用当前三维视角。':'自动取景。')+
    ` ${renderValues.samples} 次采样 · ${renderDetail}`+(region?` · ${region.crop?'裁切':'区域渲染'} ${region.output.join(' × ')}`:'');
  $('delivery-revision').textContent='当前修订 r'+revision;
  $('delivery-preview').textContent=ready?`4K · r${revision} · 原 UV 已校验`:j?
    `${previewLabel(j)} · r${j.revision} · 交付需要当前修订的 4K 预览`:'先生成当前修订的 4K 预览';
  $('diagnostics').textContent=r?`局部涂装写入 ${r.writtenTexels.toLocaleString()} · 共享 UV 冲突 ${r.conflictTexels.toLocaleString()} · 保护区写入 ${r.protectedTexelsWritten}`:'';
  $('delivery-preview-button').disabled=!!active;
  const previewKey=JSON.stringify([j?.id,choose.value]);
  if($('delivery-channels').dataset.job!==previewKey){
    $('delivery-channels').dataset.job=previewKey;
    const [width,height]=r?.resolution||[];
    $('delivery-channels').replaceChildren(...[
      ...paintChannels.map(k=>[names[k],setBase?setBase+channelSpecs[k].file:k==='color'?j?.colorUrl:j?.materialUrls?.[k]])
    ].map(([label,url])=>{
      const node=url?deliveryLink('',url):element('span');
      if(url){
        const thumb=element('img');Object.assign(thumb,{src:url,alt:'',loading:'lazy',decoding:'async'});node.append(thumb);
      }
      node.append(element('span',label),element('small',url?`${width}×${height}`:'待生成'));return node;
    }));
    $('delivery-reference').replaceChildren(...(j?[deliveryLink('写入诊断图',setBase?setBase+'coverage.png':j.coverageUrl),deliveryLink('预览校验报告',setBase?setBase+'report.json':j.validationUrl)]:[]));
  }
  const exportRetry=!active&&isPaintExport(last)&&last.revision===revision&&['failed','cancelled','interrupted'].includes(last.status)
    ?jobViews([last],{view:'monitor',filter:'stopped',revision}):null;
  const task=last?[`r${last.revision} · ${exportLabels[last.type]||previewLabel(last)} · ${last===active&&renderProgressLabel(last.progress)||last.stage}`,
    last.error,exportRetry?.retryNotice].filter(Boolean).join(' · '):'';
  if($('task').textContent!==task)$('task').textContent=task;
  $('cancel').hidden=!active;
  $('retry-preview').hidden=!!active||!isPreview(last||{})||last.revision!==revision||
    !['failed','cancelled','interrupted'].includes(last.status);
  $('retry-preview').dataset.type=last?.type||'';
  $('retry-export').hidden=!exportRetry?.retry;
  $('retry-export').dataset.job=$('retry-export').hidden?'':last.id;
  $('log').hidden=!last;
  if(last){$('log').href='/api/projects/'+doc.id+'/jobs/'+last.id+'/files/run.log';$('log').target='_blank';}
  const delivered=jobs.find(j=>j.type==='paint-export'&&j.packageUrl&&j.status==='completed');
  const textures=jobs.find(j=>j.type==='paint-texture-export'&&j.packageUrl&&j.status==='completed');
  const model=jobs.find(j=>j.type==='paint-glb-export'&&j.glbUrl&&j.status==='completed');
  const deliveryKey=[delivered?.id,textures?.id,model?.id].join(':');
  if($('downloads').dataset.job!==deliveryKey){
    $('downloads').dataset.job=deliveryKey;
    const entries=[];
    if(model)entries.push(Object.assign(link('模型 GLB · r'+model.revision,model.glbUrl),
      {download:'Arachne-r'+model.revision+'.glb'}));
    if(textures){
      const packed=textureExportPresets[textures.texturePreset]?.files;
      entries.push(Object.assign(link('工程与贴图 ZIP · r'+textures.revision+(packed?' · '+textureExportPresets[textures.texturePreset].label:''),
        textures.packageUrl),{download:'Arachne-r'+textures.revision+'-'+(packed?textures.texturePreset:'textures')+'.zip'}));
    }
    if(delivered){
      const name=`Arachne-r${delivered.revision}`;
      entries.push(Object.assign(link('交付 ZIP · r'+delivered.revision,delivered.packageUrl),{download:name+'.zip'}));
      if(delivered.glbUrl)entries.push(Object.assign(link('模型 GLB',delivered.glbUrl),{download:name+'.glb'}));
      if(delivered.materialUrl)entries.push(deliveryLink('材质清单',delivered.materialUrl));
      if(delivered.renderUrl)entries.push(deliveryLink('渲染 PNG',delivered.renderUrl));
      if(delivered.render?.textureSampling?.reduced)
        entries.push(element('span','贴图已降级至最大 '+delivered.render.textureSampling.atlas.join(' × ')));
      if(delivered.outputUrl)entries.push(Object.assign(link('OpenEXR',delivered.outputUrl),{download:name+'.exr'}));
      if(delivered.passesUrl)entries.push(Object.assign(link('通道 EXR',delivered.passesUrl),{download:name+'-Passes.exr'}));
      entries.push(deliveryLink('交付校验报告',delivered.validationUrl));
    }
    $('downloads').replaceChildren(...(entries.length?entries:[element('small','尚无导出')]));
  }
}
function deliveryLink(text,url){
  const node=link(text,url);node.target='_blank';return node;
}
const cliNotice=$('cli-material-notice'),cliText=cliNotice.querySelector('output'),cliLocate=cliNotice.querySelector('[data-locate]'),cliUndo=cliNotice.querySelector('[data-undo]');
const workbenchStatus=$('status');
new MutationObserver(()=>{workbenchStatus.title=workbenchStatus.textContent;})
  .observe(workbenchStatus,{childList:true,characterData:true,subtree:true});
let cliEvents=null,cliReceipt=null,observedReceipt=null,cliFlashTimer=null;
function flashCliLayer(layerId){
  if(!layerId)return;
  clearTimeout(cliFlashTimer);
  const selector=`[data-layer-id="${CSS.escape(layerId)}"],[data-material-layer-id="${CSS.escape(layerId)}"]`;
  const rows=[...document.querySelectorAll(selector)];
  for(const row of rows){
    row.removeAttribute('data-cli-flash');
    void row.offsetWidth;
    row.setAttribute('data-cli-flash','');
    row.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  if(rows.length)cliFlashTimer=setTimeout(()=>{for(const row of rows)row.removeAttribute('data-cli-flash');},2400);
}
function clearCliReceipt(){
  cliReceipt=observedReceipt=null;cliNotice.hidden=true;cliNotice.querySelector('details').open=false;
}
function syncCliReceipt(){
  if(!cliReceipt)return;
  if(doc.id!==cliReceipt.project||doc.revision>cliReceipt.revision){clearCliReceipt();return;}
  const ready=doc.revision===cliReceipt.revision;
  cliLocate.disabled=!ready;
  if(cliUndo)cliUndo.disabled=!ready||busy;
  if(!ready||observedReceipt===cliReceipt)return;
  const receipt=observedReceipt=cliReceipt;
  showCliChange(receipt,'正在更新材质视口');
  flashCliLayer(receipt.layerId);
  areaSystem?.observeMaterialFrame(receipt,phase=>{
    if(cliReceipt===receipt)showCliChange(receipt,phase);
  });
}
function showCliChange(receipt,phase){
  const values=receipt.changes.map(({field,before,after})=>(names[field.split('.')[1]]??field)+' '+before+' → '+after);
  cliText.title=cliText.textContent=['CLI 已修改 '+receipt.slot+' / '+receipt.layer,values.join('，'),phase].filter(Boolean).join(' · ');
}
function watchCliEdits(){
  cliEvents?.close();const events=cliEvents=new EventSource(route()+'/material-events?since='+doc.revision);
  events.onmessage=event=>{
    const receipt=JSON.parse(event.data);
    if(events!==cliEvents||receipt.project!==doc.id||receipt.revision<doc.revision)return;
    cliReceipt=receipt;cliNotice.hidden=false;cliNotice.querySelector('details').open=false;
    const checks=[receipt.otherSlotsUnchanged&&'其他材质槽未改动',receipt.maskUnchanged&&'目标图层蒙版未改动'].filter(Boolean);
    cliNotice.querySelector('details span').textContent='已回读正式工程 r'+receipt.revision+' · '+checks.join(' · ');
    showCliChange(receipt,'正在更新工作台');syncCliReceipt();
    if(doc.revision<receipt.revision)void pollProject();
  };
}
cliNotice.querySelector('[data-dismiss]').onclick=clearCliReceipt;
cliLocate.onclick=()=>{
  if(!cliReceipt||doc.revision!==cliReceipt.revision)return;
  if(busy||hasActiveEdits()||!areaSystem?.revealMaterialLayer(cliReceipt.slot,cliReceipt.layerId)){
    $('status').textContent='暂时无法定位图层，请先结束当前编辑';return;
  }
  requestAnimationFrame(()=>flashCliLayer(cliReceipt?.layerId));
};
if(cliUndo)cliUndo.onclick=()=>{
  if(!cliReceipt||doc.revision!==cliReceipt.revision||busy||hasActiveEdits())return;
  $('undo')?.click();
};
window.addEventListener('pagehide',()=>cliEvents?.close());
window.addEventListener('pageshow',event=>{if(event.persisted&&doc)watchCliEdits();});
function applyDocumentUpdate(nextDoc,{checkCheckpoint=false}={}){
  if(!doc||!nextDoc||nextDoc.id!==doc.id||nextDoc.revision<doc.revision)return false;
  const changed=doc.revision!==nextDoc.revision;
  if(changed){
    approvedPreviewId=null;
    snapshotTag=null;
    if(checkCheckpoint&&!checkpointSaving)void refreshSaveCheckpoint();
  }
  const previousLayers=doc.paint.layers;
  doc=nextDoc;
  if(changed){
    const active=layer(),parent=active&&layerParent(active);
    const retained=doc.paint.layers.filter(item=>selection.has(item.id)&&(!active||layerParent(item)===parent)).map(item=>item.id);
    if(retained.length!==selection.size){
      // Undoing an inserted layer should leave its folder ready for the next swatch.
      const removed=!active&&selection.size===1&&paintTarget==='material'?selected:null;
      let parentId=previousLayers.find(item=>item.id===selected)?.parentId;
      while(!retained.length&&parentId){
        if(doc.paint.layers.some(item=>item.id===parentId))retained.push(parentId);
        else parentId=previousLayers.find(item=>item.id===parentId)?.parentId;
      }
      setSelection(retained,{current:active?.id});
      displacedLayer=removed;
    }
    if(viewportReady())viewport.syncDocument(doc);
    modeler.syncDocument();
    render();
  }else renderJobs();
  schedulePreview(changed);
  return true;
}
async function refresh({signal}={}){
  if(!doc)return;
  const {revision}=doc,generation=projectGeneration,sequence=++refreshSequence;
  const headers=snapshotTag?.revision===revision?{'If-None-Match':snapshotTag.value}:{};
  const response=await fetch(route()+'?knownRevision='+revision+'&jobProgress=1',{headers,cache:'no-store',signal});
  if(generation!==projectGeneration||sequence<appliedRefresh)return;
  if(response.status===304){appliedRefresh=sequence;await refreshGeometry();return;}
  const {document,jobs:next,jobProgress}=await responseJson(response);
  const returnedRevision=document?.revision??revision;
  if(generation!==projectGeneration||sequence<appliedRefresh||returnedRevision<doc.revision)return;
  let updatedJob;
  if(jobProgress){
    if(snapshotTag?.value!==headers['If-None-Match'])return;
    const index=jobs.findIndex(job=>job.id===jobProgress.id&&job.status==='running');
    if(index<0){snapshotTag=null;return;}
    updatedJob=jobs[index]={...jobs[index],progress:jobProgress.progress,updated:jobProgress.updated};
  }else jobs=next;
  appliedRefresh=sequence;
  const value=response.headers.get('etag');
  snapshotTag=value?{revision:returnedRevision,value}:null;
  if(updatedJob?.type==='paint-render'){
    // A sampling delta changes neither the project revision nor saved outputs.
    renderSamplingProgress(updatedJob);
    schedulePreview();
    return refreshGeometry();
  }
  if(document)applyDocumentUpdate(document,{checkCheckpoint:true});
  else{renderJobs();schedulePreview(false);}
  await refreshGeometry();
}
async function refreshGeometry(){
  if(doc.modeling?.steps?.length||Object.keys(doc.paint.surfaceBindings||{}).some(key=>key!=='original')){
    const revision=doc.revision,generation=projectGeneration,geometry=await api(route()+'/model-state');
    if(generation===projectGeneration&&doc.revision===revision)showGeometryStatus(geometryStatusNodes,geometry);
  }else showGeometryStatus(geometryStatusNodes,null);
}
let lightRunQueue=Promise.resolve();
async function run(action,errorOutput=null,{backgroundStroke=false,lightweight=false}={}){
  if(lightweight){
    const task=lightRunQueue.then(()=>runNow(action,errorOutput,{backgroundStroke:false,lightweight:true}));
    lightRunQueue=task.catch(()=>{});
    return task;
  }
  return runNow(action,errorOutput,{backgroundStroke,lightweight:false});
}
async function runNow(action,errorOutput=null,{backgroundStroke=false,lightweight=false}={}){
  if(busy)return;
  if(savingImageStroke){
    if(errorOutput!==false)(errorOutput||$('status')).textContent='正在保存笔触，请稍后再试';
    return false;
  }
  if(surfaceTools.isEditing()||modelMarquee||modeler.isDragging()||uvSelection.isDragging())return false;
  if(maskEditor.isOpen()){ $('mask-status').textContent='请先保存或取消当前蒙版';return; }
  const focusedProperties=document.activeElement?.closest('form[data-material-properties]');
  if(backgroundStroke){
    savingImageStroke=true;
  }else if(!lightweight){
    busy=true;$('status').textContent='';$('delivery-error').textContent='';
    syncBusyControls();
  }
  try{
    const result=await action();
    const returnedDoc=result&&typeof result==='object'&&result.id===doc?.id&&Number.isInteger(result.revision)&&result.paint?result:null;
    if(returnedDoc){
      applyDocumentUpdate(returnedDoc);
      void refreshGeometry();
    }else{
      await refresh();
    }
    return true;
  }
  catch(error){
    if(error.status===409)await refresh();
    if(errorOutput!==false)(errorOutput||$(!doc?'welcome-error':$('delivery-dialog').open?'delivery-error':'status')).textContent=error.message;
    return false;
  }
  finally{
    if(backgroundStroke){
      savingImageStroke=false;
    }else if(!lightweight){
      busy=false;syncBusyControls();
    }
    surfaceTools.render();uvSelection.sync();areaSystem?.sync();
    if(!lightweight&&document.activeElement===document.body&&focusedProperties?.getClientRects().length)focusedProperties.focus({preventScroll:true});
  }
}
async function projects(){
  return (await api('/api/projects')).filter(project=>project.workflowType==='pbr_paint');
}
function readSaveCheckpoint(id){
  return api('/api/projects/'+id+'/paint/save-checkpoint',undefined,AbortSignal.timeout(checkpointReadDelay));
}
async function load(id,{initialLayer}={}){
  if(checkpointSaving||hasPendingProjectWrites())throw Error('正在保存工程，请稍后再切换');
  if(areaSystem?.strokeSaveStatus().some(item=>item.pending))throw Error('请先保存或放弃待保存的笔触，再切换工程');
  if(maskEditor.isOpen())throw Error('请先保存或取消当前蒙版');
  if(!/^[\w-]{1,100}$/.test(id))throw Object.assign(Error('工程 ID 无效'),{status:400});
  const url='/api/projects/'+encodeURIComponent(id);
  let next=await api(url);
  if(next.workflowType!=='pbr_paint')throw Error('请选择涂装工程');
  if(!next.paint.workingColorSpace)next=await api(url+'/paint/working-color-space',{});
  let snapshot=null,readError='';
  try{snapshot=await readSaveCheckpoint(id);}
  catch(error){readError=error.message;}
  checkpoint=snapshot;checkpointError='';nextAutoSave=0;
  checkpointRead=null;checkpointReadError=readError;nextCheckpointRead=performance.now()+checkpointReadDelay;
  replaceProjection=null;
  modeler.close();
  uvSelection.clear();
  setModelMarquee(false);
  uvPin=null;setUVLocateMode(false);
  isolatedLayerId=null;
  setTextPlacement(false);
  clearTimeout(autoTimer);
  liveView.clear();
  doc=next;projectGeneration++;snapshotTag=null;projectSaveErrors.delete(id);clearCliReceipt();watchCliEdits();
  setLayerSearch(false,false);
  pendingBackupId=null;
  collapsedFolders=new Set();
  try{
    const stored=JSON.parse(localStorage.getItem('arachne-paint-folders-'+id));
    if(Array.isArray(stored))collapsedFolders=new Set(stored);
  }catch{}
  let savedTarget;try{savedTarget=JSON.parse(localStorage.getItem('arachne-material-target:'+id));}catch{}
  const active=initialLayer===undefined&&!savedTarget?layerChildren(next.paint.layers,null).at(-1):
    next.paint.layers.find(item=>item.id===(initialLayer??savedTarget?.layerId));
  setSelection(active?[active.id]:[],{followMaterial:initialLayer!==undefined});
  if(initialLayer===undefined&&savedTarget?.target==='mask'&&active&&hasLayerMask(active))paintTarget='mask';
  selectedAsset=null;jobs=[];$('asset-search').value='';setSelectValue($('compare-preview'),'');inspectChannel=false;viewport.setUnlit(false);resetUV();textureKey='';approvedPreviewId=null;
  updateProjectUrl();
  rememberWorkbenchSession();
  setSelectValue($('source'),'live');surfaceTools.setMode('orbit');
  render();
  showView(view);
  if(usesLegacyBlend(next)){
    $('legacy-model-message').textContent=legacyBlendNotice;
    $('legacy-model-dialog').showModal();
  }
}
function canOpenProjectDialog(){
  if(checkpointSaving||hasPendingProjectWrites()||areaSystem?.strokeSaveStatus().some(item=>item.pending))return false;
  return !busy&&!hasActiveEdits()&&!document.querySelector('dialog[open]');
}
const projectDialog=$('project-dialog');
$('open-project-details').onclick=()=>{
  if(!doc||!canOpenProjectDialog())return;
  renderProjectState();document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);projectDialog.showModal();
};
$('close-project-dialog').onclick=()=>projectDialog.close();
const projectCopy=$('project-copy-dialog'),copyName=$('project-copy-name'),copySave=$('save-project-copy');
const copyClose=$('close-project-copy'),copyError=$('project-copy-error');
let copySource=null,copyId=null,copyPending=false;
function openProjectCopy(){
  if(!doc||!canOpenProjectDialog())return false;
  copySource=doc.id;copyId=null;copyPending=false;
  copyName.value=doc.name.slice(0,95)+' · 副本';
  copyName.disabled=copySave.disabled=copyClose.disabled=false;
  copySave.textContent='另存并打开';
  copyError.textContent='';
  $('project-copy-source').textContent='源工程　'+doc.name;
  document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);
  projectCopy.showModal();copyName.focus();copyName.select();
  return true;
}
$('open-project-copy').onclick=openProjectCopy;
copyClose.onclick=()=>projectCopy.close();
projectCopy.addEventListener('cancel',event=>{if(copyPending)event.preventDefault();});
$('project-copy-form').onsubmit=async event=>{
  event.preventDefault();
  if(copyPending||doc?.id!==copySource)return;
  copyPending=copyName.disabled=copySave.disabled=copyClose.disabled=true;
  copyError.textContent='';
  copySave.textContent=copyId?'正在打开…':'正在复制…';
  try{
    const success=await run(async()=>{
      if(!copyId)copyId=(await post('save-copy',{name:copyName.value})).id;
      await load(copyId);
    },copyError);
    if(success)projectCopy.close();
  }finally{
    copyPending=copySave.disabled=copyClose.disabled=false;
    copyName.disabled=!!copyId;
    copySave.textContent=copyId?'打开副本':'另存并打开';
    if(projectCopy.open)(copyId?copySave:copyName).focus();
  }
};
const projectPicker=setupProjectPicker({list:projects,current:()=>doc?.id,open:(id,error)=>run(()=>load(id),error),canOpen:canOpenProjectDialog});
$('open-projects').onclick=projectPicker;
setupCommandPicker({canOpen:canOpenProjectDialog});
setupPaintColorPicker();
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.repeat||compositionKey(event))return;
  const picker=event.key==='Escape'&&document.querySelector('.workbench-picker[open]');
  if(picker){
    event.preventDefault();event.stopPropagation();
    if(typeof picker.requestClose==='function')picker.requestClose();
    else if(picker.dispatchEvent(new Event('cancel',{cancelable:true})))picker.close();
    return;
  }
  if(event.altKey||!(event.metaKey||event.ctrlKey))return;
  const key=event.key.toLowerCase();
  if(key==='s'&&!event.shiftKey&&window.arachneNativeHost?.command('save')){
    event.preventDefault();event.stopPropagation();return;
  }
  const opened=event.shiftKey&&key==='s'?openProjectCopy():!event.shiftKey&&key==='o'&&projectPicker();
  if(opened){event.preventDefault();event.stopPropagation();}
},true);
const updatedGlb=$('updated-glb-file');
let updateOrigin=null;
$('update-project-model').onclick=()=>{
  if(!canOpenProjectDialog()){
    $('status').textContent='请先完成当前编辑或待保存的笔触';return;
  }
  document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);
  updateOrigin={id:doc.id,revision:doc.revision};
  updatedGlb.value='';
  updatedGlb.click();
};
updatedGlb.onchange=async()=>{
  const file=updatedGlb.files[0],origin=updateOrigin;
  if(!file||!origin)return;
  if(origin.id!==doc?.id||!canOpenProjectDialog()){
    $('status').textContent='请结束当前操作后重新选择模型';return;
  }
  const saved=await run(async()=>{
    $('status').textContent='正在核对模型、材质槽和原 UV…';
    await responseJson(await fetch('/api/projects/'+origin.id+'/paint/update-glb?revision='+origin.revision,{
      method:'POST',headers:{'Content-Type':'model/gltf-binary'},body:file
    }));
  });
  if(saved)$('status').textContent='工程模型已更新 · 可撤销';
};

historyPanel=setupPaintHistory({anchor:$('project-history-button'),trigger:$('open-history'),panel:$('history-dialog'),read:()=>doc,load:id=>api('/api/projects/'+id+'/paint/history'),canEdit:()=>!busy&&!modeler.isDragging()&&!surfaceTools.isEditing()&&!uvSelection.isDragging()&&!uvSelection.isTransforming(),
  restore:(direction,steps,origin)=>travelWithLayerSelection(()=>run(async()=>{
    if(doc.id!==origin.id)throw Error('当前工程已切换');
    const restored=await api('/api/projects/'+origin.id+'/paint/'+direction,{revision:origin.revision,steps});
    approvedPreviewId=null;
    return restored;
  },$('history-error')))});
const newPaintDialog=$('new-paint-dialog'),importDialog=$('paint-import-dialog');
setupProjectFiles({canOpen:canOpenProjectDialog,notice:message=>$('status').textContent=message,
  create:(name,model,error,material,modelTemplate,preserveTextures,upAxis,workingColorSpace)=>run(async()=>{
    const options=new URLSearchParams({name,workingColorSpace,...(material==null?{}:{material}),...(!preserveTextures?{textures:'blank'}:{})});
    let project;
    if(model&&model.format!=='glb'){
      const files=new FormData();
      files.append('model',model.file);
      for(const file of model.attachments)files.append('attachment',file);
      if(model.format==='obj')options.set('up',upAxis);
      project=await responseJson(await fetch('/api/projects/'+model.format+'-import?'+options,{method:'POST',body:files}));
    }else if(model){
      project=await responseJson(await fetch('/api/projects/model-import?'+options,{
        method:'POST',headers:{'Content-Type':'model/gltf-binary'},body:model.file
      }));
    }else project=await api('/api/projects',{workflowType:'pbr_paint',name,modelTemplate,workingColorSpace});
    await load(project.id,{initialLayer:model?project.paint.layers[0]?.id:undefined});
  },error),
  restore:(archive,error)=>run(async()=>{
    const response=await fetch('/api/projects/paint-import',{method:'POST',
      headers:{'Content-Type':'application/zip'},body:archive});
    const project=await responseJson(response);
    await load(project.id);
  },error)
});
$('create-paint-backup').onclick=()=>run(async()=>{
  const job=await post('backup',{requestId:crypto.randomUUID()});
  pendingBackupId=job.id;
  $('status').textContent='正在生成工程副本…';
});
stackBlank.onclick=()=>{setSelection();render();areaSystem?.materialSelectionChanged();};
$('exit-mask-inspection').onclick=clearMaterialInspection;
function saveCollapsedFolders(){
  try{localStorage.setItem('arachne-paint-folders-'+doc.id,JSON.stringify([...collapsedFolders]));}catch{}
}
function selectedParent(){
  const active=layer();
  return active?.kind==='group'&&selection.size===1?active.id:active?layerParent(active):null;
}
function selectedFolder(){
  const id=selectedParent();
  return id==null?null:doc.paint.layers.find(layer=>layer.id===id);
}
function fillDestination(action='创建填充层'){
  const folder=selectedFolder(),owner=lockOwner(folder);
  return {parentId:folder?.id??null,locked:!!owner,description:owner?
    '「'+owner.name+'」已锁定，可拖到其他位置':
    (folder?'在「'+folder.name+'」顶部':'在图层栈顶部')+action};
}
function captureLayerReveal(){
  const view=areaSystem?.layerPlacementView(),query=view?.filterText();
  return (id,parentId)=>{
    if(!view||areaSystem.layerPlacementView()!==view||view.filterText()!==query)return;
    // An independent layer tree can keep its target selected under folded ancestors.
    while(parentId){
      view.openFolder(parentId);
      parentId=doc.paint.layers.find(folder=>folder.id===parentId)?.parentId;
    }
    view.revealPlaced(id);
  };
}
async function travelWithLayerSelection(travel){
  const id=displacedLayer,projectId=doc.id;
  if(!id||doc.paint.layers.some(item=>item.id===id))return travel();
  const reveal=captureLayerReveal(),result=await travel();
  if(result&&doc?.id===projectId&&displacedLayer===id){
    const restored=doc.paint.layers.find(item=>item.id===id);
    if(restored){
      setSelection([id],{followMaterial:false});render(true);areaSystem?.materialSelectionChanged();
      reveal(id,layerParent(restored));
    }
  }
  return result;
}
function prepareSmartApply(){
  const projectId=doc.id,generation=layerSelectionGeneration,reveal=captureLayerReveal();
  return id=>{
    if(doc?.id!==projectId||generation!==layerSelectionGeneration)return;
    setSelection([id]);render(true);areaSystem?.materialSelectionChanged();
    reveal(id,layerParent(layer()));
  };
}
async function applyLibraryFill(id){
  const before=doc,{parentId,locked,description}=fillDestination();
  if(locked){$('status').textContent=description;return false;}
  const reveal=captureLayerReveal();
  const saved=await run(()=>selectNewLayers([libraryFill(before.paint,id,{parentId})]));
  if(saved&&doc.id===before.id&&selected&&!before.paint.layers.some(layer=>layer.id===selected))reveal(selected,parentId);
  return saved;
}
function materialLayerOperation(kind){
  const target=kind==='fill'?libraryUI.visibleTarget():null;
  const operation={op:'add',kind,parentId:selectedParent()};
  if(kind==='paint')operation.patch={name:'材质绘制层'};
  if(target?.library==='materials'){
    return libraryFill(doc.paint,target.id,{parentId:selectedParent()});
  }
  return operation;
}
function addAndSelect(...operations){return selectNewLayers(operations,layerPlacementView);}
async function selectNewLayers(operations,view){
  const query=view?.filterText();
  const id=doc.id,generation=layerSelectionGeneration,ids=new Set(doc.paint.layers.map(l=>l.id));
  const next=await command(operations);
  if(doc?.id!==id||layerSelectionGeneration!==generation)return next;
  const added=next.paint.layers.filter(l=>!ids.has(l.id));
  if(added.length){
    const addedIds=new Set(added.map(l=>l.id));
    const roots=added.filter(l=>!addedIds.has(layerParent(l)));
    setSelection(roots.map(l=>l.id));
    const parentId=layerParent(roots[0]);
    if(parentId)view?.openFolder(parentId);
    const reveal=query?.trim()&&view.filterText()===query;
    if(doc.revision===next.revision)render();
    else if(reveal)applyDocumentUpdate(next);
    if(reveal&&doc.revision===next.revision)view.revealPlaced(selected);
  }
  return next;
}
function groupSelection(){return addAndSelect({op:'group',ids:[...selection]});}
function duplicateSelection(){return addAndSelect(...[...selection].map(id=>({op:'duplicate',id})));}
$('add-folder').onclick=()=>run(()=>addAndSelect(materialLayerOperation('group')));
$('fill').onclick=()=>run(()=>addAndSelect(materialLayerOperation('fill')));
$('paint-layer').onclick=()=>run(async()=>{
  const id=doc.id,existing=new Set(doc.paint.layers.map(layer=>layer.id));
  const result=await addAndSelect(materialLayerOperation('paint'));
  const created=result.paint.layers.find(layer=>!existing.has(layer.id));
  await refresh();
  if(doc?.id===id&&created?.id===selected){
    if(areaSystem)areaSystem.openMaterialPainting();
    else activateSurface('paint');
  }
});
async function createDecal(image,position={}){
  const asset=doc.paint.assets[image];
  if(!asset)throw Error('先导入 PNG 素材');
  await addAndSelect({op:'add',kind:'decal',parentId:selectedParent(),patch:{image,name:asset.name,...position}});
}
function addCanvasImage(image,x=.5,y=.5){
  return run(async()=>{
    if(workArea!=='drawing'||uvSelection.isTransforming())return;
    setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
    await createDecal(image,{space:'uv',x,y,scale:.25});
  });
}
$('uv-add-image').onclick=()=>{if(selectedAsset){if(areaSystem)void areaSystem.addImageAsset(selectedAsset).catch(error=>$('status').textContent=error.message);else void addCanvasImage(selectedAsset);}};
async function validateSurfacePlacement(hit){
  const response=await fetch(route()+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,pickUv:[hit.u,hit.v]})});
  if(response.status===204)throw Object.assign(Error('工程已更新，请重新放置贴花'),{status:409});
  if(!response.ok)throw Error((await response.json()).error);
  const [code]=new Uint8Array(await response.arrayBuffer());
  if(code!==0)throw Error(({1:'这个落点属于保护区',2:'这个落点与其他表面共享 UV',3:'这个落点没有可写的原 UV'})[code]||'无法验证落点');
}
async function placeSurfaceAsset(image,projector,hit){
  await validateSurfacePlacement(hit);
  await createDecal(image,{projector});activateSurface('orbit');
}
async function replaceSurfaceProjection(projector,hit){
  const target=replaceProjection;
  if(!target||doc?.id!==target.projectId||doc.revision!==target.revision||selected!==target.layerId)
    throw Error('工程或选中图层已变化，请重新选择放置');
  const layer=doc.paint.layers.find(layer=>layer.id===target.layerId);
  if(!layer?.projector)throw Error('请选择三维贴花层');
  await validateSurfacePlacement(hit);
  await api(route()+'/commands',{revision:target.revision,operations:[{op:'update',id:target.layerId,
    patch:{projector:{...layer.projector,center:projector.center,normal:projector.normal,up:projector.up}}}]});
  replaceProjection=null;activateSurface('orbit');$('status').textContent='';
}
$('decal').onclick=()=>{
  if(!doc||busy||maskEditor.isOpen())return;
  replaceProjection=null;
  placeImage=selectedAsset||Object.keys(doc.paint.assets).at(-1);
  if(!placeImage){$('status').textContent='先导入 PNG 素材';return;}
  activateSurface('place');
};
$('asset-search').oninput=renderAssets;
function updateProjectUrl(){
  const params=new URLSearchParams({project:doc.id});
  history.replaceState(null,'','/paint.html?'+params);
}
async function pngData(blob){
  if(blob.size>24*1024*1024)throw Error('PNG 不能超过 24 MiB');
  return fileBase64(blob);
}
function fileBase64(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=reject;reader.readAsDataURL(blob);
  });
}
async function importProjectMaps(files,origin){
  let result,failure;
  const ok=await run(async()=>{
    try{
      if(!origin||doc?.id!==origin.id||doc.revision!==origin.revision)throw Error('工程修订已变化，请重新选择贴图');
      const body=new FormData();
      for(const file of files)body.append('image',file);
      const response=await fetch('/api/projects/'+origin.id+'/paint/material-maps?revision='+origin.revision,{method:'POST',body});
      result=await responseJson(response);
    }catch(error){failure=error;throw error;}
  });
  if(ok!==true)throw failure||Error('请结束当前操作后再导入贴图');
  return result.uploaded;
}
async function importAsset(blob,name,placement){
  const target={id:doc.id,revision:doc.revision},data=await pngData(blob);
  if(doc.id!==target.id)throw Error('当前工程已切换');
  const {asset,document}=await api('/api/projects/'+target.id+'/paint/assets',{revision:target.revision,name,data,placement});
  if(doc.id!==target.id)throw Error('素材已保存至原工程，请重新打开原工程查看');
  selectedAsset=asset.id;$('asset-search').value='';libraryUI.showImages();
  if(doc.paint.assets[asset.id]){renderAssets();renderAssetRoles();}
  return document;
}

$('apply-asset').onclick=()=>run(()=>{
  const l=layer(),role=$('asset-role').value;
  const asset=doc.paint.assets[selectedAsset];
  if(!role||!asset)return;
  if(role==='newMaskedFill'){
    if(!canAddLayer())return;
    return addAndSelect({op:'add',kind:'fill',parentId:selectedParent(),patch:{
      name:asset.name.replace(/\.png$/i,'').trim()||'蒙版填充层',mask:asset.id,maskEnabled:true
    }});
  }
  if(selection.size!==1||!l)return;
  if(role==='image'||role==='mask')return edit({[role]:selectedAsset});
  const documentMaps={...l.documentMaps};delete documentMaps[role];
  return edit({maps:{...l.maps,[role]:selectedAsset},...(l.kind==='fill'?{documentMaps}:{}),channels:{...l.channels,[role]:true}});
});
$('upload').onchange=()=>run(async()=>{
  const file=$('upload').files[0];if(!file)return;
  await importAsset(file,file.name);$('upload').value='';
});
for(const id of ['undo','redo','preview'])$(id).onclick=()=>{
  if(areaSystem&&id!=='preview')areaSystem.travelHistory(id);
  else if(workArea==='modeling'&&id!=='preview')modeler.travel(id);
  else if(id==='preview')void run(()=>post(id,{requestId:crypto.randomUUID()}));
  else void travelWithLayerSelection(()=>run(()=>post(id,{requestId:crypto.randomUUID()})));
};
function schedulePreview(reset=false){
  if(reset){clearTimeout(autoTimer);autoTimer=null;}
  if(!doc||!$('auto-preview').checked||autoTimer!==null||current()||
     jobs.some(j=>isPreview(j)&&(j.revision===doc.revision||['queued','running'].includes(j.status))))return;
  const projectId=doc.id,revision=doc.revision;
  autoTimer=setTimeout(()=>{
    autoTimer=null;
    if(doc?.id!==projectId||doc.revision!==revision||!$('auto-preview').checked||busy||polling||
       jobs.some(j=>isPreview(j)&&(j.revision===revision||['queued','running'].includes(j.status))))return;
    void run(()=>post('draft',{requestId:'auto-paint-'+revision}));
  },700);
}
$('auto-preview').onchange=()=>schedulePreview(true);
const uvNudgeKeys={arrowleft:[-1,0],arrowright:[1,0],arrowup:[0,-1],arrowdown:[0,1]};
const numpadDirections=new Set(['front','back','left','right','top','bottom']);
function navigateViewport(event){
  if(!event.target.matches('#viewport > canvas')||$('viewport').hidden||!viewportReady()||
     surfaceTools.isEditing()||modeler.isDragging()||modelMarquee)return;
  const command=navigationCommand(event);
  if(!command)return;
  if(numpadDirections.has(command))viewport.direction(command);
  else if(command==='projection')viewport.projection(!viewport.getState().orthographic);
  else if(command==='focus'){
    if(workArea!=='modeling'||!modeler.frameSelection())viewport.focusSelected();
  }else if(command==='local'){
    if(workArea!=='modeling'||!modeler.toggleLocalView())return;
  }else if(command==='zoomIn'||command==='zoomOut')viewport.navigate('zoom',command==='zoomIn'?.82:1/.82);
  else viewport.navigate(command);
  event.preventDefault();
}
document.addEventListener('keydown',event=>{
  if(compositionKey(event))return;
  if(areaSystem&&!areaSystem.legacyKeyboard(event))return;
  if(!doc||historyPanel?.isOpen()||assetViewer.isOpen||paintTextEditor.isOpen||newPaintDialog.open||importDialog.open||$('mask-editor').open||$('delivery-dialog').open||$('settings-dialog').open||projectDialog.open||event.defaultPrevented||
     event.target.closest?.('input,textarea,select,.custom-select,[contenteditable]'))return;
  const key=event.key.toLowerCase();
  if(key==='escape'&&locatingUV){event.preventDefault();setUVLocateMode(false);return;}
  if(key==='escape'&&marqueeArmed){event.preventDefault();setModelMarquee(false);return;}
  if(modelMarquee)return;
  if(workArea==='drawing'&&!event.altKey&&!event.metaKey&&!event.ctrlKey&&uvNudgeKeys[key]&&
     event.target.closest?.('#uv-view,#uv-transform-options')&&
     uvSelection.nudge(...uvNudgeKeys[key],event.shiftKey?10:1)){
    event.preventDefault();return;
  }
  if(event.repeat)return;
  if((event.code.startsWith('Numpad')||laptopViewCommand(event))&&workArea!=='drawing'){navigateViewport(event);return;}
  if(workArea==='modeling'&&event.code==='KeyH'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!$('viewport').hidden){
    if(event.altKey?modeler.showAll():modeler.hideSelection())event.preventDefault();
    return;
  }
  if(event.altKey){
    if(workArea==='drawing'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&
       ['Backspace','Delete'].includes(event.code)&&event.target.closest?.('#uv-view,#uv-selection-options')&&
       uvSelection.fill('material'))event.preventDefault();
    return;
  }
  if(workArea==='drawing'){
    if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&['x','d'].includes(key)){
      event.preventDefault();changePaintColors(target=>key==='x'?paintColors.swap(target):paintColors.reset(target));return;
    }
    if((event.metaKey||event.ctrlKey)&&['0','1','=','+','-'].includes(key)){
      event.preventDefault();
      if(key==='0')resetUV();else if(key==='1')actualUV();else zoomUV(key==='-'?.8:1.25);
      return;
    }
    if(key==='z'&&!event.metaKey&&!event.ctrlKey){event.preventDefault();setUVZoomTool(true);return;}
    if((event.metaKey||event.ctrlKey)&&key==='a'&&uvSelection.selectAll()){event.preventDefault();return;}
    if(((event.metaKey||event.ctrlKey)?key==='t':key==='v'&&!event.shiftKey)&&uvSelection.start()){
      event.preventDefault();return;
    }
    if((event.metaKey||event.ctrlKey)&&key==='d'&&uvSelection.hasSelection()){
      event.preventDefault();uvSelection.clear();return;
    }
    if(key==='enter'&&uvSelection.isTransforming()){event.preventDefault();void uvSelection.apply();return;}
    if((key==='delete'||key==='backspace')&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&
       event.target.closest?.('#uv-view,#uv-selection-options')&&uvSelection.erase()){
      event.preventDefault();return;
    }
    if(key==='escape'){
      if(uvZoomTool){event.preventDefault();setUVZoomTool(false);return;}
      if(placingText){event.preventDefault();setTextPlacement(false);return;}
      if(uvSelection.cancel()){event.preventDefault();return;}
      if(uvSelection.hasSelection()){event.preventDefault();uvSelection.clear();return;}
    }
    if(key==='m'&&!event.metaKey&&!event.ctrlKey){event.preventDefault();uvSelection.choose();return;}
    if(key==='l'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey){event.preventDefault();uvSelection.choose('lasso');return;}
    if(key==='t'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&chooseTextTool()){
      event.preventDefault();return;
    }
  }
  if(key==='escape'&&!modeler.cancelTransform()){if(replaceProjection)$('status').textContent='';replaceProjection=null;surfaceTools.cancel();}
  if((event.metaKey||event.ctrlKey)&&key==='z'){
    event.preventDefault();$(event.shiftKey?'redo':'undo').click();return;
  }
  if(key==='f2'&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&selection.size===1&&startLayerRename(selected)){
    event.preventDefault();return;
  }
  if((event.metaKey||event.ctrlKey)&&['g','d','j'].includes(key)&&selection.size&&workArea!=='modeling'&&!uvSelection.isTransforming()){
    event.preventDefault();void run(key==='g'?groupSelection:duplicateSelection);return;
  }
  if(event.metaKey||event.ctrlKey||event.shiftKey)return;
  if(workArea==='modeling'&&modeler.isDragging())return;
  if(workArea==='modeling'&&key==='/'&&!$('viewport').hidden&&modeler.toggleLocalView()){
    event.preventDefault();return;
  }
  if(workArea==='modeling'&&key==='.'&&!$('viewport').hidden&&modeler.frameSelection()){
    event.preventDefault();return;
  }
  if(workArea==='modeling'&&key==='tab'&&event.target.matches('#viewport > canvas')){
    event.preventDefault();modeler.toggleMode();return;
  }
  if(workArea==='modeling'&&key==='b'&&toggleModelMarquee()){
    event.preventDefault();return;
  }
  const modelTool={g:'translate',r:'rotate',s:'scale'}[key];
  if(workArea==='modeling'&&modelTool){
    event.preventDefault();modeler.setTool(modelTool);return;
  }
  if(workArea==='modeling'&&!$('viewport').hidden&&$('model-mode').value==='edit'&&['1','2','3'].includes(key)){
    event.preventDefault();modeler.setElement(['vertex','edge','face'][Number(key)-1]);return;
  }
  const viewKey={'1':'three','2':'uv','3':'split'}[key];
  if(viewKey&&workArea!=='drawing'){event.preventDefault();showView(viewKey);}
  if(key==='f'){event.preventDefault();fitView();}
  if(workArea==='modeling')return;
  if(workArea==='drawing'&&event.code==='Space'&&(uvPointerInside||event.target===$('uv-view'))&&
     !surfaceTools.isEditing()&&!uvSelection.isDragging()){
    event.preventDefault();uvHandHeld=true;$('uv-view').classList.add('hand-held');return;
  }
  const brushKey=workArea==='drawing'?drawingToolKey(event,preferences.bindings):key;
  if(brushKey==='h'){event.preventDefault();activateSurface('orbit');}
  if(brushKey==='b'&&(layer()?.kind==='paint'||paintTarget==='mask'&&layer())){
    event.preventDefault();chooseBrush(false);
  }
  if(brushKey==='e'&&(layer()?.kind==='paint'||paintTarget==='mask'&&layer())){
    event.preventDefault();chooseBrush(true);
  }
  if(key==='4'&&workArea==='material'&&layer()){event.preventDefault();activateSurface('fill');}
  if(key==='x')surfaceTools.invertInk();
  if(key==='l'&&workArea==='material'&&['paint','mask'].includes($('viewport').dataset.tool)){event.preventDefault();surfaceTools.toggleMirror();}
  if(['i','p'].includes(key)&&layer()?.kind==='paint'){event.preventDefault();activateSurface('sample');}
  if(['[',']'].includes(key)&&surfaceTools.adjustRadius(key==='['?-1:1,workArea==='drawing'))event.preventDefault();
});
function releaseUVHand(){uvHandHeld=false;$('uv-view').classList.remove('hand-held');}
document.addEventListener('keyup',event=>{if(event.code==='Space')releaseUVHand();});
window.addEventListener('blur',releaseUVHand);
const deliveryPreferenceKey='arachne-paint-delivery-v1';
const deliveryControls={framing:$('delivery-framing'),size:$('delivery-size'),quality:$('delivery-quality')};
const texturePresetKey='arachne-texture-output',texturePresetControl=$('delivery-texture-preset');
texturePresetControl.replaceChildren(...Object.entries(textureExportPresets).map(([value,{label}])=>new Option(label,value)));
function syncTexturePreset(value=texturePresetControl.value){
  const preset=Object.hasOwn(textureExportPresets,value)?value:'separate';
  setSelectValue(texturePresetControl,preset);
  $('delivery-texture-hint').textContent=textureExportPresets[preset].hint;
}
let savedTexturePreset;
try{savedTexturePreset=localStorage.getItem(texturePresetKey);}catch{}
syncTexturePreset(savedTexturePreset??'separate');
texturePresetControl.onchange=()=>{
  syncTexturePreset();
  try{localStorage.setItem(texturePresetKey,texturePresetControl.value);}catch{}
  $('delivery-error').textContent='';
};
function readLocalDeliveryPreferences(){
  try{return JSON.parse(localStorage.getItem(deliveryPreferenceKey));}catch{return null;}
}
const renderPreferences=createRenderPreferences(readLocalDeliveryPreferences());
const workingDeliveryPreferences=()=>renderPreferences.read(doc);
const renderSettingsListeners=new Set();
function readLocalViewportSampling(){
  try{return readViewportSampling(localStorage);}
  catch{return viewportSamplingDefaults;}
}
let viewportSampling=readLocalViewportSampling();
function setViewportSampling(value,persist=true){
  if(JSON.stringify(viewportSampling)===JSON.stringify(value))return;
  viewportSampling=value;
  if(persist)try{localStorage.setItem(viewportSamplingKey,JSON.stringify(value));}catch{}
  for(const listener of renderSettingsListeners)listener();
}
const renderResultsListeners=new Set();
function effectiveDeliveryPreferences(){
  return renderPreferences.effective(doc);
}
fillPngSpaceSelect($('delivery-png-space'));
fillExrSpaceSelect($('delivery-exr-space'));
function syncDeliveryPreferences(){
  const preferences=effectiveDeliveryPreferences(),values=deliveryEditorValues(preferences);
  const size=deliveryControls.size.querySelector('option[value="custom"]'),quality=deliveryControls.quality.querySelector('option[value="custom"]');
  size.hidden=preferences.size!=='custom';size.textContent=`${values.width} × ${values.height} · 自定义`;
  quality.hidden=preferences.quality!=='custom';quality.textContent=`${values.samples} 次采样 · 自定义`;
  for(const [key,control] of Object.entries(deliveryControls))setSelectValue(control,preferences[key]);
  $('delivery-png-space').closest('label').hidden=values.fileFormat!=='PNG';
  setSelectValue($('delivery-png-space'),values.pngSpace??'srgb');
  $('delivery-exr-space').closest('label').hidden=values.fileFormat!=='OPEN_EXR';
  setSelectValue($('delivery-exr-space'),values.exrSpace??defaultExrSpace);
  setSelectValue($('delivery-format'),values.fileFormat==='OPEN_EXR'?'exr'+(values.bitDepth??16):values.bitDepth===16?'png16':'png');
}
function changeDeliveryPreferences(change,{refresh=true,persist=true}={}){
  const before=JSON.stringify(workingDeliveryPreferences()),local=JSON.stringify(renderPreferences.local());
  change();syncDeliveryPreferences();
  const changed=before!==JSON.stringify(workingDeliveryPreferences()),next=JSON.stringify(renderPreferences.local());
  if(persist&&local!==next)try{localStorage.setItem(deliveryPreferenceKey,next);}catch{}
  if(!changed)return;
  approvedPreviewId=null;approvedRenderSettings=null;
  for(const listener of renderSettingsListeners)listener();
  $('delivery-error').textContent='';if(refresh&&doc)renderJobs();
}
function applyDeliveryPreferences(raw,options){changeDeliveryPreferences(()=>renderPreferences.set(doc,raw),options);}
syncDeliveryPreferences();
for(const [key,control] of Object.entries(deliveryControls)){
  control.onchange=()=>applyDeliveryPreferences({...workingDeliveryPreferences(),[key]:control.value});
}
$('delivery-png-space').onchange=()=>applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),{pngSpace:$('delivery-png-space').value}));
$('delivery-exr-space').onchange=()=>applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),{exrSpace:$('delivery-exr-space').value}));
$('delivery-format').onchange=()=>{
  const format=$('delivery-format').value;
  applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),format.startsWith('png')?{fileFormat:'PNG',bitDepth:format==='png16'?16:8}:
    {fileFormat:'OPEN_EXR',bitDepth:format==='exr32'?32:16}));
};
window.addEventListener('storage',event=>{
  if(event.key===viewportSamplingKey||event.key===null)setViewportSampling(readLocalViewportSampling(),false);
  if(event.key===deliveryPreferenceKey||event.key===null)
    changeDeliveryPreferences(()=>renderPreferences.setLocal(readLocalDeliveryPreferences()),{persist:false});
  if(event.key===texturePresetKey||event.key===null)syncTexturePreset(event.newValue??'separate');
});
function deliveryViewport(){return areaSystem?.deliveryViewport()||viewport;}
function visibleDeliveryCamera(){return areaSystem?!!areaSystem.deliveryViewport():workArea==='material'&&!$('viewport').hidden&&viewportReady();}
function captureRenderSettings(){
  const preferences=effectiveDeliveryPreferences();
  const camera=preferences.framing==='viewport'&&visibleDeliveryCamera()?deliveryViewport().readCamera():null;
  return captureDeliverySettings(preferences,camera,doc?.paint.renderCamera);
}
async function changeProjectCamera(save){
  if(!doc)throw Error('请先打开工程');
  if(save&&!visibleDeliveryCamera())throw Error('请先打开三维视口');
  const camera=save?deliveryViewport().readCamera():null;
  if(save&&!camera)throw Error('请等待三维模型载入');
  if(!save&&!doc.paint.renderCamera)return;
  if(save&&sameDeliveryCamera(camera,doc.paint.renderCamera)){
    applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
    return;
  }
  if(await run(()=>command([{op:'renderCamera',camera}]))&&save)
    applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
}
async function editProjectCameraLens(patch){
  const saved=doc?.paint.renderCamera;
  if(!saved)throw Error('请先保存工程的渲染相机');
  let camera=saved;
  if(patch.projection&&patch.projection!==saved.projection)camera=projectionCamera(saved,patch.projection==='orthographic');
  if(patch.fov!==undefined)camera={...camera,fov:patch.fov};
  if(patch.orthoHeight!==undefined)camera={...camera,orthoHeight:patch.orthoHeight};
  if(!sameDeliveryCamera(camera,saved))await run(()=>command([{op:'renderCamera',camera}]));
}
function renderPresetStatus(){
  if(!doc)return {saved:false,changed:false,savable:false};
  const preferences=effectiveDeliveryPreferences(),saved=doc.paint.renderPreset;
  if(preferences.framing==='viewport')return {saved:!!saved,changed:true,savable:false};
  const preset=captureRenderPreset(preferences),changed=JSON.stringify(preset)!==JSON.stringify(saved);
  return {saved:!!saved,changed,savable:changed};
}
async function changeRenderPreset(save){
  if(!doc)throw Error('请先打开工程');
  const origin=doc.id,preset=save?captureRenderPreset(effectiveDeliveryPreferences()):null;
  if(JSON.stringify(preset)===JSON.stringify(doc.paint.renderPreset??null))return;
  if(await run(()=>command([{op:'renderPreset',preset}]))&&doc?.id===origin)
    changeDeliveryPreferences(()=>renderPreferences.reset(doc));
}
async function changeRenderAppearance(patch){
  if(!doc)throw Error('请先打开工程');
  const previous=doc.paint.renderAppearance||null;
  if(patch===null&&!previous)return;
  let appearance=null;
  if(patch!==null){
    const next={...(previous||renderAppearanceDefaults),...patch};
    if(patch.viewTransform&&!renderLooks(next.viewTransform).includes(next.look))next.look='None';
    appearance=checkRenderAppearance(next);
    if(matchesRenderAppearance(appearance,previous))return;
  }
  await run(()=>command([{op:'renderAppearance',appearance}]));
}
async function changeRenderLighting(patch){
  if(!doc)throw Error('请先打开工程');
  const current=doc.paint.renderLighting||null;
  const lighting=patch===null?null:checkRenderLighting({...(current||renderLightingDefaults),...patch});
  if(JSON.stringify(lighting)===JSON.stringify(current))return;
  await run(()=>command([{op:'renderLighting',lighting}]));
}
async function changeRenderOptics(patch){
  if(!doc)throw Error('请先打开工程');
  const current=doc.paint.renderOptics||null;
  const optics=patch===null?null:checkRenderOptics({...(current||renderOpticsDefaults),...patch});
  if(JSON.stringify(optics)===JSON.stringify(current))return;
  await run(()=>command([{op:'renderOptics',optics}]));
}
async function changeRenderRegion(patch){
  if(!doc)throw Error('请先打开工程');
  const current=doc.paint.renderRegion||null;
  const region=patch===null?null:checkRenderRegion({...current,...patch});
  if(JSON.stringify(region)!==JSON.stringify(current))await run(()=>command([{op:'renderRegion',region}]));
}
async function projectCameraForViewportTool(){
  if(!doc||!areaSystem||!visibleDeliveryCamera())throw Error('请先打开三维视口');
  const projectId=doc.id;
  if(!doc.paint.renderCamera)await changeProjectCamera(true);
  if(doc?.id!==projectId||!doc.paint.renderCamera)throw Error('工程相机未保存');
  return doc.paint.renderCamera;
}
async function drawProjectRenderRegion(){
  const camera=await projectCameraForViewportTool();
  if(!await areaSystem.drawRenderRegion(camera))throw Error('请先结束当前视口操作');
  applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
}
async function pickProjectFocus(){
  const camera=await projectCameraForViewportTool();
  if(!await areaSystem.pickRenderFocus(camera))throw Error('请先结束当前视口操作');
  applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
}
const paintRenderResults=createPaintRenderResults({
  read:()=>({doc,jobs,busy}),run,post,settings:()=>deliveryEditorValues(effectiveDeliveryPreferences()),
  camera:()=>{
    const {width,height,samples,camera,maxBounces,transparent,device}=captureRenderSettings();
    return {width,height,samples,camera,maxBounces,transparent,device};
  },
  openSettings:()=>$('open-render-settings').click(),openExport:()=>$('open-delivery').click()
});
cameraBatch=setupRenderCameraBatch({
  read:()=>doc,canOpen:canOpenProjectDialog,
  settings:()=>captureDeliverySettings({...effectiveDeliveryPreferences(),framing:'auto'}),
  submit:(id,request,error)=>run(()=>api('/api/projects/'+id+'/paint/render-batch',request),error),
  onSubmitted:()=>$('open-task-monitor').click()
});
const renderResultsBridge={
  read:()=>({doc,jobs}),openJobs:paintRenderResults.open,
  subscribe(listener){renderResultsListeners.add(listener);return ()=>renderResultsListeners.delete(listener);}
};
const renderSettingsBridge={
  read:()=>deliveryEditorValues(effectiveDeliveryPreferences()),
  readViewportSampling:()=>viewportSampling,
  setViewportSampling:patch=>setViewportSampling(updateViewportSampling(viewportSampling,patch)),
  set:patch=>{
    if(patch.framing==='viewport'&&!visibleDeliveryCamera())throw Error('请先打开三维视口');
    if(patch.framing==='saved'&&!doc?.paint.renderCamera)throw Error('请先保存工程的渲染相机');
    applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),patch));
  },
  projectPreset:renderPresetStatus,saveProjectPreset:()=>changeRenderPreset(true),
  clearProjectPreset:()=>changeRenderPreset(false),
  restoreProjectPreset:()=>changeDeliveryPreferences(()=>renderPreferences.reset(doc)),
  projectCamera:()=>doc?.paint.renderCamera||null,
  viewportCamera:()=>visibleDeliveryCamera()?deliveryViewport().readCamera():null,
  saveProjectCamera:()=>changeProjectCamera(true),
  clearProjectCamera:()=>changeProjectCamera(false),
  setCameraLens:editProjectCameraLens,
  projectAppearance:()=>doc?.paint.renderAppearance||null,
  setAppearance:changeRenderAppearance,
  projectLighting:()=>doc?.paint.renderLighting||null,
  setLighting:changeRenderLighting,
  projectOptics:()=>doc?.paint.renderOptics||null,
  setOptics:changeRenderOptics,pickFocus:pickProjectFocus,
  projectRegion:()=>doc?.paint.renderRegion||null,
  setRegion:changeRenderRegion,drawRegion:drawProjectRenderRegion,
  viewProjectCamera:()=>{
    const camera=doc?.paint.renderCamera;
    if(!camera||!visibleDeliveryCamera())return;
    if(areaSystem)areaSystem.showRenderCamera(camera);
    else deliveryViewport().applyCamera(camera);
  },
  viewBookmark:camera=>areaSystem?.showRenderCamera(camera,false)??false,
  subscribe:listener=>{renderSettingsListeners.add(listener);return ()=>renderSettingsListeners.delete(listener);},
  canUseViewport:visibleDeliveryCamera,openExport:()=>$('open-delivery').click(),openRender:paintRenderResults.open,
  openBatch:cameraBatch.open
};
function syncDeliveryControls(){
  const available=visibleDeliveryCamera();
  if(deliveryControls.framing.options[1].disabled===available)deliveryControls.framing.options[1].disabled=!available;
  deliveryControls.framing.options[2].disabled=!doc?.paint.renderCamera;
  if(!available&&workingDeliveryPreferences().framing==='viewport')applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'auto'},{refresh:false});
  setSelectValue(deliveryControls.framing,effectiveDeliveryPreferences().framing);syncSelectMenu(deliveryControls.framing);
}
$('open-delivery').onclick=()=>{
  if(maskEditor.isOpen())return;
  if(areaSystem?.strokeSaveStatus().some(item=>item.pending)){
    $('status').textContent='请先保存或放弃待保存的笔触，再导出工程';
    return;
  }
  syncDeliveryControls();$('delivery-dialog').showModal();
};
$('close-delivery').onclick=()=>$('delivery-dialog').close();
$('delivery-dialog').onclose=()=>{approvedPreviewId=null;approvedRenderSettings=null;renderJobs();};
$('delivery-preview-slot').onchange=renderJobs;
$('delivery-preview-button').onclick=()=>run(()=>post('preview',{requestId:crypto.randomUUID()}));
$('retry-preview').onclick=()=>run(()=>post($('retry-preview').dataset.type==='paint-draft'?'draft':'preview',{requestId:crypto.randomUUID()}));
$('retry-export').onclick=()=>run(async()=>{
  const jobId=$('retry-export').dataset.job;
  if(!jobId)return;
  await post('export-retry',{jobId,requestId:crypto.randomUUID()});
  approvedPreviewId=null;approvedRenderSettings=null;
},$('delivery-error'));
$('cancel').onclick=()=>run(()=>{
  const active=deliveryJobs().find(job=>['queued','running'].includes(job.status));
  if(active)return post('cancel',{jobId:active.id});
});
$('export-textures').onclick=()=>run(async()=>{
  const previewId=current()?.id;
  if(previewId)await post('export-textures',{confirmed:true,previewId,texturePreset:texturePresetControl.value,requestId:crypto.randomUUID()});
},$('delivery-error'));
$('export-glb').onclick=()=>run(async()=>{
  const previewId=current()?.id;
  if(previewId)await post('export-glb',{confirmed:true,previewId,requestId:crypto.randomUUID()});
},$('delivery-error'));
$('delivery').onclick=()=>run(async()=>{
  if(!approvedPreviewId||approvedPreviewId!==current()?.id||!approvedRenderSettings)return;
  await post('export',{confirmed:true,previewId:approvedPreviewId,texturePreset:texturePresetControl.value,
    requestId:crypto.randomUUID(),settings:approvedRenderSettings});
  approvedPreviewId=null;
});
$('approved').onchange=()=>{
  approvedPreviewId=null;approvedRenderSettings=null;
  if($('approved').checked)try{
    approvedRenderSettings=captureRenderSettings();approvedPreviewId=current()?.id;
    $('delivery-error').textContent='';
  }catch(error){$('delivery-error').textContent=error.message;}
  renderJobs();
};
function fitView(){
  if(modeler.isDragging()||surfaceTools.isEditing()||modelMarquee)return;
  if(view==='uv')resetUV();
  else viewport.fit();
}
$('fit').onclick=fitView;
function renderProjection(position=selection.size===1?layer():null){
  const img=$('projection-art');
  if(view!=='projection')return;
  const guide=$('projection-guide').value,reference=$('projection-reference');
  reference.hidden=!guide;
  const guideUrl=route()+'/guide/'+guide;
  if(guide&&reference.getAttribute('src')!==guideUrl)reference.src=guideUrl;
  img.hidden=position?.kind!=='decal'||!!position.projector||position.space==='uv';
  if(img.hidden)return;
  const mask=inspectedMask()?.id===position.id;
  if(mask&&!position.mask){img.hidden=true;return;}
  const url=assetUrl(mask?position.mask:position.image);
  if(img.getAttribute('src')!==url)img.src=url;
  const original=mask?projectionGeometry:img;
  if(mask&&original.getAttribute('src')!==assetUrl(position.image))original.src=assetUrl(position.image);
  const ratio=original.naturalWidth&&original.naturalHeight?original.naturalWidth/original.naturalHeight:1;
  img.toggleAttribute('data-mask-inspection',mask);
  img.toggleAttribute('data-locked',!!lockOwner(position));
  img.alt=mask?'投影坐标蒙版':'当前贴花';
  Object.assign(img.style,{left:position.x*100+'%',top:position.y*100+'%',
    width:position.scale*Math.min(1,ratio)*100+'%',height:position.scale/Math.max(1,ratio)*100+'%',
    transform:`translate(-50%,-50%) rotate(${position.rotation}deg)`,
    opacity:mask ? .82 : position.opacity*(position.channelOpacity?.color??1),
    maskImage:position.mask&&!mask?`url("${assetUrl(position.mask)}")`:'none'});
}
function selectWorkArea(next){
  if(!Object.hasOwn(areaViews,next))return false;
  if(!doc||busy||document.querySelector('dialog[open]')||drag||modelMarquee||modeler.isDragging()||surfaceTools.isEditing()||uvSelection.isDragging()||maskEditor.isOpen()||$('delivery-dialog').open||$('settings-dialog').open)return false;
  if(next===workArea&&$('workspace').dataset.workArea===next)return true;
  setUVZoomTool(false);
  areaViews[workArea]=view;
  setTextPlacement(false);
  setUVLocateMode(false);
  setModelMarquee(false);
  workArea=next;
  rememberWorkbenchSession();
  $('workspace').dataset.workArea=next;
  $('uv-view').setAttribute('aria-label',next==='drawing'?'贴图画布':'UV 视图');
  $('surface-orbit').querySelector('.tool-label').textContent=next==='drawing'?'抓手':'查看';
  syncBrushShortcutTitles(next);
  $('surface-paint').querySelector('.tool-label').textContent=next==='drawing'?'画笔':'三维画笔';
  $('surface-mask').querySelector('.tool-label').textContent=next==='drawing'?'蒙版':'三维蒙版笔刷';
  $('surface-mask').title=next==='drawing'?'蒙版笔刷 · Shift 拖动直线':'三维蒙版笔刷';
  const tools=$('surface-tool-buttons');
  if(next==='drawing')$('uv-transform-tool').after(tools);
  else $('surface-tools').prepend(tools);
  releaseUVHand();
  for(const control of areaButtons)control.setAttribute('aria-pressed',String(control.dataset.areaMode===next));
  const modeling=next==='modeling';
  if(!areaSystem)paintLayout.setWorkArea(next);
  if(modeling)clearLayerIsolation();
  if(modeling||next==='drawing'){
    inspectChannel=inspectMask=false;
    $('exit-mask-inspection').hidden=true;
  }
  if(!modeling)modeler.close();
  viewport.setWireframe(modeling&&modelWireframe);
  surfaceTools.setMode('orbit');
  uvSelection.stop();
  renderProperties();
  showView(areaViews[next]);
  renderCanvasChrome();
  shaderEditor?.sync();
  if(!areaSystem)workspaceMotion.sync(next);
  return true;
}
for(const control of areaButtons)control.onclick=async()=>{
  const next=control.dataset.areaMode;
  if(next!==workArea&&uvSelection.isTransforming()&&!await uvSelection.apply())return;
  selectWorkArea(next);
};
$('model-wireframe').onclick=()=>{
  if(workArea!=='modeling'||$('viewport').dataset.state!=='ready')return;
  modelWireframe=!modelWireframe;
  viewport.setWireframe(modelWireframe);
  $('model-wireframe').setAttribute('aria-pressed',String(modelWireframe));
};
$('model-ortho').onclick=()=>{
  if(workArea==='modeling'&&!modeler.isDragging()&&$('viewport').dataset.state==='ready')viewport.projection(!viewport.getState().orthographic);
};
$('model-export').onclick=async()=>{
  if(modelExporting||(!doc?.modeling?.steps?.length&&doc?.source.format!=='glb'))return;
  if(!canOpenProjectDialog()){
    $('status').textContent='请先完成当前编辑或待保存的笔触';return;
  }
  const {id,revision}=doc;
  const name=doc.name.replace(/[\\/:*?"<>|]+/g,'-');
  document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);
  modelExporting=true;
  renderProjectState();
  $('status').textContent='正在导出模型与源材质…';
  try{
    const response=await fetch('/api/projects/'+id+'/paint/model-glb',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision})
    });
    if(!response.ok)await responseJson(response);
    const url=URL.createObjectURL(await response.blob());
    const download=element('a');
    download.href=url;download.download=name+'-模型.glb';download.click();
    setTimeout(()=>URL.revokeObjectURL(url),30_000);
    if(doc?.id===id)$('status').textContent='已导出模型 GLB · r'+revision;
  }catch(error){if(doc?.id===id)$('status').textContent=error.message;}
  finally{
    modelExporting=false;
    renderProjectState();
  }
};
$('viewport').addEventListener('viewport-camera',()=>{
  $('model-ortho').setAttribute('aria-pressed',String($('viewport').dataset.projection==='orthographic'));
  modeler.syncCamera();
  if(approvedPreviewId&&approvedRenderSettings?.camera&&visibleDeliveryCamera()&&!sameDeliveryCamera(approvedRenderSettings.camera,viewport.getRenderSettings().camera)){
    approvedPreviewId=null;approvedRenderSettings=null;renderJobs();
  }
});
function showView(id){
  if(modeler.isDragging()||surfaceTools.isEditing()||modelMarquee)return;
  if(id!=='three'&&maskEditor.isOpen()){ $('mask-status').textContent='请先保存或取消当前蒙版';return; }
  if(workArea==='drawing')id='uv';
  view=id;
  for(const mode of ['three','uv','split','projection'])$(mode).setAttribute('aria-pressed',String(mode===id));
  $('viewport').hidden=!['three','split'].includes(id);
  if($('viewport').hidden)setModelMarquee(false);
  if(id!=='split')setUVLocateMode(false);
  modelOutliner.show(workArea==='modeling'&&!$('viewport').hidden);
  $('uv-view').hidden=!['uv','split'].includes(id);
  $('view-splitter').hidden=id!=='split';
  $('projection-view').hidden=id!=='projection';
  viewport.setActive(!areaSystem&&!$('viewport').hidden);
  renderProjection();
  surfaceTools.render();
  if(doc)void renderTexture();
  if(!areaSystem&&doc&&!$('viewport').hidden)void ensureViewport();
}
async function ensureViewport(){
  const id=doc.id;
  if(!viewportReady()){
    if(viewportLoad?.id!==id){
      const task={id,promise:viewport.loadProject(doc)};
      viewportLoad=task;
      task.promise.finally(()=>{if(viewportLoad===task)viewportLoad=null;});
    }
    await viewportLoad.promise;
    if(doc?.id===id&&viewportReady())viewport.syncDocument(doc);
  }
  if(doc?.id!==id||$('viewport').hidden||!viewportReady())return;
  if(workArea==='modeling')modeler.open(viewport.modelingContext(),id);
  surfaceTools.render();
  void renderTexture();
}
for(const id of ['three','uv','split','projection'])$(id).onclick=()=>showView(id);
const projectionArt=$('projection-art'),projectionGeometry=new Image();
projectionGeometry.onload=()=>renderProjection();
$('projection-guide').onchange=()=>renderProjection();
for(const control of document.querySelectorAll('[data-transform]'))control.onclick=()=>{
  transform=control.dataset.transform;
  for(const item of document.querySelectorAll('[data-transform]'))item.setAttribute('aria-pressed',String(item===control));
};
const polar=(x,y,frame,l)=>[Math.hypot(x-frame.left-l.x*frame.width,y-frame.top-l.y*frame.height),
  Math.atan2(y-frame.top-l.y*frame.height,x-frame.left-l.x*frame.width)];
projectionArt.onload=()=>renderProjection(drag?.draft||layer());
projectionArt.onpointerdown=event=>{
  const l=layer();
  if(event.button!==0||busy||l?.kind!=='decal'||lockOwner(l))return;
  projectionArt.setPointerCapture(event.pointerId);
  drag={pointer:event.pointerId,revision:doc.revision,projectId:doc.id,layer:l,draft:l,
    mode:transform,x:event.clientX,y:event.clientY,frame:$('projection-frame').getBoundingClientRect()};
};
const clamp=value=>Math.max(0,Math.min(1,value));
const projectionFrame=$('projection-frame');
function canDropAsset(area='material',event){
  const assetDrag=currentAssetDrag();
  return workArea===area&&canAddLayer()&&!busy&&!surfaceTools.isEditing()&&!uvSelection.isTransforming()&&
    hasAssetDrag(event?.dataTransfer)&&!!assetDrag&&assetDrag.projectId===doc?.id&&assetDrag.revision===doc.revision;
}
projectionFrame.ondragover=event=>{
  if(!canDropAsset('material',event))return;
  event.preventDefault();event.dataTransfer.dropEffect='copy';projectionFrame.dataset.drop='';
};
projectionFrame.ondragleave=event=>{
  if(!projectionFrame.contains(event.relatedTarget))delete projectionFrame.dataset.drop;
};
projectionFrame.ondrop=event=>{
  delete projectionFrame.dataset.drop;
  if(!canDropAsset('material',event)||readAssetDrag(event.dataTransfer,doc)?.id!==currentAssetDrag()?.id)return;
  event.preventDefault();
  const {id}=currentAssetDrag();
  endAssetDrag();
  const frame=projectionFrame.getBoundingClientRect();
  const x=clamp((event.clientX-frame.left)/frame.width),y=clamp((event.clientY-frame.top)/frame.height);
  void run(()=>createDecal(id,{x,y}));
};
const surfaceHost=$('viewport');
const marqueeButton=$('model-box-select'),marqueeOverlay=$('model-marquee');
function setModelMarquee(armed){
  const previous=modelMarquee;
  modelMarquee=null;marqueeArmed=armed;marqueeOverlay.hidden=true;
  marqueeButton.setAttribute('aria-pressed',String(armed));
  surfaceHost.toggleAttribute('data-model-marquee',armed);
  if(previous&&surfaceHost.hasPointerCapture(previous.pointer))surfaceHost.releasePointerCapture(previous.pointer);
}
function toggleModelMarquee(){
  if(workArea!=='modeling'||busy||$('viewport').hidden||!viewportReady()||modeler.isDragging())return false;
  setModelMarquee(!marqueeArmed);
  if(marqueeArmed)surfaceHost.querySelector('canvas').focus({preventScroll:true});
  return true;
}
marqueeButton.onclick=toggleModelMarquee;
function marqueePoint(event,bounds){
  return [clamp((event.clientX-bounds.left)/bounds.width),clamp((event.clientY-bounds.top)/bounds.height)];
}
function marqueeBounds(event,drag){
  const [u,v]=marqueePoint(event,drag.bounds),[x,y]=drag.start;
  return [Math.min(u,x),Math.min(v,y),Math.max(u,x),Math.max(v,y)];
}
surfaceHost.addEventListener('pointerdown',event=>{
  if(!marqueeArmed||modelMarquee||event.button!==0||!event.target.matches('canvas'))return;
  const bounds=event.target.getBoundingClientRect();
  modelMarquee={pointer:event.pointerId,bounds,start:marqueePoint(event,bounds),
    action:event.altKey?'subtract':event.shiftKey?'extend':'replace'};
  surfaceHost.setPointerCapture(event.pointerId);
  event.preventDefault();event.stopImmediatePropagation();
},true);
surfaceHost.addEventListener('pointermove',event=>{
  if(modelMarquee?.pointer!==event.pointerId)return;
  const [left,top,right,bottom]=marqueeBounds(event,modelMarquee);
  const {width,height}=modelMarquee.bounds;
  Object.assign(marqueeOverlay.style,{left:left*width+'px',top:top*height+'px',
    width:(right-left)*width+'px',height:(bottom-top)*height+'px'});
  marqueeOverlay.hidden=false;
  event.stopImmediatePropagation();
},true);
for(const type of ['pointerup','pointercancel','lostpointercapture'])surfaceHost.addEventListener(type,event=>{
  if(modelMarquee?.pointer!==event.pointerId)return;
  const drag=modelMarquee,[left,top,right,bottom]=marqueeBounds(event,drag);
  setModelMarquee(false);
  if(type==='pointerup'&&(right-left)*drag.bounds.width>=3&&(bottom-top)*drag.bounds.height>=3)
    modeler.boxSelect([left*2-1,1-bottom*2,right*2-1,1-top*2],drag.action);
  event.preventDefault();event.stopImmediatePropagation();
},true);
surfaceHost.addEventListener('wheel',event=>{
  if(modelMarquee){event.preventDefault();event.stopImmediatePropagation();}
},{capture:true,passive:false});
window.addEventListener('blur',()=>{if(marqueeArmed)setModelMarquee(false);});
function setUVLocateMode(active){
  locatingUV=active;
  $('uv-locate').setAttribute('aria-pressed',String(active));
  surfaceHost.toggleAttribute('data-uv-locate',active);
}
$('uv-locate').onclick=()=>{
  if(locatingUV){setUVLocateMode(false);return;}
  if(!doc||busy||workArea!=='material'||surfaceTools.isEditing()||maskEditor.isOpen())return;
  surfaceTools.setMode('orbit');
  if(view!=='split')showView('split');
  setUVLocateMode(true);
};
surfaceHost.addEventListener('pointerdown',event=>{
  if(!locatingUV||event.button!==0||event.altKey||!event.target.matches('canvas')||!viewportReady())return;
  event.preventDefault();event.stopImmediatePropagation();
  const hit=viewport.pickTargetUV(event.clientX,event.clientY);
  if(!hit){$('status').textContent='请点击目标材质表面';return;}
  uvPin=[clamp(hit.u),clamp(1-hit.v)];
  $('status').textContent='';
  setUVLocateMode(false);
  centerPinnedUV();
},true);
surfaceHost.ondragover=event=>{
  if(event.target.closest('#display-sidebar,.vp-axis')){delete surfaceHost.dataset.drop;return;}
  if(!canDropAsset('material',event)||surfaceHost.dataset.state!=='ready')return;
  event.preventDefault();event.dataTransfer.dropEffect='copy';surfaceHost.dataset.drop='';
};
surfaceHost.ondragleave=event=>{
  if(!surfaceHost.contains(event.relatedTarget))delete surfaceHost.dataset.drop;
};
surfaceHost.ondrop=event=>{
  delete surfaceHost.dataset.drop;
  if(event.target.closest('#display-sidebar,.vp-axis'))return;
  if(!canDropAsset('material',event)||readAssetDrag(event.dataTransfer,doc)?.id!==currentAssetDrag()?.id||surfaceHost.dataset.state!=='ready')return;
  event.preventDefault();
  const hit=viewport.pickTargetUV(event.clientX,event.clientY);
  if(!hit){$('status').textContent='请把贴花放在目标材质的可见表面';return;}
  const {id}=currentAssetDrag();endAssetDrag();
  const projector=surfaceTools.projectorAt(hit);
  void run(()=>placeSurfaceAsset(id,projector,hit));
};
projectionArt.onpointermove=event=>{
  if(drag?.pointer!==event.pointerId)return;
  const {layer:l,frame,x,y}=drag;
  const dx=event.clientX-x,dy=event.clientY-y;
  let patch={x:clamp(l.x+dx/frame.width),y:clamp(l.y+dy/frame.height)};
  if(drag.mode!=='move'){
    const [startRadius,startAngle]=polar(x,y,frame,l);
    const [radius,angle]=polar(event.clientX,event.clientY,frame,l);
    patch=drag.mode==='scale'?{scale:Math.max(.01,Math.min(4,l.scale*(startRadius<8?Math.exp(dx/100):radius/startRadius)))}:
      {rotation:l.rotation+(startRadius<8?dx:(angle-startAngle)*180/Math.PI)};
  }
  drag.draft={...l,...patch};
  renderProjection(drag.draft);
};
projectionArt.onpointerup=event=>{
  if(drag?.pointer!==event.pointerId)return;
  const gesture=drag;drag=null;
  const patch=Object.fromEntries(['x','y','scale','rotation'].filter(key=>gesture.draft[key]!==gesture.layer[key]).map(key=>[key,gesture.draft[key]]));
  if(gesture.projectId!==doc.id||gesture.revision!==doc.revision||gesture.layer.id!==selected){
    renderProjection();$('status').textContent='工程已变化，请重新拖动';return;
  }
  if(Object.keys(patch).length)void run(async()=>{
    try{await command([{op:'update',id:gesture.layer.id,patch}]);}
    catch(error){renderProjection();throw error;}
  });
};
projectionArt.onpointercancel=()=>{drag=null;renderProjection();};
const uvPane=$('uv-view');
function canvasDropPoint(event){
  const box=$('live-uv').getBoundingClientRect();
  if(!box.width||!box.height)return null;
  const x=(event.clientX-box.left)/box.width,y=(event.clientY-box.top)/box.height;
  return x>=0&&x<=1&&y>=0&&y<=1?[x,y]:null;
}
uvPane.addEventListener('pointerdown',event=>{
  if(!placingText||!canAddLayer()||busy||event.button!==0||uvHandHeld||uvZoomTool||event.target.closest('.uv-controls,#uv-wipe-control'))return;
  const point=canvasDropPoint(event);
  if(!point)return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const [x,y]=point,parentId=selectedParent();
  setTextPlacement(false);
  paintTextEditor.open({projectId:doc.id,revision:doc.revision,placement:{x,y,parentId}});
},true);
function canPlaceCanvasFile(){
  return workArea==='drawing'&&canAddLayer()&&!busy&&!maskEditor.isOpen()&&!$('delivery-dialog').open&&
    !surfaceTools.isEditing()&&!uvSelection.isTransforming();
}
const isPNG=file=>/\.png$/i.test(file.name)||file.type==='image/png';
function placeCanvasFile(file,[x,y],name=file.name){
  return run(async()=>{
    const previous=new Set(doc.paint.layers.map(layer=>layer.id));
    const parentId=selectedParent();
    const next=await importAsset(file,name,{x,y,parentId});
    setSelection([next.paint.layers.find(layer=>!previous.has(layer.id)).id]);
    if(collapsedFolders.delete(parentId))saveCollapsedFolders();
    setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
  });
}
function canDropCanvasFile(event){
  return canPlaceCanvasFile()&&event.dataTransfer.types.includes('Files');
}
document.addEventListener('paste',event=>{
  if(areaSystem||!canPlaceCanvasFile()||event.defaultPrevented||
     event.target.closest?.('input,textarea,select,.custom-select,[contenteditable]'))return;
  const file=[...(event.clipboardData?.files||[])].find(isPNG);
  if(!file)return;
  event.preventDefault();
  void placeCanvasFile(file,[.5,.5],'粘贴图像.png');
});
// Keep an external image drop inside this app even when it misses the texture.
for(const type of ['dragover','drop'])window.addEventListener(type,event=>{
  if(workArea==='drawing'&&event.dataTransfer?.types.includes('Files'))event.preventDefault();
});
uvPane.ondragover=event=>{
  const valid=(canDropAsset('drawing',event)||canDropCanvasFile(event))&&canvasDropPoint(event);
  uvPane.toggleAttribute('data-drop',!!valid);
  if(!valid)return;
  event.preventDefault();event.dataTransfer.dropEffect='copy';
};
uvPane.ondragleave=event=>{if(!uvPane.contains(event.relatedTarget))delete uvPane.dataset.drop;};
uvPane.ondrop=event=>{
  delete uvPane.dataset.drop;
  const point=canvasDropPoint(event);
  if(!point)return;
  if(canDropAsset('drawing',event)&&readAssetDrag(event.dataTransfer,doc)?.id===currentAssetDrag()?.id){
    event.preventDefault();
    const {id}=currentAssetDrag();
    endAssetDrag();
    void addCanvasImage(id,...point);
  }else if(canDropCanvasFile(event)){
    event.preventDefault();
    const [file,...rest]=event.dataTransfer.files;
    if(!file||rest.length||!isPNG(file)){
      $('status').textContent='每次可拖入一张 PNG 图片';return;
    }
    void placeCanvasFile(file,point);
  }
};
function renderUV(){
  const {x,y,scale}=uvPose;
  const transform=`translate(${x}px,${y}px) scale(${scale})`;
  $('texture').style.transform=transform;
  $('live-uv').style.transform=transform;
  $('uv-guide').style.transform=transform;
  $('uv-wipe-texture').style.transform=transform;
  const percent=canvasZoomPercent(uvPose,uvPane.getBoundingClientRect());
  $('uv-reset').textContent=Number(percent.toFixed(1))+'%';
  if(document.activeElement!==$('canvas-zoom-percent')&&percent>0)$('canvas-zoom-percent').value=Number(percent.toFixed(2));
  uvSelection.render();
  renderUVPin();
  renderCanvasChrome();
}
function renderCanvasChrome(){
  if(!doc)return;
  const layerActions=$('drawing-layer-actions'),rail=document.querySelector('.tool-rail');
  for(const id of ['fill','paint-layer']){
    const button=$(id);
    if(areaSystem){if(button.parentElement!==layerActions)layerActions.append(button);}
    else if(workArea==='drawing'&&button.parentElement!==layerActions)layerActions.append(button);
    else if(workArea!=='drawing'&&button.parentElement!==rail)rail.insertBefore(button,$('decal'));
  }
  $('canvas-document-name').textContent=doc.name;
  $('canvas-document-channel').textContent=paintTarget==='mask'?'蒙版 · 8 位':$('channel').value==='color'?'颜色 · RGB / 8':(names[$('channel').value]||'写入诊断')+' · 8 位';
  const selectedItems=doc?doc.paint.layers.filter(item=>selection.has(item.id)):[];
  const activeItem=selection.size===1?layer():null;
  const singleEditable=!!doc&&!busy&&!!activeItem&&!lockOwner(activeItem)&&!uvSelection.isTransforming();
  $('add-layer-mask').disabled=!singleEditable;
  $('add-layer-effect').disabled=!singleEditable||(activeItem?.maskEffects?.length||0)>=maskEffectLimit;
  const deleteBtn=$('delete-material-layer');
  deleteBtn.disabled=!doc||busy||!selectedItems.length||selectedItems.some(lockOwner)||uvSelection.isTransforming();
  const deleteHint=activeItem&&paintTarget==='mask'
    ?(activeMaskEffect?.layerId===activeItem.id?'删除选中的蒙版效果 · Delete':hasLayerMask(activeItem)?'删除选中的蒙版 · Delete':'删除所选图层 · Delete')
    :'删除所选图层 · Delete';
  deleteBtn.title=deleteHint;deleteBtn.setAttribute('aria-label',deleteHint);
  renderPaintColors();
  const kind=$('uv-view').dataset.selectionTool;
  const mode=$('viewport').dataset.tool;
  const label=uvZoomTool?'缩放':placingText?'文字':uvSelection.isTransforming()?'自由变换':
    kind==='rect'?'矩形选框':kind==='lasso'?'套索':mode==='paint'?($('brush-erase').checked?'橡皮擦':'画笔'):
    mode==='mask'?($('brush-erase').checked?'蒙版橡皮擦':'蒙版笔刷'):mode==='sample'?'吸管':'抓手';
  $('canvas-active-tool').textContent=label;
  $('uv-zoom-tool').setAttribute('aria-pressed',String(uvZoomTool));
  $('uv-text-tool').setAttribute('aria-pressed',String(placingText&&!uvZoomTool));
  $('surface-tools').dataset.zoomTool=String(uvZoomTool);
  $('canvas-zoom-directions').hidden=!uvZoomTool;
  $('canvas-navigation-options').hidden=!uvZoomTool&&label!=='抓手';
  $('canvas-navigation-hint').textContent=uvZoomTool?'单击缩放 · Option 反向 · 空格拖动':'空格拖动画布 · 双击抓手适应画布';
  if(uvZoomTool)for(const id of ['uv-select-tool','uv-lasso-tool','uv-transform-tool','surface-orbit','surface-paint','surface-mask','uv-eraser-tool','surface-sample'])
    $(id).setAttribute('aria-pressed','false');
  renderDrawingLayerSettings();
}
function setUVZoomTool(active){
  if(uvZoomTool===active)return;
  if(active&&(!doc||workArea!=='drawing'||busy||surfaceTools.isEditing()||uvSelection.isDragging()||maskEditor.isOpen()))return;
  uvZoomTool=active;
  $('uv-view').toggleAttribute('data-zoom-tool',active);
  if(active)$('uv-view').dataset.zoomTool=uvZoomDirection;
  surfaceTools.render();uvSelection.render();renderCanvasChrome();
  if(active)$('uv-view').focus({preventScroll:true});
}
function renderUVPin(){
  const marker=$('uv-pin'),width=uvPane.clientWidth,height=uvPane.clientHeight;
  marker.hidden=!uvPin||!width||!height;
  $('uv-pin-edit').hidden=!uvPin||workArea!=='material';
  $('uv-pin-clear').hidden=!uvPin;
  if(marker.hidden)return;
  const size=Math.min(width,height)*uvPose.scale;
  marker.style.left=width/2+uvPose.x+(uvPin[0]-.5)*size+'px';
  marker.style.top=height/2+uvPose.y+(uvPin[1]-.5)*size+'px';
}
function centerPinnedUV(minimumScale=1){
  const scale=Math.max(minimumScale,uvPose.scale);
  const size=Math.min(uvPane.clientWidth,uvPane.clientHeight)*scale;
  uvPose={scale,x:(.5-uvPin[0])*size,y:(.5-uvPin[1])*size};
  uvZoomMode='fixed';
  renderUV();
}
$('uv-pin-clear').onclick=()=>{uvPin=null;renderUVPin();};
$('uv-pin-edit').onclick=()=>{
  if(!uvPin||!selectWorkArea('drawing'))return;
  setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
  if($('channel').value==='coverage')setSelectValue($('channel'),'color');
  centerPinnedUV(2);
  void renderTexture();
  uvPane.focus({preventScroll:true});
};
let previousUVSize=null,previousUVArea=null;
function syncUVSize(){
  const next={width:uvPane.clientWidth,height:uvPane.clientHeight};
  if(next.width&&next.height){
    if(uvZoomMode==='fixed'&&previousUVSize&&previousUVArea===workArea)uvPose=resizeCanvas(uvPose,previousUVSize,next);
    previousUVSize=next;previousUVArea=workArea;
  }
}
new ResizeObserver(()=>{syncUVSize();renderUV();}).observe(uvPane);
function resetUV(){syncUVSize();uvZoomMode='fit';uvPose={scale:1,x:0,y:0};renderUV();}
function zoomUV(factor,clientX,clientY){
  // A tool can resize the canvas before its ResizeObserver is delivered.
  // Consume that resize before calculating a new zoom, exactly once.
  syncUVSize();
  const bounds=uvPane.getBoundingClientRect();
  if(!bounds.width||!bounds.height)return;
  uvZoomMode='fixed';
  uvPose=zoomCanvas(uvPose,bounds,factor,{x:clientX===undefined?bounds.width/2:clientX-bounds.left,
    y:clientY===undefined?bounds.height/2:clientY-bounds.top});
  renderUV();
}
function actualUV(){setCanvasPercent(100);}
function setCanvasPercent(percent){
  syncUVSize();
  const scale=canvasScale(percent,uvPane.getBoundingClientRect());
  if(scale!==null)zoomUV(scale/uvPose.scale);
}
$('uv-in').onclick=()=>zoomUV(1.25);
$('uv-out').onclick=()=>zoomUV(.8);
$('uv-reset').onclick=resetUV;
$('canvas-fit').onclick=resetUV;$('canvas-actual').onclick=actualUV;
$('uv-zoom-tool').onclick=()=>setUVZoomTool(true);
$('uv-zoom-tool').ondblclick=actualUV;
$('surface-orbit').ondblclick=resetUV;
for(const direction of ['in','out'])$('canvas-zoom-'+direction+'-mode').onclick=()=>{
  uvZoomDirection=direction;
  for(const option of ['in','out'])$('canvas-zoom-'+option+'-mode').setAttribute('aria-pressed',String(option===direction));
  if(uvZoomTool)uvPane.dataset.zoomTool=direction;
};
$('canvas-zoom-percent').onchange=()=>{
  const field=$('canvas-zoom-percent');
  if(field.value&&Number.isFinite(field.valueAsNumber))setCanvasPercent(field.valueAsNumber);
  field.blur();renderUV();
};
$('canvas-zoom-percent').onkeydown=event=>{
  if(event.key==='Enter'){event.preventDefault();$('canvas-zoom-percent').dispatchEvent(new Event('change'));uvPane.focus({preventScroll:true});}
  if(event.key==='Escape'){event.preventDefault();$('canvas-zoom-percent').blur();renderUV();uvPane.focus({preventScroll:true});}
};
uvPane.addEventListener('pointerdown',event=>{
  if(!uvZoomTool||uvHandHeld||event.button!==0||event.target.closest('.uv-controls,#uv-wipe-control'))return;
  const out=(uvZoomDirection==='out')!==event.altKey;
  zoomUV(out?0.8:1.25,event.clientX,event.clientY);
  event.preventDefault();event.stopImmediatePropagation();
},true);
uvPane.addEventListener('pointerenter',()=>{uvPointerInside=true;});
uvPane.addEventListener('pointerleave',()=>{uvPointerInside=false;$('canvas-pointer').textContent='';});
uvPane.addEventListener('pointermove',event=>{
  const point=canvasDropPoint(event);
  $('canvas-pointer').textContent=point?`X ${Math.min(4095,Math.floor(point[0]*4096))}   Y ${Math.min(4095,Math.floor(point[1]*4096))}`:'';
  if(uvZoomTool)uvPane.dataset.zoomTool=(uvZoomDirection==='out')!==event.altKey?'out':'in';
});
new MutationObserver(renderCanvasChrome).observe(uvPane,{attributes:true,attributeFilter:['data-selection-tool','data-text-placement']});
new MutationObserver(renderCanvasChrome).observe($('viewport'),{attributes:true,attributeFilter:['data-tool']});
$('drawing-layer-blend').onchange=()=>{
  const blend=$('drawing-layer-blend').value,channel=$('layer-channel').value;
  const target=doc&&layer();
  if(selection.size!==1||!target||target.kind==='group'||lockOwner(target)||channel&&!target.channels[channel])return;
  const patch=channel&&channel!=='color'?{channelBlend:{...target.channelBlend,[channel]:blend}}:{blend};
  void run(()=>edit(patch));
};
$('drawing-layer-opacity').onchange=()=>{
  const field=$('drawing-layer-opacity'),channel=$('layer-channel').value,target=doc&&layer();
  const opacity=field.valueAsNumber/100;
  if(field.value&&field.validity.valid){
    if(selection.size!==1||!target||lockOwner(target)||channel&&!target.channels?.[channel])return;
    void run(()=>edit(channel?{channelOpacity:{...target.channelOpacity,[channel]:opacity}}:{opacity}));
  }
  else{field.blur();renderDrawingLayerSettings();}
};
$('drawing-layer-opacity').onblur=renderDrawingLayerSettings;
scrubNumber($('drawing-opacity-label'),$('drawing-layer-opacity'),{speed:.5,
  canStart:()=>!busy&&!surfaceTools.isEditing()&&!uvSelection.isTransforming()});
$('uv-guide-toggle').onclick=()=>{
  showUVGuide=!showUVGuide;
  $('uv-guide-toggle').setAttribute('aria-pressed',String(showUVGuide));
  if(doc)void renderTexture();
};
uvPane.addEventListener('wheel',event=>{
  if(event.target.closest('.uv-controls,#uv-wipe-control'))return;
  event.preventDefault();
  if(surfaceTools.isEditing()||uvSelection.isDragging())return;
  zoomUV(Math.exp(-Math.max(-120,Math.min(120,event.deltaY))/280),event.clientX,event.clientY);
},{passive:false});
uvPane.onpointerdown=event=>{
  if(![0,1].includes(event.button)||event.target.closest('.uv-controls,#uv-wipe-control'))return;
  if(event.button===0&&uvPane.hasAttribute('data-brushing')&&!uvHandHeld)return;
  syncUVSize();renderUV();
  event.preventDefault();
  uvPane.setPointerCapture(event.pointerId);
  uvPan={pointer:event.pointerId,x:event.clientX-uvPose.x,y:event.clientY-uvPose.y};
  uvPane.classList.add('panning');
};
uvPane.onpointermove=event=>{
  if(uvPan?.pointer!==event.pointerId)return;
  uvPose.x=event.clientX-uvPan.x;uvPose.y=event.clientY-uvPan.y;renderUV();
};
uvPane.onpointerup=uvPane.onpointercancel=uvPane.onlostpointercapture=()=>{
  uvPan=null;uvPane.classList.remove('panning');
};
const paintLayout=setupPaintLayout({surfaceIsEditing:()=>surfaceTools.isEditing()||uvSelection.isDragging()});
const paintDisplay=setupPaintDisplay(viewport,surfaceTools.isEditing);
const settingsSnapshot=()=>({version:2,preferences:{...preferences,autoSave:{...autoSave}}});
function syncBrushShortcutTitles(area){
  const keys=preferences.bindings;
  $('surface-orbit').title=area==='drawing'?'抓手 · '+keys.hand:'查看模型 · H';
  $('surface-paint').title=area==='drawing'?'画笔 · '+keys.brush+' · Shift 拖动直线':'三维画笔 · B';
  $('uv-eraser-tool').title='橡皮擦 · '+keys.eraser+' · Shift 拖动直线';
}
function applySettings(bundle,tools){
  preferences=bundle.preferences;setNavigationPreferences(preferences);applyAppearance(preferences);workspaceMotion.setMotion(preferences.motion);
  syncBrushShortcutTitles(workArea);
  const policy=preferences.autoSave??autoSave;
  if(policy.enabled!==autoSave.enabled||policy.minutes!==autoSave.minutes)nextAutoSave=0;
  autoSave={...policy};syncAutoSaveControls();
  if(tools?.brush)surfaceTools.setSettings(tools.brush);
  if(tools?.display)paintDisplay.setSettings(tools.display);
  if(tools)areaSystem?.importToolSettings(tools);
  liveView.preferencesChanged();areaSystem?.preferencesChanged();
}
applySettings(desktopSettings.initial,desktopSettings.legacyTools);
const refreshSettings=()=>desktopSettings.refresh(settingsSnapshot().preferences);
setupPaintSettings({
  snapshot:settingsSnapshot,
  canOpen:()=>!busy&&!savingAutoSave&&!drag&&!modelMarquee&&!modeler.isDragging()&&!surfaceTools.isEditing()&&!uvSelection.isDragging()&&!uvSelection.isTransforming()&&!propertyDraft,
  apply:applySettings,
  save:desktopSettings.save,
  refresh:refreshSettings,
  historyUsage:()=>doc?api(route()+'/history-usage'):null,
  storageLabel:desktopSettings.desktop?'设置保存在本机':'保存策略由本机共享'
});
decorateWorkspaceButtons(document,{
  '#model-frame-selection':'focus','#model-box-select':'marquee','#uv-select-tool':'marquee','#uv-lasso-tool':'lasso',
  '#uv-transform-tool':'transform','#uv-text-tool':'text','#surface-orbit':'hand',
  '#uv-zoom-tool':'search',
  '#surface-paint':'brush','#surface-sample':'eyedropper','#surface-mask':'mask',
  '#uv-eraser-tool':'eraser','#fill':'fillLayer','#paint-layer':'brush','#asset-view':'image',
  '#add-layer-effect':'wand','#add-layer-mask':'mask','#delete-material-layer':'trash',
  '#uv-locate':'focus','#uv-pin-clear':'close','#toggle-layer-search':'search'
});
document.querySelector('.canvas-document-icon').innerHTML=workspaceIcons.image;
for(const id of ['channel','layer-channel'])enhanceSelectMenu($(id),{menuIcon:channelMenuIcon});
document.querySelectorAll('select').forEach(enhanceSelectMenu);

areaSystem=setupPaintAreas({read:()=>doc,initial:workArea,restoreActive:preferences.startupArea==='last',legacyCameraProject:restoreWorkbenchSession().projectId,desktopWorkspace,run,api,pngData,importAsset,importProjectMaps,busy:()=>busy,
  readStrokeProject:async id=>{
    if(doc?.id!==id)throw Error('请在原工程中恢复笔触');
    await refresh({signal:AbortSignal.timeout(10000)});
    if(doc?.id!==id)throw Error('工程已切换');
    return doc;
  },
  strokeSaveSettled:id=>{
    projectSaveErrors.delete(id);$('status').textContent='';renderProjectState();
  },
  saveStateChanged:renderProjectState,
  renderSettings:renderSettingsBridge,renderResults:renderResultsBridge,
  materialInspection:()=>{const mask=doc&&inspectedMask();return mask?{kind:'mask',id:mask.id,projectId:doc.id}:doc&&isolatedLayerId?{kind:'layer',id:isolatedLayerId,projectId:doc.id}:null;},
  clearMaterialInspection,clearLayerIsolation,
  toggleMaterialIsolation:id=>{const item=doc?.paint.layers.find(layer=>layer.id===id);if(item)toggleLayerIsolation(item);},
  openImageText:(origin,layer,placement,color,onSaved)=>paintTextEditor.open({
    projectId:origin.id,revision:origin.revision,documentId:origin.documentId,layerId:layer?.id,placement,color,onSaved
  },layer),
  draft:op=>liveView.update(op),preferences:()=>preferences,
  selectLayer:id=>{setSelection(id?[id]:[]);render();},layerId:()=>selected,
  applyLibraryFill,fillDestination,prepareSmartApply,travelWithLayerSelection,layerPlacementView,mountLayerList,layerSelection:()=>[...selection],openMaterialLayerMenu,bindMaterialLayerDrag:materialLayerDrag.bind,bindMaterialStackEnd:materialLayerDrag.bindStackEnd,
  selectMaterialLayer:selectMaterialLayerById,selectSurfaceTarget,materialLayerOperation,canAddMaterialLayer:canAddLayer,
  selectResource:t=>libraryUI.select(t.library,t.id),resource:()=>libraryUI.target(),
  mountLibraryView:libraryUI.mountView,libraryView:libraryUI.getView,
  foreground:()=>paintColors.pair('paint').foreground,setForeground:color=>changePaintColors(()=>paintColors.set('paint','foreground',color),'paint'),
  maskInk:()=>maskGray(paintColors.pair('mask').foreground),setMaskInk:value=>changePaintColors(()=>paintColors.set('mask','foreground',value?'#ffffff':'#000000'),'mask'),
  colorPair:target=>paintColors.pair(target),setColor:(target,slot,value)=>changePaintColors(()=>paintColors.set(target,slot,value),target),
  colorKey:(key,target)=>changePaintColors(target=>key==='x'?paintColors.swap(target):paintColors.reset(target),target),
  workspaceChanged:(name,animate=true)=>workspaceMotion.sync(name,{animate}),
  contextChanged:renderAssetRoles,renderProperties,propertyKey:()=>[doc?.id,doc?.revision,selected,paintTarget,activeMaskEffect?.layerId===selected?activeMaskEffect.effectId:'',selection.size,workArea],propertyTarget:()=>({layerId:selected,target:paintTarget,effectId:activeMaskEffect?.layerId===selected?activeMaskEffect.effectId:null,multiple:selection.size>1}),
  viewAsset:showAsset,error:message=>$('status').textContent=message,remember:rememberWorkbenchSession,
  activateImage:()=>!!doc&&selectWorkArea('drawing'),
  releaseImage:()=>{surfaceTools.cancel();uvSelection.stop();},
  imageEditing:()=>surfaceTools.isEditing()||uvSelection.isDragging()||uvSelection.isTransforming()||!!propertyDraft,
  getImageState:()=>({pose:{...uvPose},zoomMode:uvZoomMode,channel:$('channel').value}),
  cameraChanged:()=>{if(workingDeliveryPreferences().framing==='viewport'&&approvedPreviewId&&approvedRenderSettings?.camera&&visibleDeliveryCamera()&&!sameDeliveryCamera(approvedRenderSettings.camera,deliveryViewport().readCamera())){approvedPreviewId=null;approvedRenderSettings=null;renderJobs();}},
  restoreImageState:state=>{if(state.pose)uvPose={...state.pose};if(state.zoomMode)uvZoomMode=state.zoomMode;if(state.channel)setSelectValue($('channel'),state.channel);renderUV();}
});
// The native host asks before quitting; no project command or direct disk
// access is exposed to it. Active edits and pending writes must finish first.
function syncAutoSaveControls(){
  autoSaveControl.checked=autoSave.enabled;
  for(const button of autoSaveIntervals)button.setAttribute('aria-pressed',String(+button.dataset.autosaveMinutes===autoSave.minutes));
  const menu=document.querySelector('.project-save-menu>summary');
  const interval=autoSave.minutes+' 分钟';
  $('project-autosave-interval').textContent=interval;
  menu.title='自动保存间隔 · '+interval;
}
async function setAutoSave(change){
  if(savingAutoSave)return;
  savingAutoSave=true;autoSaveControl.disabled=true;
  for(const button of autoSaveIntervals)button.disabled=true;
  try{
    const latest=await refreshSettings();
    latest.preferences.autoSave={...(latest.preferences.autoSave??autoSave),...change};
    applySettings(await desktopSettings.save(latest));
  }catch(error){$('status').textContent=error.message;}
  finally{
    savingAutoSave=false;autoSaveControl.disabled=false;
    for(const button of autoSaveIntervals)button.disabled=false;
    syncAutoSaveControls();
  }
}
autoSaveControl.onchange=()=>void setAutoSave({enabled:autoSaveControl.checked});
for(const button of autoSaveIntervals)button.onclick=()=>void setAutoSave({minutes:+button.dataset.autosaveMinutes});
async function syncSavedPreferences(){
  if(savingAutoSave||$('settings-dialog').open)return;
  try{
    const local=desktopSettings.desktop?preferences:loadPreferences(localStorage);
    const latest=await desktopSettings.refresh({...local,autoSave:local.autoSave??autoSave});
    if(!savingAutoSave&&!$('settings-dialog').open&&JSON.stringify(latest)!==JSON.stringify(settingsSnapshot()))
      applySettings(latest);
  }catch{}
}
window.addEventListener('focus',syncSavedPreferences);
window.addEventListener('storage',event=>{
  if(event.key===policyRevisionKey||event.key==='arachne-paint-preferences-v1')void syncSavedPreferences();
});

const writingProject=()=>busy||savingImageStroke||hasPendingProjectWrites();
async function refreshSaveCheckpoint(){
  const read=checkpointRead=readSaveCheckpoint(doc.id);
  try{
    const saved=await read;
    if(checkpointRead!==read)return;
    checkpoint=saved;checkpointReadError='';
  }catch(error){
    if(checkpointRead===read)checkpointReadError=error.message;
  }finally{
    if(checkpointRead===read){
      checkpointRead=null;
      nextCheckpointRead=performance.now()+checkpointReadDelay;
      renderProjectState();
    }
  }
}
async function saveWorkbench({automatic=false}={}){
  if(!doc||checkpointSaving)return false;
  const id=doc.id;
  checkpointRead=null;checkpointSaving=true;checkpointError='';renderProjectState();
  try{
    if(!automatic){
      if(await areaSystem?.saveStrokes({retry:true})===false)return false;
      const until=performance.now()+5000;
      while(writingProject()&&performance.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
      if(writingProject()||hasActiveEdits())throw Error('请完成当前编辑后再保存工程');
      if(areaSystem?.areas.save()===false)return false;
      if(desktopWorkspace?.failure&&await desktopWorkspace.retry()===false)return false;
      if(desktopWorkspace&&await desktopWorkspace.flush()===false)return false;
    }
    if(doc?.id!==id)return false;
    checkpoint=await api(route()+'/save-checkpoint',{revision:doc.revision});
    checkpointReadError='';
    return true;
  }catch(error){
    checkpointError=error.message;
    return false;
  }finally{
    checkpointSaving=false;
    nextAutoSave=0;
    renderProjectState();
  }
}
setInterval(()=>{
  renderLastProjectSave();
  if(doc&&!checkpoint&&!checkpointSaving&&!checkpointRead&&performance.now()>=nextCheckpointRead)
    void refreshSaveCheckpoint();
  if(!doc||!checkpoint||!autoSave.enabled||doc.revision===checkpoint.revision){nextAutoSave=0;return;}
  const now=Date.now();
  nextAutoSave||=now+autoSave.minutes*60000;
  if(now>=nextAutoSave&&!checkpointSaving&&!writingProject()&&!hasActiveEdits()&&!document.querySelector('dialog[open]')&&
     !areaSystem?.strokeSaveStatus().some(item=>item.pending))
    void saveWorkbench({automatic:true});
},1000);
Object.defineProperty(window,'arachneNativeHost',{value:createNativeWorkbench({window,document,imageCommand:(action,focused)=>areaSystem?.imageCommand(action,focused),
  editorCommand:(action,focused)=>areaSystem?.editorCommand(action,focused),
  save:()=>void saveWorkbench(),flush:async()=>{
  if(areaSystem?.areas.save()===false)return false;
  if(desktopWorkspace)return desktopWorkspace.flush();
},status:()=>{
  const strokes=areaSystem?.strokeSaveStatus()||[];
  if(checkpointSaving||busy||hasPendingProjectWrites())return {state:'saving'};
  if(strokes.some(item=>item.saving))return {state:'saving'};
  if(strokes.some(item=>item.failure)||desktopWorkspace?.failure||areaSystem?.areas.layoutSaveError)return {state:'unsaved'};
  if(checkpointError||checkpointReadError||[...projectSaveErrors.values()].some(Boolean))return {state:'error'};
  if(document.querySelector('dialog[open]:not(#task-monitor)')||hasActiveEdits())return {state:'editing'};
  if(jobs.some(job=>['queued','running'].includes(job.status)))return {state:'jobs'};
  return {state:'ready'};
}})});
$('save-workbench').onclick=$('project-save-button').onclick=()=>window.arachneNativeHost.command('save');
window.addEventListener('beforeunload',event=>{
  const layoutSaved=areaSystem?.areas.save();
  if(layoutSaved!==false&&!checkpointSaving&&!busy&&!hasPendingProjectWrites()&&!hasActiveEdits()&&!areaSystem?.strokeSaveStatus().some(item=>item.pending)&&
    !desktopWorkspace?.failure&&!desktopWorkspace?.saving)return;
  event.preventDefault();event.returnValue='';
});

$('uv-wipe').oninput=()=>{
  $('uv-wipe-overlay').style.clipPath=`inset(0 0 0 ${$('uv-wipe').value}%)`;
};
function exitMaskForTexture(){
  if(inspectMask){inspectMask=false;render();}
}
$('source').onchange=()=>{
  if($('source').value!=='live')clearLayerIsolation();
  setTextPlacement(false);exitMaskForTexture();uvSelection.sync();surfaceTools.render();void renderTexture();
};
$('channel').onchange=()=>{
  exitMaskForTexture();
  surfaceTools.render();void renderTexture();
};
$('compare-preview').onchange=()=>{
  exitMaskForTexture();
  if($('compare-preview').value){setSelectValue($('source'),'preview');clearLayerIsolation();}
  uvSelection.sync();
  if($('compare-preview').value&&view!=='split'&&view!=='uv')showView('split');
  else void renderTexture();
};
$('inspect-channel').onclick=()=>{
  if(workArea==='drawing')return;
  exitMaskForTexture();
  inspectChannel=!inspectChannel;
  if(inspectChannel&&view==='uv')showView('split');
  else void renderTexture();
};
if(areaSystem)setupWorkspaceLayouts({areas:areaSystem.areas,canOpen:canOpenProjectDialog});
const welcome=setupProjectWelcome({list:projects,open:(id,error)=>run(()=>load(id),error)});
taskMonitor=setupTaskMonitor({project:()=>doc,jobs:()=>jobs,busy:()=>busy,canOpen:canOpenProjectDialog,
  loadLog:(id,job)=>api('/api/projects/'+id+'/jobs/'+job+'/log'),
  cancel:(job,error)=>run(()=>post('cancel',{jobId:job.id}),error),
  retry:async(job,error)=>{
    const operations={'paint-preview':'preview','paint-draft':'draft','paint-backup':'backup','paint-render':'render-retry'};
    const operation=isPaintExport(job)?'export-retry':operations[job.type];
    if(!operation)return null;
    let next;
    const ok=await run(async()=>{next=await post(operation,{jobId:job.id,requestId:crypto.randomUUID()});},error);
    return ok?next:null;
  }
});
const rememberedWorkbench=restoreWorkbenchSession();
await run(async()=>{
  const params=new URLSearchParams(location.search);
  const id=params.has('project')?params.get('project'):rememberedWorkbench.projectId;
  let problem='';
  if(id){
    try{await load(id);return;}
    catch(error){
      if(![400,404,422].includes(error.status))throw error;
      problem=error.message;
    }
  }
  render();
  void welcome.refresh(problem);
});
if(!doc)render();
const requestedArea=preferences.startupArea==='last'?rememberedWorkbench.workArea:preferences.startupArea;
if(!areaSystem&&doc&&Object.hasOwn(areaViews,requestedArea))selectWorkArea(requestedArea);
areaSystem?.sync();
async function pollProject(){
  if(document.hidden||!doc||busy||polling)return;
  if(cliReceipt&&doc.revision<cliReceipt.revision&&hasActiveEdits()){
    showCliChange(cliReceipt,'结束当前编辑后同步');return;
  }
  polling=true;
  try{await refresh();}
  catch(error){$('status').textContent=error.message;}
  finally{polling=false;}
}
setInterval(pollProject,1500);
document.addEventListener('visibilitychange',()=>void pollProject());
installPaintTooltips();
