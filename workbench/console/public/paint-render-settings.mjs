import {lightingCommand,sameLighting} from './lighting-state.mjs';
import {studio} from './studio-runtime.mjs';
import {fillPngSpaceSelect} from './render-limits.mjs';
import {defaultExrSpace,fillExrSpaceSelect} from './render-exr-color.mjs';
import {textureExportPresets} from './texture-export-presets.mjs';
import {createRenderPreferences,deliveryEditorValues,updateDeliveryOptions,captureDeliverySettings,captureRenderPreset,sameDeliveryCamera} from './paint-delivery-options.mjs';
import {readViewportSampling,viewportSamplingDefaults,viewportSamplingKey,updateViewportSampling} from './viewport-sampling.mjs';
import {checkRenderAppearance,matchesRenderAppearance,renderAppearanceDefaults,renderLooks} from './render-appearance.mjs';
import {checkRenderLighting,renderLightingDefaults} from './render-lighting.mjs';
import {checkRenderOptics,renderOpticsDefaults} from './render-optics.mjs';
import {checkRenderRegion} from './render-region.mjs';
import {setSelectValue,syncSelectMenu} from './paint-select.mjs';
import {projectionCamera} from './viewport-navigation.mjs';

const $=id=>document.getElementById(id);

// Read the live project on each interaction, including after saving a camera or preset.
export function setupPaintRenderSettings({
  project,areas,deliveryViewport,visibleDeliveryCamera,run,command,clearApproval,renderJobs
}){
  const deliveryPreferenceKey='arachne-paint-delivery-v1';
  const deliveryControls={framing:$('delivery-framing'),size:$('delivery-size'),quality:$('delivery-quality')};
  const texturePresetKey='arachne-texture-output',texturePresetControl=$('delivery-texture-preset');
  texturePresetControl.replaceChildren(...Object.entries(textureExportPresets).map(([value,{label}])=>new Option(label,value)));
  function syncTexturePreset(value=texturePresetControl.value){
    const preset=Object.hasOwn(textureExportPresets,value)?value:'separate';
    setSelectValue(texturePresetControl,preset);
    $('delivery-texture-hint').textContent='贴图包：'+textureExportPresets[preset].hint+'　GLB 优先用材质参数保存纯色。';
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
  const stored=readLocalDeliveryPreferences();
  const renderPreferences=createRenderPreferences({...stored,device:stored?.device??studio.device});
  window.addEventListener('studio-changed',({detail:{previous}})=>{
    if(previous.device===studio.device)return;
    changeDeliveryPreferences(()=>renderPreferences.setLocal({...renderPreferences.local(),device:studio.device}));
  });
  const workingDeliveryPreferences=()=>renderPreferences.read(project());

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
  function effectiveDeliveryPreferences(){
    return renderPreferences.effective(project());
  }
  fillPngSpaceSelect($('delivery-png-space'));
  fillExrSpaceSelect($('delivery-exr-space'));
  function syncDeliveryPreferences(){
    const preferences=effectiveDeliveryPreferences(),values=deliveryEditorValues(preferences);
    const size=deliveryControls.size.querySelector('option[value="custom"]'),quality=deliveryControls.quality.querySelector('option[value="custom"]');
    size.hidden=preferences.size!=='custom';size.textContent=`${values.width} × ${values.height}　自定义`;
    quality.hidden=preferences.quality!=='custom';quality.textContent=`${values.samples} 次采样　自定义`;
    for(const [key,control] of Object.entries(deliveryControls))setSelectValue(control,preferences[key]);
    $('delivery-png-space').closest('label').hidden=values.fileFormat!=='PNG';
    setSelectValue($('delivery-png-space'),values.pngSpace??'srgb');
    $('delivery-layers').closest('label').hidden=values.fileFormat!=='OPEN_EXR';
    $('delivery-layers').checked=values.multilayer===true;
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
    clearApproval();
    for(const listener of renderSettingsListeners)listener();
    $('delivery-error').textContent='';if(refresh&&project())renderJobs();
  }
  function applyDeliveryPreferences(raw,options){changeDeliveryPreferences(()=>renderPreferences.set(project(),raw),options);}
  syncDeliveryPreferences();
  for(const [key,control] of Object.entries(deliveryControls)){
    control.onchange=()=>applyDeliveryPreferences({...workingDeliveryPreferences(),[key]:control.value});
  }
  $('delivery-png-space').onchange=()=>applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),{pngSpace:$('delivery-png-space').value}));
  $('delivery-layers').onchange=()=>applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),{multilayer:$('delivery-layers').checked}));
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

  function captureRenderSettings(){
    const preferences=effectiveDeliveryPreferences();
    const camera=preferences.framing==='viewport'&&visibleDeliveryCamera()?deliveryViewport().readCamera():null;
    return captureDeliverySettings(preferences,camera,project()?.paint.renderCamera);
  }
  async function changeProjectCamera(save){
    const doc=project();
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
    const saved=project()?.paint.renderCamera;
    if(!saved)throw Error('请先保存工程的渲染相机');
    let camera=saved;
    if(patch.projection&&patch.projection!==saved.projection)camera=projectionCamera(saved,patch.projection==='orthographic');
    if(patch.fov!==undefined)camera={...camera,fov:patch.fov};
    if(patch.orthoHeight!==undefined)camera={...camera,orthoHeight:patch.orthoHeight};
    if(!sameDeliveryCamera(camera,saved))await run(()=>command([{op:'renderCamera',camera}]));
  }

  function renderPresetStatus(){
    const doc=project();
    if(!doc)return {saved:false,changed:false,savable:false};
    const preferences=effectiveDeliveryPreferences(),saved=doc.paint.renderPreset;
    if(preferences.framing==='viewport')return {saved:!!saved,changed:true,savable:false};
    const preset=captureRenderPreset(preferences),changed=JSON.stringify(preset)!==JSON.stringify(saved);
    return {saved:!!saved,changed,savable:changed};
  }
  async function changeRenderPreset(save){
    const doc=project();
    if(!doc)throw Error('请先打开工程');
    const origin=doc.id,preset=save?captureRenderPreset(effectiveDeliveryPreferences()):null;
    if(JSON.stringify(preset)===JSON.stringify(doc.paint.renderPreset??null))return;
    if(await run(()=>command([{op:'renderPreset',preset}]))&&project()?.id===origin)
      changeDeliveryPreferences(()=>renderPreferences.reset(project()));
  }
  async function changeRenderAppearance(patch){
    const doc=project();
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
    const doc=project();
    if(!doc)throw Error('请先打开工程');
    const current=doc.paint.renderLighting||null;
    const lighting=patch===null?null:checkRenderLighting({...(current||renderLightingDefaults),...patch});
    if(sameLighting(lighting,current))return;
    await run(()=>command([lightingCommand(current,lighting)]));
  }
  async function changeRenderOptics(patch){
    const doc=project();
    if(!doc)throw Error('请先打开工程');
    const current=doc.paint.renderOptics||null;
    const optics=patch===null?null:checkRenderOptics({...(current||renderOpticsDefaults),...patch});
    if(JSON.stringify(optics)===JSON.stringify(current))return;
    await run(()=>command([{op:'renderOptics',optics}]));
  }
  async function changeRenderRegion(patch){
    const doc=project();
    if(!doc)throw Error('请先打开工程');
    const current=doc.paint.renderRegion||null;
    const region=patch===null?null:checkRenderRegion({...current,...patch});
    if(JSON.stringify(region)!==JSON.stringify(current))await run(()=>command([{op:'renderRegion',region}]));
  }

  async function projectCameraForViewportTool(){
    const doc=project();
    if(!doc||!areas()||!visibleDeliveryCamera())throw Error('请先打开三维视口');
    const projectId=doc.id;
    if(!doc.paint.renderCamera)await changeProjectCamera(true);
    const updated=project();
    if(updated?.id!==projectId||!updated.paint.renderCamera)throw Error('工程相机未保存');
    return updated.paint.renderCamera;
  }
  async function drawProjectRenderRegion(){
    const camera=await projectCameraForViewportTool();
    if(!await areas().drawRenderRegion(camera))throw Error('请先结束当前视口操作');
    applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
  }
  async function pickProjectFocus(bookmarkId){
    const camera=await projectCameraForViewportTool();
    if(!await areas().pickRenderFocus(camera,bookmarkId))throw Error('请先结束当前视口操作');
    applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'saved'});
  }

  const renderSettingsBridge={
    read:()=>deliveryEditorValues(effectiveDeliveryPreferences()),
    readViewportSampling:()=>viewportSampling,
    setViewportSampling:patch=>setViewportSampling(updateViewportSampling(viewportSampling,patch)),
    set:patch=>{
      if(patch.framing==='viewport'&&!visibleDeliveryCamera())throw Error('请先打开三维视口');
      if(patch.framing==='saved'&&!project()?.paint.renderCamera)throw Error('请先保存工程的渲染相机');
      applyDeliveryPreferences(updateDeliveryOptions(workingDeliveryPreferences(),patch));
    },
    projectPreset:renderPresetStatus,saveProjectPreset:()=>changeRenderPreset(true),
    clearProjectPreset:()=>changeRenderPreset(false),
    restoreProjectPreset:()=>changeDeliveryPreferences(()=>renderPreferences.reset(project())),
    projectCamera:()=>project()?.paint.renderCamera||null,
    viewportCamera:()=>visibleDeliveryCamera()?deliveryViewport().readCamera():null,
    saveProjectCamera:()=>changeProjectCamera(true),
    clearProjectCamera:()=>changeProjectCamera(false),
    setCameraLens:editProjectCameraLens,
    projectAppearance:()=>project()?.paint.renderAppearance||null,
    setAppearance:changeRenderAppearance,
    hullObjects:()=>deliveryViewport()?.hullObjects?.()||new Map(),
    projectLighting:()=>project()?.paint.renderLighting||null,
    setLighting:changeRenderLighting,
    projectOptics:()=>project()?.paint.renderOptics||null,
    setOptics:changeRenderOptics,pickFocus:pickProjectFocus,
    projectRegion:()=>project()?.paint.renderRegion||null,
    setRegion:changeRenderRegion,drawRegion:drawProjectRenderRegion,
    viewProjectCamera:()=>{
      const camera=project()?.paint.renderCamera;
      if(!camera||!visibleDeliveryCamera())return;
      if(areas())areas().showRenderCamera(camera);
      else deliveryViewport().applyCamera(camera);
    },
    viewBookmark:camera=>areas()?.showRenderCamera(camera,false)??false,
    subscribe:listener=>{renderSettingsListeners.add(listener);return ()=>renderSettingsListeners.delete(listener);},
    canUseViewport:visibleDeliveryCamera,openExport:()=>$('open-delivery').click()
  };
  function syncDeliveryControls(){
    const available=visibleDeliveryCamera();
    if(deliveryControls.framing.options[1].disabled===available)deliveryControls.framing.options[1].disabled=!available;
    deliveryControls.framing.options[2].disabled=!project()?.paint.renderCamera;
    if(!available&&workingDeliveryPreferences().framing==='viewport')applyDeliveryPreferences({...workingDeliveryPreferences(),framing:'auto'},{refresh:false});
    setSelectValue(deliveryControls.framing,effectiveDeliveryPreferences().framing);syncSelectMenu(deliveryControls.framing);
  }

  return {
    renderSettingsBridge,deliveryControls,texturePresetControl,syncDeliveryControls,
    syncDeliveryPreferences,workingDeliveryPreferences,effectiveDeliveryPreferences,captureRenderSettings
  };
}
