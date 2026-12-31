import {pngFileLimit,pngFileError,pngProfileLimit} from './drawing-png.mjs';
import {decodeMesh,meshMime} from './mesh-wire.mjs';
import {mergeTrackReceipt} from './animation-receipt.mjs';
import {denseDrawing,mergeDrawingReceipt} from './drawing-receipt.mjs';
import {applyStudio,studio} from './studio-runtime.mjs';
import {refreshResourceDevice} from './resource-budget.mjs';
import {setupLanguage} from './studio-language.mjs';
import {installKeymap} from './studio-keymap.mjs';
import {createCliFollow} from './cli-follow.mjs';
import {materialView,projectDocument,targetMaterialEdit} from './material-focus.mjs';
import {imageColorSpaces} from './image-color-spaces.mjs';
import {legacyBlendNotice,usesLegacyBlend} from './model-compatibility.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {connectDesktopWorkspace} from './paint-desktop-workspace.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';
import {compositionKey} from './text-input.mjs';
import {connectPaintSettings,policyRevisionKey} from './paint-desktop-settings.mjs';
import {connectExtensions,activeExtension} from './extension-center.mjs';
import {compositionWorkspace} from './composition-workspace.mjs';
import {setupProjectFiles} from './paint-project-files.mjs';
import {maskEffectLimit} from './paint-mask-effects.mjs';
import {setupTaskMonitor} from './paint-task-monitor.mjs';
import {filterSearch,searchTerms} from './search-picker.mjs';
import {projectTemplates} from './project-templates.mjs';
import {setupProjectWelcome} from './paint-project-welcome.mjs';
import {setupWorkspaceLayouts} from './paint-workspace-layouts.mjs';
import {setupCommandPicker} from './paint-command-picker.mjs';
import {setupPaintColorPicker} from './paint-color-picker.mjs';
import {rememberProjectOpen,removeRecent} from './paint-project-picker.mjs';
import {paintChannels,channelSpecs,channelBlendChoices,layerChannelBlend} from './paint-channels.mjs';
import {installPaintTooltips} from './paint-tooltips.mjs';
import {setupPaintAreas} from './paint-area-adapter.mjs';
import {evaluateBrushGraph} from './paint-library.mjs';
import {createPaintLibrary} from './paint-library-ui.mjs';
import {setupPaintHistory} from './paint-history.mjs';
import {createShaderEditor} from './paint-shader-editor.mjs';
import {createNativeWorkbench,notifyNativeProject} from './native-workbench.mjs';
import {projectionIsCurrent} from './paint-surface-state.mjs';
import {showGeometryStatus} from './paint-geometry-status.mjs';
import {createViewport} from './viewport3d.mjs';
import {createUVSelection} from './paint-uv-selection.mjs';
import {createPaintModeling} from './paint-modeling.mjs';
import {createModelOutliner} from './paint-model-outliner.mjs';
import {createMeshMapDialog,bindNormalBakeDialog} from './mesh-map-dialog.mjs';
import {createMaskEditor} from './paint-mask.mjs';
import {createImageViewer} from './image-viewer.mjs';
import {createPaintTextEditor} from './paint-text-editor.mjs';
import {createLiveView,detailProgressText} from './paint-live-view.mjs';
import {createSurfaceTools} from './paint-tools.mjs';
import {setupPaintLayout} from './paint-layout.mjs';
import {setupPaintDisplay} from './paint-display.mjs';
import {setupWorkspaceMotion} from './paint-workspace-motion.mjs';
import {drawingToolKey,loadPreferences,applyAppearance} from './paint-preferences.mjs';
import {setupPaintSettings} from './paint-settings.mjs';
import {enhanceSelectMenu,setSelectValue,syncSelectMenu} from './paint-select.mjs';
import {scrubNumber} from './studio-fields.mjs';
import {channelMenuIcon,decorateWorkspaceButtons,workspaceIcons} from './workspace-icons.mjs';
import {layerParent,layerChildren,layerIsVisible,layerLockOwner,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {showMarkingDialog} from './marking-dialog.mjs';
import {libraryFill} from './smart-material-placement.mjs';
import {createEffectDrag} from './material-effect-drag.mjs';
import {navigationCommand,laptopViewCommand,setNavigationPreferences} from './viewport-navigation.mjs';
import {canvasZoomPercent,canvasScale,zoomCanvas,resizeCanvas} from './paint-canvas-navigation.mjs';
import {createPaintColors,maskGray} from './paint-colors.mjs';
import {createMaskThumbnails} from './paint-mask-thumbnails.mjs';
import {startAssetDrag,currentAssetDrag,endAssetDrag,hasAssetDrag,readAssetDrag} from './paint-asset-drag.mjs';
import {setupPaintDelivery} from './paint-delivery.mjs';
import {blocksAutoPreview,completedPreviews,isPaintExport,previewLabel} from './paint-delivery-jobs.mjs';
import {setupPaintProjectDialogs} from './paint-project-dialogs.mjs';
import {effectIdAt,effectProp,layerEffectKinds} from './material-stack-effects.mjs';
import {setupMaterialLayerStack} from './material-layer-stack.mjs';
import {createMaterialProperties} from './material-properties-panel.mjs';

const $=id=>document.getElementById(id);
function syncMenuShortcuts(){
  const names={'Mod+S':'save','Mod+Z':'undo','Mod+Shift+Z':'redo'};
  for(const key of document.querySelectorAll('.app-menus kbd[data-shortcut]')){
    const binding=key.dataset.shortcut;
    key.textContent=menuShortcut(preferences.keymap['global.'+names[binding]]??binding);
  }
}
void refreshResourceDevice();
const [desktopSettings,desktopWorkspace]=await Promise.all([connectPaintSettings(window,localStorage),connectDesktopWorkspace(window)]);
setInterval(()=>{
  if(!document.hidden&&studio.budgetMode==='percent')void refreshResourceDevice();
},30000);
let preferences=desktopSettings?.initial?.preferences||loadPreferences(localStorage);
applyAppearance(preferences);
applyStudio(preferences,document.documentElement);
const names={...Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].name])),x:'横向中心',y:'纵向中心',scale:'缩放',rotation:'旋转角度'};
const geometryStatusNodes={status:$('model-geometry-status'),retry:$('model-geometry-retry'),log:$('model-geometry-log')};
geometryStatusNodes.retry.onclick=()=>run(async()=>{await post('model-prepare');liveView.refresh();});
let shaderEditor=null,historyPanel=null,libraryUI=null,areaSystem=null,taskMonitor=null;
let autoTimer=null,inspectChannel=false,inspectMask=false,isolatedLayerId=null,activeEffect=null;
const bindEffectDrag=createEffectDrag({
  read:()=>doc,canDrag:l=>!busy&&!lockOwner(l)&&!maskEditor.isOpen()&&!surfaceTools.isEditing()
});
function selectedEffectId(){
  return activeEffect&&activeEffect.layerId===selected&&activeEffect.prop===effectProp(paintTarget)?activeEffect.effectId:null;
}
let paintTarget='material';
const colorPreferenceKey='arachne-paint-colors-v1';
let savedColors;try{savedColors=JSON.parse(localStorage.getItem(colorPreferenceKey));}catch{}
const paintColors=createPaintColors(savedColors);
let uvPose={scale:1,x:0,y:0},uvPan=null;
let locatingUV=false,uvPin=null;
let uvHandHeld=false,showUVGuide=true,placingText=false;
let uvZoomTool=false,uvZoomDirection='in',uvPointerInside=false,uvZoomMode='fit';
let savingImageStroke=false;
let uiFlow=null;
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
let draftState='ready';
const checkpointReadDelay=5000;
let checkpointRead=null,checkpointReadError='',nextCheckpointRead=0;
let snapshotTag=null,projectGeneration=0,refreshSequence=0,appliedRefresh=0;
let selection=new Set(),selectionAnchor=null;
let assetGridKey='';
const canvasAssetSizes=new Map();
let collapsedFolders=new Set();
const areaButtons=[...document.querySelectorAll('[data-area-mode]')];
const addLayerControls=['fill','paint-layer','marking','add-folder','decal','uv-text-tool'].map($);
const lockOwner=layer=>doc&&layerLockOwner(doc.paint.layers,layer);
const canAddLayer=()=>doc&&!lockOwner(selectedFolder());
let layerSelectionGeneration=0,displacedLayer=null;
function syncBusyControls(){
  libraryUI?.sync();shaderEditor?.sync();historyPanel?.sync();areaSystem?.busyChanged();taskMonitor?.sync();
  for(const form of document.querySelectorAll('form[data-material-properties]'))syncPropertySaving(form);
  $('open-settings').disabled=busy||!$('open-settings').onclick;
  for(const input of $('layers').querySelectorAll('.layer-inline-opacity input[type=range],.layer-inline-blend select'))input.disabled=busy||input.hasAttribute('data-layer-locked');
  $('open-welcome').disabled=busy;
  for(const control of document.querySelectorAll('#welcome-card button,#file-new-options button'))control.disabled=busy;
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
const areaViews={modeling:'three',material:'split',drawing:'uv',animation:'three'};
let workArea='modeling',modelWireframe=false;
installKeymap(()=>preferences,()=>workArea);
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
      doc=await api(route()+'/'+direction,{revision:doc.revision});delivery.invalidatePreview();
      viewport.syncDocument(doc);render();schedulePreview(true);
    }catch(error){if(error.status===409)await refresh();throw error;}
  },
  save:async (modeling,revision,id)=>{
    if(doc?.id!==id)throw Error('当前工程已切换');
    try{
      const next=await api(route()+'/model',{revision,modeling});
      if(doc?.id!==id)throw Error('当前工程已切换');
      doc=next;delivery.invalidatePreview();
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
  hasPropertyDraft()||layerStack.isRenaming()||modelMarquee||modeler.isDragging()||surfaceTools.isEditing()||uvSelection.isDragging()||uvSelection.isTransforming()||
  maskEditor.isOpen()||paintTextEditor.isOpen||areaSystem?.isEditing());
function syncModelExportControl(){
  const hasModelEdits=!!doc?.modeling?.steps?.length;
  $('model-export').hidden=doc?.source.format!=='glb'&&!hasModelEdits;
  $('model-export').disabled=(!hasModelEdits&&doc?.source.format!=='glb')||busy||modelExporting||hasPendingProjectWrites();
}
function renderLastProjectSave(){
  const time=$('project-last-save'),savedAt=doc&&checkpoint?.savedAt;
  let label='—';
  if(doc?.untitled){
    label='未命名';
    time.removeAttribute('datetime');
    time.title='首次手动保存时命名';
  }else if(savedAt){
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
  const projectError=projectSaveErrors.get(doc?.id)||checkpointError||
    (draftState==='conflict'?'磁盘上的工程已被替换，已暂停写入。修改仍在内存中，请勿关闭工程':
      draftState==='failed'?'修改仍在内存中，请检查磁盘后点击保存重试，暂勿关闭工程':'');
  const failure=strokeError||projectError||checkpointReadError||layoutError;
  const failureLabel=strokeError?'笔触未保存':projectError?'工程保存失败':checkpointReadError?'无法读取保存状态':'布局未保存';
  const unkeyed=!!doc&&areaSystem?.pendingPose();
  const dirty=!!doc&&(doc.untitled||doc.revision!==checkpoint?.revision||unkeyed);
  const state=!doc?'empty':pending?'saving':failure?'error':desktopWorkspace?.saving?'saving':dirty?'draft':'saved';
  const label={empty:'',saving:pending?'正在保存…':'正在保存布局…',
    error:failureLabel,draft:unkeyed?'动画未插帧':doc?.untitled?'未命名工程':'未保存到正式工程',saved:'已保存'}[state];
  status.parentElement.toggleAttribute('data-dirty',dirty);
  $('project-save-button').toggleAttribute('data-dirty',dirty);
  status.dataset.state=state;if(status.textContent!==label)status.textContent=label;
  status.title=failure?failureLabel+'：'+failure:unkeyed?'当前动画修改尚未写入，请插帧或还原':
    draftState==='pending'?'正在写入恢复草稿':dirty?'修改已保留在恢复草稿中':'正式工程已保存';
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
const renderOnlyOps=new Set(['environmentPatch','animationPatch','animation','renderCamera','renderBookmark','renderLighting','renderAppearance','renderPreset','renderOptics','renderRegion','renderVisibility','renderViewLayers','sceneCollections']);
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
let materialSlot=null;
const materialTargetKey=()=> 'arachne-material-target:'+doc.id+(doc.textureSetName?':'+doc.textureSetName:'');
function activeStack(next){
  if(!next?.paint||next.id!==doc?.id||!doc.textureSetName||next.textureSetName===doc.textureSetName)return next;
  if(next.source?.reviewSource!==doc.source.reviewSource)return next;
  return materialView(next,doc.textureSetName,materialSlot);
}
function focusMaterial(name,layerId,target,slot){
  if(!doc||name===doc.source.material)return true;
  if(busy||savingImageStroke||hasPendingProjectWrites()||surfaceTools.isEditing()||maskEditor.isOpen()||
     uvSelection.isDragging()||uvSelection.isTransforming()||modeler.isDragging()||areaSystem?.strokeSaveStatus().some(s=>s.pending)){
    $('status').textContent='请先完成当前编辑，再切换纹理集';return false;
  }
  const next=materialView(doc,name,slot);
  if(next.source.material!==name){$('status').textContent='此材质没有可绘制的 UV';return false;}
  rememberMaterialTarget();clearPropertyDraft();uvSelection.clear();liveView.clear();
  materialSlot=slot??{base:next.paint.base};doc=next;
  replaceProjection=null;isolatedLayerId=null;uvPin=null;setUVLocateMode(false);setTextPlacement(false);
  layerStack.setLayerSearch(false,false);
  let saved;
  try{saved=JSON.parse(localStorage.getItem(materialTargetKey()));}catch{}
  const current=doc.paint.layers.find(l=>l.id===(layerId??saved?.layerId))??layerChildren(doc.paint.layers,null).at(-1);
  setSelection(current?[current.id]:[],{followMaterial:false});
  if(current&&hasLayerMask(current)&&(layerId?target:saved?.target)==='mask')paintTarget='mask';
  textureKey='';setSelectValue($('source'),'live');
  if(viewportReady())viewport.syncDocument(doc);
  render();schedulePreview(true);
  return true;
}
async function api(url,data,signal){
  data=targetMaterialEdit(url,data,doc);
  const write=data!==undefined&&!data?.preview&&!data?.history&&url.match(/^\/api\/projects\/([^/]+)\/paint\/(?:commands|model|mesh-edit|undo|redo|assets|image-layered|text|photo-poster|library-import|image-layer-bake|mesh-bake|mesh-mask)$/);
  const id=write?.[1];
  if(id&&savingImageStroke&&!data.strokeRequestId)throw Error('正在保存笔触，请稍后再试');
  if(id){projectWrites.set(id,(projectWrites.get(id)||0)+1);syncSlowWriteIndicator();}
  try{
    const op=data?.operations?.length===1?data.operations[0]?.op:null;
    const history=url.endsWith('/paint/undo')||url.endsWith('/paint/redo');
    const drawing=history||Array.isArray(data?.operations)&&data.operations.length&&data.operations.every(o=>o?.op==='image');
    const receipt=op==='environmentPatch'&&doc?.paint.renderLighting?.world?.hdr?'environment':
      op==='animationPatch'&&doc?.paint.animation?'animation':
      drawing&&globalThis.crypto?.subtle&&denseDrawing(doc?.paint.imageDocuments)?'drawing':null;
    const keep=receipt&&id&&id===doc?.id&&(history||url.endsWith('/paint/commands'))&&data.revision===doc.revision?projectDocument(doc):null;
    let response;
    const layered=url.endsWith('/paint/image-layered');
    if((layered||url.endsWith('/paint/assets'))&&data?.data instanceof Blob){
      const {data:body,...options}=data;
      if(layered&&body.size>512*1024*1024)throw Error('分层图像不能超过 512 MiB');
      if(!layered&&((options.imageBytes??body.size)>pngFileLimit||options.profileBytes>pngProfileLimit))
        throw Error(pngFileError);
      response=await fetch(url+'?options='+encodeURIComponent(JSON.stringify(options)),{
        method:'POST',headers:{'Content-Type':layered||options.profileBytes?'application/octet-stream':'image/png'},body,signal
      });
      if(layered&&response.status===204)throw Object.assign(Error('工程已变化，请重新打开分层文件'),{status:409});
      if(layered&&response.status===422){
        const choice=await response.json();
        if(!options.composite&&typeof choice.compositeOption==='string'&&choice.compositeOption)return choice;
        throw Error(choice.error||'无法打开分层文件');
      }
    }else{
      response=await fetch(keep?url+'?receipt='+receipt:url,data===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal,
        ...(data?.strokeRequestId?{signal:AbortSignal.timeout(15000)}:{})});
    }
    if(response.ok&&response.headers.get('content-type')===meshMime)return decodeMesh(await response.arrayBuffer());
    let reply=await responseJson(response);
    if(keep&&receipt==='drawing'&&reply.retainedDrawing){
      const merged=await mergeDrawingReceipt(keep,reply);
      // The write has already succeeded. Refresh, never resubmit, if
      // this tab lacks any retained block or cannot verify it.
      reply=merged??await responseJson(await fetch('/api/projects/'+id,{signal}));
      if(doc?.id!==id||doc.revision!==keep.revision||reply.id!==id||reply.revision!==keep.revision+1)
        throw Object.assign(Error('工程修订已变化'),{status:409});
    }
    const animationReply=keep&&(reply.animationTracks||reply.animationTiming||reply.animationBrush);
    if(keep&&(reply.retainedPanorama||animationReply)){
      if(reply.id!==id||reply.revision!==keep.revision+1||doc?.id!==id||doc.revision!==keep.revision)
        throw Object.assign(Error('工程修订已变化'),{status:409});
      if(animationReply)reply=mergeTrackReceipt(keep,reply);
      else{
        reply.lighting.world.hdr=keep.paint.renderLighting.world.hdr;
        reply={...keep,revision:reply.revision,updated:reply.updated,paint:{...keep.paint,renderLighting:reply.lighting}};
      }
    }
    const result=activeStack(reply);
    if(result?.document?.paint)result.document=activeStack(result.document);
    if(id){
      if(id===doc?.id&&url.endsWith('/library-import')&&result.notice)$('status').textContent=result.notice;
      if(id===doc?.id&&response.headers.has('X-Arachne-Draft'))draftState=response.headers.get('X-Arachne-Draft');
      projectSaveErrors.delete(id);
      if(url.endsWith('/commands')&&result.id===id&&result.revision===data.revision+1&&
         data.operations?.length&&data.operations.every(({op})=>renderOnlyOps.has(op)))
        areaSystem?.retainMaterialForRenderEdit(id,data.revision,result.revision);
    }
    return result;
  }catch(error){
    // Rejecting an external layered file does not invalidate a saved project.
    if(id&&!signal?.aborted&&!url.endsWith('/paint/image-layered'))projectSaveErrors.set(id,error.message);
    throw error;
  }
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
function layer(){return doc.paint.layers.find(l=>l.id===selected);}
function setSelection(ids=[], {current=ids.at(-1)??null,anchor=current,followMaterial=true}={}){
  layerSelectionGeneration++;displacedLayer=null;
  const leavingMask=paintTarget==='mask';
  selection=new Set(ids);selected=current;selectionAnchor=anchor;inspectMask=false;activeEffect=null;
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
  const key=materialTargetKey();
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
  if(!doc||doc.pendingTextureSet||$('source').value!=='live')return null;
  // The modular editors own live compositing while the legacy canvas is parked.
  if(areaSystem&&$('live-uv').closest('#editor-parking,[inert]'))return null;
  const {id,revision}=doc,inspectMask=inspectedMask()?.id,isolatedLayer=isolatedLayerId||undefined;
  return {id,revision,textureSet:doc.textureSetName,modeling:!!doc.modeling?.steps?.length||Object.keys(doc.paint.surfaceBindings||{}).some(key=>key!=='original'),inspectMask,isolatedLayer,channel:$('channel').value,solo:inspectChannel,
    preview3D:!$('viewport').hidden&&viewportReady(),
    detail:preferences.autoDetail,detailDelay:preferences.detailDelay,
    key:JSON.stringify([id,revision,doc.source.material,inspectMask,isolatedLayer])};
}
const liveView=createLiveView({viewport,canvas:$('live-uv'),guide:$('uv-guide'),context:liveContext,
  onStatus:(text,error,detail)=>{
    $('viewport-status').textContent=text;$('viewport-status').dataset.error=String(!!error);
    if(!detail)return;
    const output=$('live-resolution'),{size,revision,phase,message,failedSize}=detail;
    output.hidden=phase==='hidden';output.dataset.phase=phase;
    output.dataset.resolution=String(size);output.dataset.revision=String(revision??'');
    output.textContent=(size?`${size} × ${size}${size===4096?' 4K'+(detail.cached?' 缓存':''):''}`:'实时预览')+
      (phase==='refining'?'，'+detailProgressText(detail):phase==='retrying'?'，预览暂不可用，正在重试…':phase==='error'?`，${failedSize===4096?'4K 更新失败':'预览更新失败'}`:phase==='fast'?(preferences.autoDetail?'，快速预览':'，快速预览，自动 4K 已关闭'):'');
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
    await api('/api/projects/'+origin.id+'/paint/assets',{revision:origin.revision,nodeId,...(origin.target?{materialId:origin.target.id}:{}),name:file.name,data:file});
  },$('shader-error')),
  save:(graph,origin,basePatch)=>run(async()=>{
    if(doc.id!==origin.id)throw Error('当前工程已切换');
    const edit=origin.target?{op:'library',library:origin.target.library,id:origin.target.id,action:'update',patch:{graph}}:
      basePatch?{op:'base',patch:basePatch}:{op:'shader',graph};
    await api(route()+'/commands',{revision:origin.revision,operations:[edit]});
    delivery.invalidatePreview();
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
  onImportedImage:id=>{
    selectedAsset=id;
    if(!filteredAssets([doc.paint.assets[id]]).length)$('asset-search').value='';
    renderAssets();renderAssetRoles();libraryUI.sync();
  },
  prepareSmartApply,
  importResource:async(item,libraryRevision,placement)=>{
    const origin={id:doc.id,revision:doc.revision};
    const maskTarget=item.kind==='smartMasks'&&selection.size===1?layer()?.id:undefined;
    let result;
    const ok=await run(async()=>{
      if(item.kind==='smartMasks'&&!maskTarget)throw Error('请选中一个图层后应用智能蒙版');
      result=await api('/api/projects/'+origin.id+'/paint/library-import',{revision:origin.revision,libraryRevision,id:item.id,placement,maskTarget});
    });
    if(ok&&maskTarget&&doc.id===origin.id){
      const current=doc.paint.layers.find(l=>l.id===maskTarget);
      if(current){revealEffects(maskTarget);await selectMaskTarget(current);}
    }
    return ok===true?result:false;
  },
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
const meshMaps=createMeshMapDialog({read:()=>doc,api,refresh,assetUrl});
bindNormalBakeDialog({read:()=>doc,refresh,assetUrl});
// Panel callbacks may run after a selection, document or workspace change.
// Keep reads live and share the workbench's existing command and undo paths.
const materialPanels={
  session:{
    get doc(){return doc;},
    get selected(){return selected;},
    get selection(){return selection;},
    get busy(){return busy;},
    get libraryUI(){return libraryUI;},
    get areaSystem(){return areaSystem;},
    get workArea(){return workArea;},
    get collapsedFolders(){return collapsedFolders;},
    get layerSelectionGeneration(){return layerSelectionGeneration;},
    get inspectMask(){return inspectMask;},set inspectMask(value){inspectMask=value;},
    get isolatedLayerId(){return isolatedLayerId;},set isolatedLayerId(value){isolatedLayerId=value;},
    get activeEffect(){return activeEffect;},set activeEffect(value){activeEffect=value;},
    get paintTarget(){return paintTarget;},set paintTarget(value){paintTarget=value;},
  },
  names,element,localButton,button,api,run,command,refresh,render,updatePaintDraft,
  layer,lockOwner,canAddLayer,setSelection,selectMaterialLayerById,selectedEffectId,
  saveCollapsedFolders,addAndSelect,duplicateSelection,materialLayerOperation,openMarking,
  maskEditor,surfaceTools,uvSelection,meshMaps,bindEffectDrag,activateSurface
};
const layerStack=setupMaterialLayerStack(materialPanels,{
  paintTextEditor,maskThumbnails,inspectedMask,selectNewLayers,renderTexture,renderDrawingLayerSettings
});
const {
  selectMaskTarget,revealEffects,isLayerUnder,clearLayerIsolation,clearMaterialInspection,toggleLayerIsolation,
  startLayerRename,layerPlacementView,mountLayerList,openMaterialLayerMenu,materialLayerCommands,materialLayerDrag
}=layerStack;
const {renderProperties,clearPropertyDraft,hasPropertyDraft}=createMaterialProperties(materialPanels,layerStack,{
  liveContext,assetUrl,showAsset,syncPropertySaving,edit,paintColors,changePaintColors,maskOptions,
  viewportReady,editTextLayer,groupSelection,duplicateSelection,deliveryViewport,selectWorkArea,
  beginReprojection(layerId){
    if(areaSystem){areaSystem.reproject(layerId);return;}
    replaceProjection={projectId:doc.id,revision:doc.revision,layerId};
    activateSurface('place');$('status').textContent='在模型上点击新的贴花落点，Esc 取消';
  }
});

async function renderTexture(previews=completedPreviews(jobs)){
  const j=previews[0],mode=$('source').value,channel=$('channel').value;
  $('uv-guide-toggle').hidden=mode!=='live';
  $('uv-guide').hidden=mode!=='live'||!showUVGuide||channel==='coverage';
  if(mode==='live'){
    textureKey='';
    $('texture').hidden=true;$('live-uv').hidden=false;$('uv-unavailable').hidden=true;
    $('uv-wipe-control').hidden=$('uv-wipe-overlay').hidden=true;
    $('uv-version').textContent=inspectMask?'表面蒙版 '+layer()?.name:
      isolatedLayerId?'独显 '+doc.paint.layers.find(item=>item.id===isolatedLayerId)?.name:
      channel==='coverage'?'红色保护　黄色共享 UV　青色写入':'实时 UV　'+names[channel];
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
  const reference=previews.find(job=>job.id===$('compare-preview').value);
  const uvUrl=reference?(channel==='color'?reference.colorUrl:channel==='coverage'?reference.coverageUrl:reference.materialUrls?.[channel]):inspectionUrl;
  $('texture').hidden=!uvUrl;
  $('uv-unavailable').hidden=!!uvUrl;
  if(uvUrl&&$('texture').getAttribute('src')!==uvUrl)$('texture').src=uvUrl;
  const wiping=!!(reference&&uvUrl&&inspectionUrl);
  $('uv-wipe-control').hidden=!wiping;
  $('uv-wipe-overlay').hidden=!wiping;
  if(wiping&&$('uv-wipe-texture').getAttribute('src')!==inspectionUrl)$('uv-wipe-texture').src=inspectionUrl;
  $('uv-version').textContent=reference?`对照　${previewLabel(reference)} r${reference.revision}${wiping?' / 当前':''}`:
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
    textureLabel:solo?'通道检查　'+(names[channel]||'写入诊断'):'PBR 涂装'});
  if(textureKey===key)viewport.setUnlit(solo);
}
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
  if(activeEffect&&!layer()?.[effectProp(paintTarget)]?.some((e,i)=>effectIdAt(e,i)===selectedEffectId()))activeEffect=null;
  rememberMaterialTarget();
  $('revision').textContent='修订 '+doc.revision;
  if(isolatedLayerId&&!doc.paint.layers.some(l=>l.id===isolatedLayerId))isolatedLayerId=null;
  if(!inspectedMask())inspectMask=false;
  $('exit-mask-inspection').hidden=!inspectMask;
  layerStack.sync(keepLayerRows);
  renderProjection();
  renderAssets();renderAssetRoles();renderProperties();uvSelection.sync();renderJobs();
  surfaceTools.render();
  renderCanvasChrome();areaSystem?.sync();cliFollow.sync();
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
    const img=element('img');img.alt='';img.draggable=false;img.loading='lazy';img.decoding='async';
    img.src=route()+'/assets/'+a.id+'/preview';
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
const workbenchStatus=$('status');
new MutationObserver(()=>{workbenchStatus.title=workbenchStatus.textContent;})
  .observe(workbenchStatus,{childList:true,characterData:true,subtree:true});
const cliFollow=createCliFollow({
  button:$('agent-follow'),notice:$('cli-material-notice'),read:()=>doc,areas:()=>areaSystem,
  blocked:()=>busy||savingImageStroke||hasPendingProjectWrites()||hasActiveEdits()||
    !!document.querySelector('dialog[open]')||areaSystem?.strokeSaveStatus().some(item=>item.pending),
  refresh:pollProject,undo:()=>$('undo')?.click(),report:message=>{$('status').textContent=message;}
});
function applyDocumentUpdate(nextDoc,{checkCheckpoint=false,imageLayout=false}={}){
  if(!doc||!nextDoc||nextDoc.id!==doc.id||nextDoc.revision<doc.revision)return false;
  nextDoc=activeStack(nextDoc);
  const changed=doc.revision!==nextDoc.revision;
  if(changed){
    if(doc.untitled&&(!doc.revision||!nextDoc.untitled))void refreshRecentProjects();
    delivery.invalidatePreview();
    snapshotTag=null;
    if(checkCheckpoint&&!checkpointSaving)void refreshSaveCheckpoint();
    // A simple image transform or isolated brush mark changes no geometry,
    // assets or material stack. Notify every drawing view once.
    if(imageLayout&&nextDoc.revision===doc.revision+1){
      doc=nextDoc;
      if(viewportReady())viewport.syncDocument(doc);
      $('revision').textContent='修订 '+doc.revision;
      renderProjectState();historyPanel?.sync();renderJobs();cliFollow.sync();
      areaSystem?.syncImageLayout(doc);
      schedulePreview(true);
      return true;
    }
  }
  const previousLayers=doc.paint.layers;
  const changedFilm=!!doc.composition!==!!nextDoc.composition;
  doc=nextDoc;
  void film.sync(doc);
  if(changedFilm)areaSystem?.areas.useComposition(!!doc.composition&&activeExtension('video'));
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
  // A poll may read the revision that the server has just committed before
  // the compact write receipt reaches us. Do not replace its merge base.
  // Recheck after each await, including polls started before the write.
  const superseded=()=>generation!==projectGeneration||sequence<appliedRefresh||projectWrites.get(doc?.id)>0;
  const headers=snapshotTag?.revision===revision?{'If-None-Match':snapshotTag.value}:{};
  const response=await fetch(route()+'?knownRevision='+revision+'&jobProgress=2',{headers,cache:'no-store',signal});
  if(superseded()){void response.body?.cancel().catch(()=>{});return;}
  const draft=response.headers.get('X-Arachne-Draft');
  if(draft&&revision===doc.revision&&draftState!==draft){
    draftState=draft;renderProjectState();
  }
  if(response.status===304){appliedRefresh=sequence;await refreshGeometry();return;}
  const {document,jobs:next,jobUpdates}=await responseJson(response);
  const returnedRevision=document?.revision??revision;
  if(superseded()||returnedRevision<doc.revision)return;
  if(jobUpdates){
    if(snapshotTag?.value!==headers['If-None-Match'])return;
    const indices=jobUpdates.map(patch=>jobs.findIndex(job=>job.id===patch.id&&job.status==='running'));
    if(indices.includes(-1)){snapshotTag=null;return;}
    indices.forEach((index,i)=>{jobs[index]={...jobs[index],...jobUpdates[i]};});
  }else jobs=next;
  appliedRefresh=sequence;
  const value=response.headers.get('etag');
  snapshotTag=value?{revision:returnedRevision,value}:null;
  if(jobUpdates){
    // Changes of stage never invalidate textures or completed outputs.
    renderSamplingProgress(jobUpdates);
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
async function run(action,errorOutput=null,{backgroundStroke=false,lightweight=false,imageLayout=false,localStroke}={}){
  if(lightweight){
    const task=lightRunQueue.then(()=>runNow(action,errorOutput,{backgroundStroke:false,lightweight:true,imageLayout}));
    lightRunQueue=task.catch(()=>{});
    return task;
  }
  return runNow(action,errorOutput,{backgroundStroke,lightweight:false,localStroke});
}
async function runNow(action,errorOutput=null,{backgroundStroke=false,lightweight=false,imageLayout=false,localStroke}={}){
  if(busy)return;
  if(savingImageStroke){
    if(errorOutput!==false)(errorOutput||$('status')).textContent='正在保存笔触，请稍后再试';
    return false;
  }
  if(surfaceTools.isEditing()||modelMarquee||modeler.isDragging()||uvSelection.isDragging())return false;
  if(maskEditor.isOpen()){ $('mask-status').textContent='请先保存或取消当前蒙版';return; }
  let publishedLayout=false;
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
      const layoutOnly=returnedDoc.revision===doc.revision+1&&(imageLayout||localStroke?.(returnedDoc));
      applyDocumentUpdate(returnedDoc,{imageLayout:layoutOnly});
      publishedLayout=layoutOnly;
      if(!layoutOnly)void refreshGeometry();
    }else{
      await refresh();
    }
    uiFlow?.onCommandSuccess();
    return true;
  }
  catch(error){
    uiFlow?.onCommandError(error);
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
    if(!publishedLayout){surfaceTools.render();uvSelection.sync();areaSystem?.sync();}
    if(!lightweight&&document.activeElement===document.body&&focusedProperties?.getClientRects().length)focusedProperties.focus({preventScroll:true});
  }
}
async function projects({manage=false}={}){
  if(manage)return (await api('/api/projects?manage=1')).filter(p=>p.workflowType==='pbr_paint');
  // An untouched template has nothing to recover and should not crowd the project lists.
  return (await api('/api/projects')).filter(project=>project.workflowType==='pbr_paint'&&(!project.untitled||project.revision>0));
}
function readSaveCheckpoint(id,opening=false){
  return api('/api/projects/'+id+'/paint/save-checkpoint'+(opening?'?opening=1':''),undefined,AbortSignal.timeout(checkpointReadDelay));
}
async function flushDraft(){
  if(!doc||draftState==='ready')return;
  const current=doc;
  try{
    const saved=await api(route()+'/flush-draft',{});
    if(doc===current&&saved.revision===current.revision)draftState='ready';
  }catch(error){
    if(doc===current){if(draftState!=='conflict')draftState='failed';renderProjectState();}
    throw error;
  }
}
async function load(id,{initialLayer,restoring=false,filmAssets}={}){
  if(checkpointSaving||hasPendingProjectWrites())throw Error('正在保存工程，请稍后再切换');
  if(areaSystem?.strokeSaveStatus().some(item=>item.pending))throw Error('请先保存或放弃待保存的笔触，再切换工程');
  if(maskEditor.isOpen())throw Error('请先保存或取消当前蒙版');
  await flushDraft();
  if(!/^[\w-]{1,100}$/.test(id))throw Object.assign(Error('工程 ID 无效'),{status:400});
  const url='/api/projects/'+encodeURIComponent(id);
  let next=await api(url);
  if(next.workflowType!=='pbr_paint')throw Error('请选择涂装工程');
  if(!next.paint.workingColorSpace)next=await api(url+'/paint/working-color-space',{});
  let snapshot=null,readError='';
  try{snapshot=await readSaveCheckpoint(id,true);}
  catch(error){readError=error.message;}
  checkpoint=snapshot;checkpointError='';nextAutoSave=0;draftState='ready';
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
  uiFlow?.close();uiFlow=null;
  doc=next;materialSlot=doc.textureSetName?{base:doc.paint.base}:null;projectGeneration++;snapshotTag=null;projectSaveErrors.delete(id);cliFollow.open(names);
  layerStack.setLayerSearch(false,false);
  delivery.resetBackup();
  collapsedFolders=new Set();
  layerStack.restoreEffectFolds(id);
  try{
    const stored=JSON.parse(localStorage.getItem('arachne-paint-folders-'+id));
    if(Array.isArray(stored))collapsedFolders=new Set(stored);
  }catch{}
  let savedTarget;try{savedTarget=JSON.parse(localStorage.getItem(materialTargetKey()));}catch{}
  const active=initialLayer===undefined&&!savedTarget?layerChildren(next.paint.layers,null).at(-1):
    next.paint.layers.find(item=>item.id===(initialLayer??savedTarget?.layerId));
  setSelection(active?[active.id]:[],{followMaterial:initialLayer!==undefined});
  if(initialLayer===undefined&&savedTarget?.target==='mask'&&active&&hasLayerMask(active))paintTarget='mask';
  selectedAsset=null;jobs=[];$('asset-search').value='';setSelectValue($('compare-preview'),'');inspectChannel=false;viewport.setUnlit(false);resetUV();textureKey='';delivery.invalidatePreview();
  updateProjectUrl();
  await film.sync(doc,filmAssets);
  areaSystem?.areas.useComposition(film.active);
  if(film.active)areaSystem?.areas.switchWorkspace('animation',{loading:true});
  if(doc.composition&&!activeExtension('video'))$('extension-notice').hidden=false;
  else $('extension-notice').hidden=true;
  rememberWorkbenchSession();
  setSelectValue($('source'),'live');surfaceTools.setMode('orbit');
  render();
  showView(view);
  rememberProjectOpen(id,restoring);
  if(snapshot?.interrupted)$('status').textContent=studio.locale==='en'
    ?'Interrupted edits found. Restore a copy in Settings → Editing & Saving.'
    :'发现未写完的编辑，可在「设置 → 编辑与保存」恢复为副本';
  void refreshRecentProjects();
  if(usesLegacyBlend(next)){
    $('legacy-model-message').textContent=legacyBlendNotice;
    $('legacy-model-dialog').showModal();
  }
}
function canOpenProjectDialog(){
  if(checkpointSaving||hasPendingProjectWrites()||areaSystem?.strokeSaveStatus().some(item=>item.pending))return false;
  return !busy&&!hasActiveEdits()&&!document.querySelector('dialog[open]');
}
const {openProjectCopy,refreshRecentProjects}=setupPaintProjectDialogs({
  project:()=>doc,projects,load,canOpen:canOpenProjectDialog,run,post,responseJson,
  create:()=>newProjectFromTemplate.configure('general'),
  manage:(id,input)=>api('/api/projects/'+encodeURIComponent(id)+'/manage',input),
  renderProjectState,saveWorkbench,isSaving:()=>checkpointSaving,saveError:()=>checkpointError
});
setupPaintColorPicker();

historyPanel=setupPaintHistory({anchor:$('project-history-button'),trigger:$('open-history'),panel:$('history-dialog'),read:()=>doc,load:id=>api('/api/projects/'+id+'/paint/history'),canEdit:()=>!busy&&!modeler.isDragging()&&!surfaceTools.isEditing()&&!uvSelection.isDragging()&&!uvSelection.isTransforming(),
  restore:(direction,steps,origin)=>travelWithLayerSelection(()=>run(async()=>{
    if(doc.id!==origin.id)throw Error('当前工程已切换');
    const restored=await api('/api/projects/'+origin.id+'/paint/'+direction,{revision:origin.revision,steps});
    delivery.invalidatePreview();
    return restored;
  },$('history-error')))});
const newPaintDialog=$('new-paint-dialog'),importDialog=$('paint-import-dialog');
async function sendComposition(target,project,assets,upload){
  const endpoint='/api/projects/'+target.id+'/composition?revision='+target.revision;
  if(!upload)return api(endpoint,project);
  const [{encodeComposition},{zipSync}]=await Promise.all([
    import('./composition-project.mjs'),import('three/addons/libs/fflate.module.js')
  ]);
  const body=await encodeComposition(project,assets,zipSync);
  return responseJson(await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/zip'},body:new Blob([body])}));
}
const film=compositionWorkspace({areas:()=>areaSystem.areas,report:message=>$('status').textContent=message,
  async write(id,p,assets,upload){
    if(id!==doc?.id)throw Error('工程已切换');
    let result,problem;
    const ok=await run(async()=>{
      try{return result=await sendComposition(doc,p,assets,upload);}
      catch(error){problem=error;throw error;}
    });
    if(!ok)throw problem??Error('请完成当前编辑后再试');
    return result;
  }
});
async function importFilm(data){
  if(!activeExtension('video'))throw Error('请在设置中启用视频剪辑插件');
  const {project,assets}=data;
  let target;
  if(project.profile==='interlace'){
    const {compositionScene}=await import('./composition-scene.mjs');
    const model=await compositionScene(data);
    target=await responseJson(await fetch('/api/projects/model-import?name='+encodeURIComponent(project.name)+'&workingColorSpace=srgb',{
      method:'POST',headers:{'Content-Type':'model/gltf-binary'},body:model}));
  }else{
    target=await api('/api/projects',{workflowType:'pbr_paint',name:project.name,projectTemplate:'modeling',workingColorSpace:'srgb'});
  }
  await sendComposition(target,project,assets,true);
  await load(target.id,{filmAssets:assets});
}
const newProjectFromTemplate=setupProjectFiles({
  async openMmd(id){
    await load(id);
    areaSystem.areas.switchWorkspace('animation',{loading:true});
  },
  composition:(data,error)=>run(async()=>{
    if(data)return importFilm(data);
    const {blankComposition}=await import('./composition-project.mjs');
    const blank=blankComposition();
    if(!doc||doc.composition)return importFilm(blank);
    blank.project.name=doc.name;
    const next=await sendComposition(doc,blank.project,blank.assets,false);
    applyDocumentUpdate(next);
    areaSystem.areas.switchWorkspace('animation',{loading:true});
    return next;
  },error),
  canOpen:canOpenProjectDialog,notice:message=>$('status').textContent=message,
  activateTemplate(key){
    const {area}=projectTemplates[key],areas=areaSystem.areas;
    if(!areas.switchWorkspace(area))return;
    if(key==='drawing'){
      const [[id,image]]=Object.entries(doc.paint.imageDocuments);
      areaSystem.openImage(id,image.layers[0].id);
      return;
    }
    areas.openEditor('viewport');
    const view=areas.active?.kind==='viewport'?areas.active:areas.editors().find(editor=>editor.kind==='viewport');
    view?.startTemplate(key);
    if(key==='material')areas.openEditor('shader');
  },
  create:(name,model,error,material,projectTemplate,preserveTextures,upAxis,workingColorSpace,canvas)=>run(async()=>{
    const options=new URLSearchParams({name,workingColorSpace,projectTemplate,...(material==null?{}:{material}),...(!preserveTextures?{textures:'blank'}:{})});
    let project;
    if(model?.repeatUV)options.set('repeatUV','1');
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
    }else project=await api('/api/projects',{workflowType:'pbr_paint',name,projectTemplate,canvas,workingColorSpace});
    await load(project.id,{initialLayer:projectTemplate==='texture'?project.paint.layers.at(-1)?.id:undefined});
  },error),
  restore:(archive,error)=>run(async()=>{
    const response=await fetch('/api/projects/paint-import?receipt=1',{method:'POST',
      headers:{'Content-Type':'application/zip'},body:archive});
    const project=await responseJson(response);
    await load(project.id);
  },error)
});
setupCommandPicker({canOpen:canOpenProjectDialog,guideCommands:()=>areaSystem?.guideCommands()??[]});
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
function openMarking({layer,regions,slot}={}){
  if(!doc||!areaSystem||busy||savingImageStroke)return;
  const project=areaSystem.project;
  if(project.document?.id!==doc.id||project.document.revision!==doc.revision)return;
  slot??=doc.source.material;
  const primary=slot===doc.source.material,stack=primary?doc.paint:doc.paint.textureSets?.[slot];
  const folder=primary&&!layer?fillDestination('创建参数化图形'):{};
  const owner=layer&&layerLockOwner(stack.layers,layer);
  if(owner||folder.locked){$('status').textContent=owner?'「'+owner.name+'」已锁定':folder.description;return;}
  try{
    showMarkingDialog({project,slot,layer,regions,api,parentId:folder.parentId,
      foreground:paintColors.pair('paint').foreground,onSaved:captureLayerReveal()});
  }catch(error){$('status').textContent=error.message;}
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
  if(doc.pendingTextureSet&&added.length>operations.length)added.shift();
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
function duplicateSelection(ids=[...selection]){
  return addAndSelect(ids.length===1?{op:'duplicate',id:ids[0]}:{op:'duplicate',ids});
}
$('add-folder').onclick=()=>run(()=>addAndSelect(materialLayerOperation('group')));
$('marking').onclick=()=>openMarking();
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
    body:JSON.stringify({revision:doc.revision,textureSet:doc.textureSetName,pickUv:[hit.u,hit.v]})});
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
async function importProjectMaps(files,origin,stroke=null){
  let result,failure;
  const ok=await run(async()=>{
    try{
      if(!origin||doc?.id!==origin.id||doc.revision!==origin.revision)throw Error('工程修订已变化，请重新选择贴图');
      const body=new FormData();
      for(const file of files)body.append('image',file);
      const params=new URLSearchParams({revision:origin.revision});
      if(stroke&&!stroke.relinks){
        params.set('udimSlot',stroke.slot);
        params.set('udimChannel',stroke.channel);
        if(stroke.tiles)params.set('udimTiles',stroke.tiles.join(','));
      }
      const response=await fetch('/api/projects/'+origin.id+'/paint/material-maps?'+params,{method:'POST',body,
        headers:stroke?.relinks?{'X-Material-Relinks':JSON.stringify(stroke.relinks)}:
          stroke?.edits?{'X-UDIM-Edits':JSON.stringify(stroke.edits)}:{}});
      result=await responseJson(response);
      if(stroke)return result.document;
    }catch(error){failure=error;throw error;}
  });
  if(ok!==true)throw failure||Error('请结束当前操作后再导入贴图');
  return result.uploaded;
}
async function importAsset(blob,name,placement){
  const target={id:doc.id,revision:doc.revision};
  const {asset,document}=await api('/api/projects/'+target.id+'/paint/assets',{revision:target.revision,name,data:blob,placement});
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
  if(!doc||!$('auto-preview').checked||autoTimer!==null||blocksAutoPreview(jobs,doc.revision))return;
  const projectId=doc.id,revision=doc.revision;
  autoTimer=setTimeout(()=>{
    autoTimer=null;
    if(doc?.id!==projectId||doc.revision!==revision||!$('auto-preview').checked||busy||polling||
       blocksAutoPreview(jobs,revision))return;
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
  // A material row can be focused in either layer list, independently of
  // the last canvas used. Keep text fields and canvas shortcuts local.
  const layerAction=(event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey&&
    ['d','j','g'].includes(event.key.toLowerCase())&&event.target.matches?.(
      '#layers .layer-select[aria-pressed=true],[data-material-layer-id] .editor-layer-name[aria-pressed=true]');
  // A refreshed property or layer row may have just removed the focused
  // control. Route only history shortcuts from the resulting empty focus.
  const rootHistory=event.target===document.body&&(event.metaKey||event.ctrlKey)&&
    !event.altKey&&event.key.toLowerCase()==='z'&&!document.querySelector('dialog[open],:popover-open');
  if(areaSystem&&!layerAction&&!rootHistory&&!areaSystem.legacyKeyboard(event))return;
  if(!doc||historyPanel?.isOpen()||assetViewer.isOpen||paintTextEditor.isOpen||newPaintDialog.open||importDialog.open||$('mask-editor').open||$('delivery-dialog').open||$('settings-dialog').open||$('project-dialog').open||event.defaultPrevented||
     event.target.closest?.('input,textarea,select,.custom-select,[contenteditable]'))return;
  const key=event.key.toLowerCase();
  if(layerAction){
    event.preventDefault();
    if(!event.repeat&&selection.size&&!modelMarquee&&!uvSelection.isTransforming())
      void run(key==='g'?groupSelection:duplicateSelection);
    return;
  }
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
function deliveryViewport(){return areaSystem?.deliveryViewport()||viewport;}
function visibleDeliveryCamera(){return areaSystem?!!areaSystem.deliveryViewport():workArea==='material'&&!$('viewport').hidden&&viewportReady();}
const delivery=setupPaintDelivery({
  read:()=>({doc,jobs,busy}),areas:()=>areaSystem,deliveryViewport,visibleDeliveryCamera,
  canOpen:canOpenProjectDialog,maskOpen:()=>maskEditor.isOpen(),run,command,api,post,
  renderTexture,syncMonitor:()=>taskMonitor?.sync(),element
});
const {renderJobs,renderSamplingProgress,syncDeliveryPreferences,renderSettingsBridge,renderResultsBridge}=delivery;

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
    if(doc?.id===id)$('status').textContent='已导出模型 GLB　r'+revision;
  }catch(error){if(doc?.id===id)$('status').textContent=error.message;}
  finally{
    modelExporting=false;
    renderProjectState();
  }
};
$('viewport').addEventListener('viewport-camera',()=>{
  $('model-ortho').setAttribute('aria-pressed',String($('viewport').dataset.projection==='orthographic'));
  modeler.syncCamera();
  delivery.checkApprovedCamera(()=>viewport.getRenderSettings().camera);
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
  $('canvas-document-channel').textContent=paintTarget==='mask'?'蒙版 8 位':$('channel').value==='color'?'颜色 RGB / 8':(names[$('channel').value]||'写入诊断')+' · 8 位';
  const selectedItems=doc?doc.paint.layers.filter(item=>selection.has(item.id)):[];
  const activeItem=selection.size===1?layer():null;
  const singleEditable=!!doc&&!busy&&!!activeItem&&!lockOwner(activeItem)&&!uvSelection.isTransforming();
  $('add-layer-mask').disabled=!singleEditable;
  $('add-layer-effect').disabled=!singleEditable||((activeItem?.maskEffects?.length||0)>=maskEffectLimit&&
    (!layerEffectKinds(activeItem).length||(activeItem.layerEffects?.length||0)>=maskEffectLimit));
  const deleteBtn=$('delete-material-layer');
  deleteBtn.disabled=!doc||busy||!selectedItems.length||selectedItems.some(lockOwner)||uvSelection.isTransforming();
  const deleteHint=activeItem&&selectedEffectId()?(paintTarget==='mask'?'删除选中的蒙版效果 · Delete':'删除选中的图层效果 · Delete'):
    activeItem&&paintTarget==='mask'&&hasLayerMask(activeItem)?'删除选中的蒙版 · Delete':'删除所选图层 · Delete';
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
  $('canvas-navigation-hint').textContent=uvZoomTool?'单击缩放，Option 反向，空格拖动':'空格拖动画布，双击抓手适应画布';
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
  const keys={...preferences.bindings};
  for(const name of ['brush','eraser','hand'])keys[name]=preferences.keymap['drawing.'+name]??keys[name];
  $('surface-orbit').title=area==='drawing'?'抓手 · '+keys.hand:'查看模型 · H';
  $('surface-paint').title=area==='drawing'?'画笔 · '+keys.brush+' · Shift 拖动直线':'三维画笔 · B';
  $('uv-eraser-tool').title='橡皮擦 · '+keys.eraser+' · Shift 拖动直线';
}
function applySettings(bundle,tools){
  if(bundle.preferences.studio.agentAccess!==preferences.studio.agentAccess)uiFlow?.close();
  preferences=bundle.preferences;applyStudio(preferences,document.documentElement);setNavigationPreferences(preferences);applyAppearance(preferences);workspaceMotion.setMotion(preferences.motion);
  syncMenuShortcuts();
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
  canOpen:()=>!busy&&!savingAutoSave&&!drag&&!modelMarquee&&!modeler.isDragging()&&!surfaceTools.isEditing()&&!uvSelection.isDragging()&&!uvSelection.isTransforming()&&!hasPropertyDraft(),
  apply:applySettings,
  save:desktopSettings.save,
  refresh:refreshSettings,
  recovery:async(token,options)=>{
    if(!doc)return null;
    const id=doc.id;
    const data=await api(route()+'/recovery',token?{version:token,...options}:undefined);
    if(doc?.id!==id)throw Error('当前工程已切换，请重新打开设置');
    return data;
  },
  historyUsage:()=>doc?api(route()+'/history-usage'):null,
  storageLabel:desktopSettings.desktop?'设置保存在本机':'保存策略由本机共享'
});
decorateWorkspaceButtons(document,{
  '#model-frame-selection':'focus','#model-box-select':'marquee','#uv-select-tool':'marquee','#uv-lasso-tool':'lasso',
  '#uv-transform-tool':'transform','#uv-text-tool':'text','#surface-orbit':'hand',
  '#uv-zoom-tool':'search',
  '#surface-paint':'brush','#surface-sample':'eyedropper','#surface-mask':'mask',
  '#uv-eraser-tool':'eraser','#fill':'fillLayer','#marking':'marking','#paint-layer':'brush','#asset-view':'image',
  '#add-layer-effect':'wand','#add-layer-mask':'mask','#delete-material-layer':'trash',
  '#uv-locate':'focus','#uv-pin-clear':'close','#toggle-layer-search':'search'
});
document.querySelector('.canvas-document-icon').innerHTML=workspaceIcons.image;
for(const id of ['channel','layer-channel'])enhanceSelectMenu($(id),{menuIcon:channelMenuIcon});
document.querySelectorAll('select').forEach(enhanceSelectMenu);

areaSystem=setupPaintAreas({film,read:()=>doc,focusMaterial,initial:workArea,restoreActive:preferences.startupArea==='last',legacyCameraProject:restoreWorkbenchSession().projectId,desktopWorkspace,run,api,pngData,importAsset,importProjectMaps,busy:()=>busy,flowQueue:()=>lightRunQueue,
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
  applyLibraryFill,fillDestination,prepareSmartApply,travelWithLayerSelection,layerPlacementView,mountLayerList,layerSelection:()=>[...selection],openMaterialLayerMenu,materialLayerCommands,bindMaterialLayerDrag:materialLayerDrag.bind,bindMaterialStackEnd:materialLayerDrag.bindStackEnd,
  selectMaterialLayer:selectMaterialLayerById,selectSurfaceTarget,materialLayerOperation,openMarking,canAddMaterialLayer:canAddLayer,
  selectResource:t=>libraryUI.select(t.library,t.id),resource:()=>libraryUI.target(),
  mountLibraryView:libraryUI.mountView,libraryView:libraryUI.getView,
  foreground:()=>paintColors.pair('paint').foreground,setForeground:color=>changePaintColors(()=>paintColors.set('paint','foreground',color),'paint'),
  maskInk:()=>maskGray(paintColors.pair('mask').foreground),setMaskInk:value=>changePaintColors(()=>paintColors.set('mask','foreground',value?'#ffffff':'#000000'),'mask'),
  colorPair:target=>paintColors.pair(target),setColor:(target,slot,value)=>changePaintColors(()=>paintColors.set(target,slot,value),target),
  colorKey:(key,target)=>changePaintColors(target=>key==='x'?paintColors.swap(target):paintColors.reset(target),target),
  workspaceChanged:(name,animate=true)=>workspaceMotion.sync(name,{animate}),
  contextChanged:renderAssetRoles,renderProperties,propertyKey:()=>[doc?.id,doc?.revision,doc?.source.material,selected,paintTarget,selectedEffectId(),selection.size,workArea],propertyTarget:()=>({layerId:selected,target:paintTarget,effectId:selectedEffectId(),multiple:selection.size>1}),
  viewAsset:showAsset,error:message=>$('status').textContent=message,remember:rememberWorkbenchSession,
  activateImage:()=>!!doc&&selectWorkArea('drawing'),
  releaseImage:()=>{surfaceTools.cancel();uvSelection.stop();},
  imageEditing:()=>surfaceTools.isEditing()||uvSelection.isDragging()||uvSelection.isTransforming()||hasPropertyDraft(),
  getImageState:()=>({pose:{...uvPose},zoomMode:uvZoomMode,channel:$('channel').value}),
  cameraChanged:delivery.cameraChanged,
  restoreImageState:state=>{if(state.pose)uvPose={...state.pose};if(state.zoomMode)uvZoomMode=state.zoomMode;if(state.channel)setSelectValue($('channel'),state.channel);renderUV();}
});
$('open-agent')?.addEventListener('click',()=>{
  const menu=$('open-agent').closest('details');if(menu)menu.open=false;
  areaSystem?.areas.openEditor('agent',{placement:'sidebar'});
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
async function saveWorkbench({automatic=false,name}={}){
  if(!doc||checkpointSaving)return false;
  if(areaSystem?.pendingPose()&&!writingProject()){
    if(!automatic)$('status').textContent='尚未保存，请先在动画属性或时间轴插帧或还原';
    return false;
  }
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
    checkpoint=await api(route()+'/save-checkpoint',{revision:doc.revision,name});
    if(doc?.id===id&&doc.revision<=checkpoint.revision)draftState='ready';
    if(name!==undefined){
      const next={...doc,name:checkpoint.name,revision:checkpoint.revision,updated:checkpoint.savedAt};
      delete next.untitled;
      if(applyDocumentUpdate(next))notifyNativeProject(window,doc);
    }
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
  if(now>=nextAutoSave&&!checkpointSaving&&!writingProject()&&!hasActiveEdits()&&!document.querySelector('dialog[open]:not(#welcome-dialog)')&&
     !areaSystem?.strokeSaveStatus().some(item=>item.pending))
    void saveWorkbench({automatic:true});
},1000);
Object.defineProperty(window,'arachneNativeHost',{value:createNativeWorkbench({window,document,removeRecent,imageCommand:(action,focused)=>areaSystem?.imageCommand(action,focused),
  editorCommand:(action,focused)=>areaSystem?.editorCommand(action,focused),
  openImportedProject:id=>{welcome.dismiss();return canOpenProjectDialog()&&run(()=>load(id));},
  save:()=>{
    if(doc?.untitled)openProjectCopy({nameCurrent:true});
    else void saveWorkbench();
  },flush:async()=>{
  if(areaSystem?.areas.save()===false)return false;
  try{await flushDraft();}catch{return false;}
  if(desktopWorkspace)return desktopWorkspace.flush();
},status:()=>{
  const strokes=areaSystem?.strokeSaveStatus()||[];
  // A recovered draft can already need attention while the project is still opening.
  if(strokes.some(item=>item.failure&&!item.saving))return {state:'unsaved'};
  if(checkpointSaving||busy||hasPendingProjectWrites()||strokes.some(item=>item.saving))return {state:'saving'};
  if(desktopWorkspace?.failure||areaSystem?.areas.layoutSaveError)return {state:'unsaved'};
  if(draftState==='failed'||draftState==='conflict'||checkpointError||checkpointReadError||[...projectSaveErrors.values()].some(Boolean))return {state:'error'};
  if(document.querySelector('dialog[open]:not(#task-monitor,#welcome-dialog)')||hasActiveEdits())return {state:'editing'};
  if(jobs.some(job=>['queued','running'].includes(job.status)))return {state:'jobs'};
  return {state:'ready'};
}})});
$('save-workbench').onclick=$('project-save-button').onclick=()=>window.arachneNativeHost.command('save');
window.addEventListener('beforeunload',event=>{
  const layoutSaved=areaSystem?.areas.save();
  if(layoutSaved!==false&&draftState==='ready'&&!checkpointSaving&&!busy&&!hasPendingProjectWrites()&&!hasActiveEdits()&&!areaSystem?.strokeSaveStatus().some(item=>item.pending)&&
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
const welcome=setupProjectWelcome({list:projects,open:(id,error)=>run(()=>load(id),error),
  current:()=>doc,canOpen:canOpenProjectDialog,newProject:newProjectFromTemplate});
taskMonitor=setupTaskMonitor({project:()=>doc,jobs:()=>jobs,busy:()=>busy,canOpen:canOpenProjectDialog,
  loadLog:(id,job)=>api('/api/projects/'+id+'/jobs/'+job+'/log'),
  loadUsage:(id,job,signal)=>api('/api/projects/'+id+'/jobs/'+job+'/usage',undefined,signal),
  cancel:(job,error)=>run(()=>post('cancel',{jobId:job.id}),error),
  cancelWaiting:(jobIds,error)=>run(()=>post('cancel-waiting',{jobIds}),error),
  retry:async(job,error)=>{
    const operations={'paint-preview':'task-retry','paint-draft':'task-retry','paint-backup':'task-retry','paint-render':'render-retry'};
    const operation=isPaintExport(job)?'export-retry':operations[job.type];
    if(!operation)return null;
    let next;
    const ok=await run(async()=>{next=await post(operation,{jobId:job.id,requestId:crypto.randomUUID()});},error);
    return ok?next:null;
  }
});
const rememberedWorkbench=restoreWorkbenchSession();
await connectExtensions({read:()=>doc,refresh,report:message=>$('status').textContent=message,
  changed(){
    if(!doc?.composition)return;
    const enabled=activeExtension('video');
    $('extension-notice').hidden=enabled;
    if(!enabled&&film.active){
      void film.sync(null);
      areaSystem?.areas.useComposition(false);
    }else if(enabled&&!film.active&&!film.editingScene){
      void film.sync(doc).then(()=>areaSystem?.areas.useComposition(film.active));
    }
  }
});
$('extension-notice').onclick=()=>{
  $('settings-tab-plugins').click();
  $('open-settings').click();
};
const launchParams=new URLSearchParams(location.search);
const startWithTemplate=!studio.resume&&!studio.welcome&&!launchParams.size;
setupLanguage();
document.addEventListener('click',e=>{
  if(e.target?.matches?.('input[type=file]'))window.webkit?.messageHandlers?.arachne?.postMessage({
    type:'picker',kind:e.target.accept.includes('.arcd')?'projects':'assets'});
},true);
// Only a CLI-issued launch link opts this page into agent control.
// load() replaces the URL. Never keep the ticket in history or preferences.
const agentTicket=/^#agent=([a-f0-9-]{36})$/.exec(location.hash)?.[1];
if(agentTicket)history.replaceState(null,'',location.pathname+location.search);
await run(async()=>{
  if(launchParams.get('composition')==='startup'&&!launchParams.has('project')){
    render();
    try{
      const response=await fetch('/api/startup-composition',{headers:{'X-Arachne-Composition':'1'}});
      if(!response.ok)throw Error('请从开始界面打开动画合成工程');
      const [{openComposition},{unzipSync}]=await Promise.all([
        import('./composition-project.mjs'),import('three/addons/libs/fflate.module.js')
      ]);
      await importFilm(await openComposition(await response.blob(),unzipSync));
      return;
    }catch(error){await welcome.refresh(error.message);return;}
  }
  const id=launchParams.has('project')?launchParams.get('project'):(studio.resume&&rememberedWorkbench.projectId)||launchParams.get('starter');
  let problem='';
  if(id){
    const restoring=!launchParams.has('project')||launchParams.get('welcome')==='1'||
      performance.getEntriesByType('navigation')[0]?.type==='reload';
    try{await load(id,{restoring});return;}
    catch(error){
      if(![400,404,422].includes(error.status))throw error;
      problem=error.message;
    }
  }
  render();
  void refreshRecentProjects();
  if(startWithTemplate)return;
  void welcome.refresh(problem);
});
if(!doc&&startWithTemplate){
  await newProjectFromTemplate.start(studio.template);
  if(!doc)void welcome.refresh();
}
if(!doc)render();
else if((studio.welcome&&!launchParams.has('project')&&!launchParams.has('composition'))||launchParams.get('welcome')==='1')welcome.show(true);
const requestedArea=preferences.startupArea==='last'?rememberedWorkbench.workArea:preferences.startupArea;
if(!areaSystem&&doc&&Object.hasOwn(areaViews,requestedArea))selectWorkArea(requestedArea);
areaSystem?.sync();
if(agentTicket&&areaSystem&&doc?.id===launchParams.get('project')&&studio.agentAccess!=='off'&&
    (studio.agentAccess!=='ask'||window.confirm('允许智能体在当前工作台查询和操作界面吗？'))){
  const generation=projectGeneration;
  try{
    const {connectFlow}=await import('./ui-session.mjs');
    if(generation===projectGeneration)uiFlow=connectFlow({areas:areaSystem.areas,read:()=>projectDocument(doc),
      busy:()=>writingProject()||checkpointSaving||areaSystem.strokeSaveStatus().some(item=>item.pending),
      layerSelection:()=>[...selection],previewPending:areaSystem.previewPending,editing:hasActiveEdits,
      queue:()=>lightRunQueue,project:areaSystem.project},agentTicket);
  }catch(error){workbenchStatus.textContent=error.message;}
}
async function pollProject(){
  if(document.hidden||!doc||busy||polling||projectWrites.get(doc.id)>0)return;
  if(cliFollow.defer())return;
  cliFollow.sync();
  polling=true;
  try{await refresh();}
  catch(error){$('status').textContent=error.message;}
  finally{polling=false;}
}
setInterval(pollProject,1500);
document.addEventListener('visibilitychange',()=>void pollProject());
installPaintTooltips();
