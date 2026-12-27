import {mipProviders,openMipPanel,renderProviders} from './extension-center.mjs';
import {sameProvider} from './viewport-backend.mjs';
import {areaIcons,chromeMenu,openChromeMenu} from './area-chrome.mjs';
import {setupPaintDisplay} from './paint-display.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {channelMenuIcon,workspaceIcons} from './workspace-icons.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

const icon=content=>`<svg class="chrome-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
const icons={
  gizmos:icon('<path d="M5 15 15 5m-5 0h5v5M5 15V8m0 7h7"/><circle cx="5" cy="15" r="1.5" fill="currentColor"/>'),
  overlays:icon('<circle cx="8" cy="8" r="5"/><path d="M11.3 6.8a5 5 0 1 1-4.5 4.5"/>'),
  xray:icon('<rect x="3" y="3" width="10" height="10" rx="1"/><rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" fill-opacity=".15"/>'),
  wire:icon('<circle cx="10" cy="10" r="7.4"/><ellipse cx="10" cy="10" rx="3.6" ry="7.4"/><path d="M2.8 10h14.4"/>'),
  solid:icon('<circle cx="10" cy="10" r="7.4" fill="currentColor"/>'),
  material:icon('<circle cx="10" cy="10" r="7.4"/><path d="M10 2.6v14.8a7.4 7.4 0 0 1 0-14.8Z" fill="currentColor"/>'),
  'path-traced':icon('<circle cx="10" cy="10" r="7.4"/><path d="m4.2 14.5 10.3-10.3M6.8 16.6l9.8-9.8M11.2 17.3l6.1-6.1M2.7 8.8l6.1-6.1m-5.4 9.5 8.8-8.8" opacity=".65"/>')
};
const modes={wire:'线框',solid:'实体',material:'材质预览','path-traced':'渲染预览'};
const el=(tag,cls)=>Object.assign(document.createElement(tag),{className:cls});
function toggle(label,graphic,click){
  const button=el('button','viewport-display-button');button.type='button';
  button.setAttribute('aria-label',label);button.title=label;button.innerHTML=graphic;button.onclick=click;
  return button;
}
function pressed(button,value){button.setAttribute('aria-pressed',String(value));}
// Keep the user's shading choice while a geometry preview gains its textures.
export function previewDisplayControls(viewport,tr){
  const bar=el('div','viewport-display-controls');
  bar.setAttribute('role','group');bar.setAttribute('aria-label',tr('视口显示','Viewport display'));
  let preferred='material',mode='solid',overlays=true,textured=false;
  const xray={solid:false,wire:true};
  const grid=toggle(tr('显示叠加层','Show overlays'),icons.overlays,()=>{
    overlays=!overlays;viewport.setOverlays(overlays);pressed(grid,overlays);
  });
  const through=toggle(tr('透视显示','X-Ray'),icons.xray,()=>{xray[mode]=!xray[mode];sync();});
  const wire=toggle(tr(modes.wire,'Wireframe'),icons.wire,()=>{preferred='wire';sync();});
  const solid=toggle(tr(modes.solid,'Solid'),icons.solid,()=>{preferred='solid';sync();});
  const material=toggle(tr(modes.material,'Material preview'),icons.material,()=>{preferred='material';sync();});
  function sync(){
    mode=preferred==='material'&&!textured?'solid':preferred;
    material.disabled=!textured;
    through.disabled=mode==='material';
    viewport.setDisplay(mode,!!xray[mode],false);
    pressed(through,!!xray[mode]);pressed(wire,mode==='wire');pressed(solid,mode==='solid');
    pressed(material,mode==='material');
  }
  pressed(grid,overlays);sync();
  bar.append(toggle(tr('适应视图','Frame all'),workspaceIcons.fit,()=>viewport.fit()),grid,through,wire,solid,material);
  return {bar,setTextured(value){textured=value;sync();}};
}
function menu(group,label){
  const details=el('details','viewport-display-menu'),summary=el('summary','viewport-display-arrow');
  summary.title=label;summary.setAttribute('aria-label',label);summary.setAttribute('role','button');
  const content=el('div','viewport-display-popover');
  content.setAttribute('role','group');content.setAttribute('aria-label',label);
  const heading=el('div','viewport-display-heading');heading.textContent=label;content.append(heading);
  details.append(summary,content);group.append(details);chromeMenu(details,content);
  summary.setAttribute('aria-expanded','false');
  details.addEventListener('toggle',()=>summary.setAttribute('aria-expanded',String(details.open)));
  return {details,content};
}
function check(parent,label,value,onChange){
  const row=el('label','viewport-display-check'),input=document.createElement('input');input.type='checkbox';input.checked=value;
  input.onchange=()=>onChange(input.checked);row.append(input,label);parent.append(row);
  return row;
}
function field(source,key){
  const label=source.querySelector(`[data-scene="${key}"]`).closest('label');
  label.className=label.querySelector('input[type=checkbox]')?'viewport-display-check':'viewport-display-field';
  return label;
}

export function createViewportDisplayControls({ctx,view,viewport,change,onMode,openRenderSettings,isEditing,isModeling,mergeOrMove,renderPlayback}){
  const {state,areaId,tools}=ctx,lifecycle=new AbortController(),signal=lifecycle.signal;
  const root=el('div','viewport-display-controls');root.setAttribute('role','group');root.setAttribute('aria-label','视口显示');
  tools.after(root);
  const group=label=>{
    const container=el('div','viewport-display-group');container.setAttribute('role','group');container.setAttribute('aria-label',label);
    root.append(container);return container;
  };
  const savedMode=state.display==='cycles'?'path-traced':state.display;
  let mode=Object.hasOwn(modes,savedMode)?savedMode:'material',xray=state.xray===true,projectLighting=state.projectLighting!==false;
  let wireXray=state.wireXray??true;
  let wireCreases=state.wireCreases===true,previousShading='solid';
  let channel=(mode==='material'||mode==='path-traced')&&Object.hasOwn(channelSpecs,state.channelDisplay)?state.channelDisplay:'',channels=[];
  let overlays=state.overlays!==false,gizmos=state.gizmos!==false,axis=state.axis!==false,transform=state.transformGizmo!==false;
  const gizmoGroup=group('操纵器');
  const gizmoButton=toggle('显示操纵器',icons.gizmos,()=>{gizmos=!gizmos;update();});
  gizmoGroup.append(gizmoButton);
  const gizmoMenu=menu(gizmoGroup,'操纵器设置');
  check(gizmoMenu.content,'导航坐标轴',axis,value=>{axis=value;update();});
  check(gizmoMenu.content,'物体变换手柄',transform,value=>{transform=value;update();});

  const overlayGroup=group('叠加层');
  const overlayButton=toggle('显示叠加层',icons.overlays,()=>{overlays=!overlays;update();});
  overlayButton.dataset.flow='viewport.overlays';
  overlayGroup.append(overlayButton);
  const overlayMenu=menu(overlayGroup,'叠加层设置');
  const source=document.getElementById('display-options').cloneNode(true);
  for(const wrapper of source.querySelectorAll('.custom-select')){
    const select=wrapper.querySelector('select');
    select.removeAttribute('aria-hidden');select.removeAttribute('tabindex');wrapper.replaceWith(select);
  }
  overlayMenu.content.append(field(source,'grid'));
  let faceOrientation=state.faceOrientation===true;
  const faceRow=check(overlayMenu.content,'面朝向',faceOrientation,value=>{
    faceOrientation=value;if(value)overlays=true;update();
  });
  faceRow.title='实体或材质预览中，蓝色为正面，红色为背面';
  const overlapBox=el('div','viewport-overlap'),overlapStatus=el('output','');
  const overlapLegend=el('div','viewport-overlap-legend');
  let markOverlap=false,reduceFlicker=false;
  function overlapToggle(key,label,explain){
    const row=check(overlapBox,label,false,value=>{
      if(key==='mark')markOverlap=value;else reduceFlicker=value;
      if(value)overlays=true;
      update();
    });
    row.title=explain;
    return row.querySelector('input');
  }
  const mark=overlapToggle('mark','高亮重叠面','检测可见网格，标出共面和近共面的相交区域。不会修改 UV');
  const reduce=overlapToggle('reduce','抑制重叠闪烁','只调整同向不透明面的视口深度偏移，不改变模型或导出');
  overlapLegend.innerHTML='<span>共面</span><span>近共面 ≤ 0.1 mm</span>';
  overlapStatus.setAttribute('aria-live','polite');
  overlapBox.append(overlapLegend,overlapStatus);
  overlayMenu.content.append(overlapBox);
  view.addEventListener('viewport-overlap',event=>{overlapStatus.textContent=event.detail;},{signal});

  function toggleXray(){if(mode==='wire')wireXray=!wireXray;else xray=!xray;update();}
  const xrayButton=toggle('透视（X-Ray）',icons.xray,toggleXray);
  xrayButton.title+=' · Alt Z';
  root.append(xrayButton);
  const shading=group('着色方式'),buttons=new Map();
  for(const [value,label] of Object.entries(modes)){
    const button=toggle(label,icons[value],()=>{
      if(mode===value&&!channel)return;
      if(value==='wire'&&mode!=='wire')previousShading=mode;
      mode=value;channel='';update();onMode();
    });
    if(value==='path-traced')button.title='渲染预览 · 路径追踪';
    if(value==='wire')button.title+=' · Shift Z';
    button.dataset.flow='viewport.shading.'+value;
    buttons.set(value,button);shading.append(button);
  }
  const shadingMenu=menu(shading,'着色设置');
  // Selection and parameters live only in this viewport, never in the project.
  const backendRow=el('label','viewport-display-field'),backendSelect=document.createElement('select');
  backendSelect.setAttribute('aria-label','预览引擎');
  backendRow.append('预览引擎',backendSelect);
  const parameters=el('div','viewport-display-fields');
  shadingMenu.content.append(backendRow,parameters);
  let providers=[],provider=null;
  function parameter(label,min,max,step,value){
    const row=el('label','viewport-display-field'),span=el('span'),slider=el('input'),output=el('output');
    Object.assign(slider,{type:'range',min,max,step,value});
    slider.setAttribute('aria-label',label);
    output.textContent=slider.value;
    slider.oninput=()=>{output.textContent=slider.value;onMode();};
    span.append(slider,output);row.append(label,span);parameters.append(row);
    return slider;
  }
  const angle=parameter('太阳方位',-180,180,1,45),power=parameter('光源强度',0,4,.05,1);
  function resetBackend(){
    if(!provider)return;
    provider=null;backendSelect.value='';syncSelectMenu(backendSelect);
    angle.value=45;power.value=1;
    for(const input of [angle,power])input.nextElementSibling.textContent=input.value;
    if(mode==='path-traced')mode='material';
    if(previousShading==='path-traced')previousShading='material';
    refresh();onMode();
  }
  function syncBackends(){
    providers=renderProviders();
    backendSelect.replaceChildren(new Option('路径追踪',''));
    for(const p of providers)backendSelect.add(new Option(p.adapter.label+' · '+p.id,p.id));
    backendRow.hidden=!providers.length||mode!=='path-traced';
    if(provider&&!providers.some(p=>sameProvider(p,provider)))return resetBackend();
    backendSelect.value=provider?.id??'';syncSelectMenu(backendSelect);
  }
  syncBackends();enhanceSelectMenu(backendSelect);
  backendSelect.onchange=()=>{
    provider=providers.find(p=>p.id===backendSelect.value)??null;
    refresh();onMode();
  };
  window.addEventListener('arachne-extensions',syncBackends,{signal});
  view.addEventListener('viewport-backend-clear',resetBackend,{signal});
  let mipOwner,mipSession;
  const mipButton=toggle('Mipmap 预览',icon('<path d="m2 6 8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4"/>'),()=>{
    if(mode==='mipmap'){buttons.get('material').click();return;}
    const providers=mipProviders();
    if(providers.length===1)startMip(providers[0]);
    else shadingMenu.details.open=true;
  });
  mipButton.dataset.flow='viewport.shading.mipmap';
  const providersBox=el('div','viewport-mip-providers');
  function stopMip(){
    mipSession?.abort();mipSession=null;
    if(mipOwner){viewport.clearMips();mipOwner=null;}
    if(previousShading==='mipmap')previousShading='material';
  }
  function resetMip(){
    stopMip();
    if(mode==='mipmap')buttons.get('material').click();
  }
  function startMip(provider){
    shadingMenu.details.open=false;
    try{
      const info=viewport.mipInfo();
      mipSession?.abort();mipSession=new AbortController();
      openMipPanel(provider,mipSession.signal,{info,apply(chains){
        viewport.applyMips(chains);
        mipOwner=provider;mode='mipmap';channel='';update();onMode();
      }});
    }catch(error){ctx.error(error);}
  }
  function syncMip(){
    const providers=mipProviders();
    if(mipOwner&&!providers.some(p=>p.id===mipOwner.id&&p.digest===mipOwner.digest))resetMip();
    providersBox.replaceChildren();
    if(!providers.length){
      buttons.delete('mipmap');mipButton.remove();providersBox.remove();return;
    }
    buttons.set('mipmap',mipButton);buttons.get('material').after(mipButton);
    pressed(mipButton,mode==='mipmap');
    shadingMenu.content.prepend(providersBox);
    for(const p of providers){
      const item=el('button','viewport-display-render-settings');
      item.type='button';item.textContent=p.manifest.name+'…';
      item.onclick=()=>startMip(p);providersBox.append(item);
    }
  }
  syncMip();
  window.addEventListener('arachne-extensions',syncMip,{signal});
  view.addEventListener('viewport-mip-clear',resetMip,{signal});
  const creaseRow=check(shadingMenu.content,'仅显示折边',wireCreases,value=>{wireCreases=value;update();});
  creaseRow.title='显示边界和折边，隐藏共面三角形之间的边';
  const channelLabel=el('label','viewport-display-field'),channelSelect=document.createElement('select');
  channelSelect.setAttribute('aria-label','视口材质通道');
  channelLabel.append('查看通道',channelSelect);shadingMenu.content.append(channelLabel);
  channelSelect.onchange=()=>setChannel(channelSelect.value);
  enhanceSelectMenu(channelSelect,{menuIcon:channelMenuIcon});
  const colorRow=el('label','viewport-display-field'),colorSelect=document.createElement('select');
  colorSelect.setAttribute('aria-label','视口显示空间');
  const autoColor=new Option('跟随屏幕','auto');
  colorSelect.append(autoColor,new Option('sRGB 校对','srgb'));
  colorSelect.value=state.displayColorPreference==='srgb'?'srgb':'auto';
  colorRow.append('显示空间',colorSelect);shadingMenu.content.append(colorRow);
  enhanceSelectMenu(colorSelect);
  function showDisplayColor(){
    const space=view.dataset.displayColorSpace;
    autoColor.textContent=colorSelect.value==='auto'&&space?'跟随屏幕 · '+(space==='display-p3'?'Display P3':'sRGB'):'跟随屏幕';
    syncSelectMenu(colorSelect);
  }
  view.addEventListener('viewport-display-color',showDisplayColor,{signal});
  colorSelect.onchange=()=>{viewport.setDisplayColorPreference(colorSelect.value);showDisplayColor();ctx.onChange();};
  viewport.setDisplayColorPreference(colorSelect.value);showDisplayColor();
  const useProject=check(shadingMenu.content,'使用工程布光',projectLighting,value=>{projectLighting=value;update();onMode();});
  root.append(renderPlayback);
  const fields=el('div','viewport-display-fields');
  for(const key of ['environment','rotation','exposure','environmentStrength','background','ground'])fields.append(field(source,key));
  const reset=source.querySelector('#reset-display');reset.removeAttribute('id');fields.append(reset);
  const renderSettings=toggle('打开渲染设置',areaIcons.renderSettings,()=>{shadingMenu.details.open=false;openRenderSettings();});
  renderSettings.className='viewport-display-render-settings';renderSettings.append('打开渲染设置');
  shadingMenu.content.append(fields,renderSettings);
  const scene=setupPaintDisplay(viewport,null,{options:root,reset,storageKey:'arachne-area-display:'+areaId,initial:state.scene,onChange:ctx.onChange});

  function refresh(){
    if(mipOwner&&mode!=='mipmap')stopMip();
    const canXray=mode==='wire'||mode==='solid';
    const through=mode==='wire'?wireXray:canXray&&xray;
    creaseRow.hidden=mode!=='wire';
    faceRow.hidden=!isModeling();
    faceRow.querySelector('input').disabled=!['solid','material'].includes(mode);
    overlapBox.hidden=!isModeling();
    const supported=isModeling()&&['solid','material'].includes(mode)&&!through&&!channel;
    mark.disabled=reduce.disabled=!supported;
    overlapLegend.hidden=!markOverlap||!supported||!overlays;
    overlapStatus.hidden=!supported||!overlays||!(markOverlap||reduceFlicker);
    overlapBox.title=supported?'':'请使用实体或材质预览，并关闭透视（X-Ray）和单通道显示';
    viewport.setOverlap(supported&&overlays&&markOverlap,supported&&overlays&&reduceFlicker);
    pressed(gizmoButton,gizmos);pressed(overlayButton,overlays);pressed(xrayButton,through);
    xrayButton.disabled=!canXray;
    for(const [value,button] of buttons)pressed(button,mode===value);
    channelSelect.value=channel;syncSelectMenu(channelSelect);
    const custom=mode==='path-traced'&&!!provider;
    backendRow.hidden=!providers.length||mode!=='path-traced';
    parameters.hidden=!custom||!!channel;
    renderSettings.hidden=useProject.hidden=mode!=='path-traced'||custom;
    fields.hidden=mode==='path-traced'&&(projectLighting||custom);
    buttons.get('path-traced').title='渲染预览 · '+(provider?.adapter.label??'路径追踪');
    view.dataset.shading=mode;
    change({mode,channel,xray:through,wireCreases,overlays,faceOrientation:faceOrientation&&isModeling(),axis:gizmos&&axis,transform:gizmos&&transform});
  }
  function update(){refresh();ctx.onChange();}
  function setChannel(next){
    if(next&&!channels.includes(next))return;
    const shading=mode==='path-traced'?'path-traced':'material';
    if(mode===shading&&channel===next)return;
    mode=shading;channel=next;update();onMode();
  }
  function setChannels(next){
    if(next.join(',')===channels.join(','))return;
    channels=next;
    if(channel&&!channels.includes(channel))channel='';
    channelSelect.replaceChildren(new Option('完整材质',''),...channels.map(key=>new Option(channelSpecs[key].name,key)));
    channelSelect.disabled=!channels.length;refresh();
  }
  function viewportKey(event){
    const key=event.key.toLowerCase();
    if(!['c','m','z'].includes(key)||event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229||event.metaKey||event.ctrlKey||
       event.target.closest('input,select,textarea,[contenteditable]')||document.querySelector('dialog[open],.custom-select-menu')||isEditing())return;
    if(key==='z'){
      if(event.altKey&&!event.shiftKey&&!xrayButton.disabled){event.preventDefault();event.stopPropagation();toggleXray();}
      if(event.shiftKey&&!event.altKey){event.preventDefault();event.stopPropagation();buttons.get(mode==='wire'?previousShading:'wire').click();}
      return;
    }
    if(event.altKey)return;
    if(key==='c'&&channels.length){
      const at=channels.indexOf(channel);
      const index=at<0?(event.shiftKey?channels.length-1:0):(at+(event.shiftKey?-1:1)+channels.length)%channels.length;
      event.preventDefault();event.stopPropagation();setChannel(channels[index]);return;
    }
    if(key==='m'&&!event.shiftKey){
      event.preventDefault();event.stopPropagation();
      if(!mergeOrMove())setChannel('');
    }
  }
  view.addEventListener('keydown',viewportKey,{signal});
  // A committed value leaves focus on its property group or on the page.
  // Hovering the viewport can inspect channels without picking another surface.
  document.addEventListener('keydown',event=>{
    if((event.target===document.body||event.target.classList?.contains('source-material-fields'))&&['c','m','z'].includes(event.key.toLowerCase())&&view.matches(':hover'))viewportKey(event);
  },{signal});
  return {get mode(){return mode;},get channel(){return channel;},get projectLighting(){return projectLighting;},refresh,setChannels,getSceneSettings:scene.getSettings,previewSceneSettings:scene.previewSettings,setSceneSettings:scene.setSettings,
    get backend(){return mode==='path-traced'&&provider?{provider,angle:+angle.value,power:+power.value}:null;},
    getState:()=>({display:mode==='mipmap'||mode==='path-traced'&&provider?'material':mode,displayColorPreference:colorSelect.value,channelDisplay:channel,xray,wireXray,wireCreases,faceOrientation,overlays,gizmos,axis,transformGizmo:transform,projectLighting,scene:scene.getSettings()}),
    close(){for(const details of root.querySelectorAll('details[open]'))details.open=false;},
    dispose(){lifecycle.abort();stopMip();scene.dispose();root.remove();}};
}
