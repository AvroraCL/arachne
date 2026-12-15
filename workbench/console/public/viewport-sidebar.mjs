import * as THREE from 'three';
import {worldAxes,modelPivotLabels} from './paint-model-transform.mjs';
import {cameraPoseFromQuaternion} from './viewport-element-gizmo.mjs';
import {parseSidebarValue,translateViewportCamera} from './uv-selection-geometry.mjs';
import {focalLengthFromFov,fovFromFocalLength} from './render-optics.mjs';
import {sameDeliveryCamera} from './paint-delivery-options.mjs';
import {renderLightRanges,resolvedLightKind} from './render-lighting.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {cameraGuideSelect,cameraGuideIcon} from './render-camera-frame.mjs';
import {mountViewportPlugins} from './plugin-viewport.mjs';

const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};

const LOCK_OPEN_SVG='<svg class="vp-npanel-lock-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7.5" width="9" height="6.5" rx="1.4"/><path d="M5.5 7.5V5.2a2.5 2.5 0 0 1 4.8-1"/></svg>';
const LOCK_CLOSED_SVG='<svg class="vp-npanel-lock-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7.5" width="9" height="6.5" rx="1.4" fill="currentColor" fill-opacity=".18"/><path d="M5.5 7.5V5.4a2.5 2.5 0 0 1 5 0v2.1"/></svg>';
const CHEVRON_DOWN_SVG='<svg class="vp-npanel-chevron" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.25 6 7.75l3.5-3.5"/></svg>';
const GRIP_DOTS_SVG='<svg class="vp-npanel-grip" viewBox="0 0 16 10" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2.5" r=".9"/><circle cx="6" cy="2.5" r=".9"/><circle cx="10" cy="2.5" r=".9"/><circle cx="14" cy="2.5" r=".9"/><circle cx="2" cy="7.5" r=".9"/><circle cx="6" cy="7.5" r=".9"/><circle cx="10" cy="7.5" r=".9"/><circle cx="14" cy="7.5" r=".9"/></svg>';
const PULL_CHEVRON_SVG='<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.75 2.5 4.25 6l3.5 3.5"/></svg>';

const ROTATION_ORDERS=[
  ['XYZ','XYZ 欧拉'],
  ['XZY','XZY 欧拉'],
  ['YXZ','YXZ 欧拉'],
  ['YZX','YZX 欧拉'],
  ['ZXY','ZXY 欧拉'],
  ['ZYX','ZYX 欧拉']
];

function formatValue(value,unit,decimals){
  if(!Number.isFinite(value))return '—';
  const cleaned=Math.abs(value)<1e-6?0:value;
  const text=cleaned.toFixed(decimals);
  return unit==='°'?text+'°':unit?text+' '+unit:text;
}

function cameraBlenderPose(camData,order='XYZ'){
  if(!camData?.eye||!camData?.target)return null;
  const eye3=new THREE.Vector3(...camData.eye);
  const target3=new THREE.Vector3(...camData.target);
  const up3=new THREE.Vector3(...(camData.up||[0,1,0])).normalize();
  const invAxes=worldAxes.clone().invert();
  const position=eye3.clone().applyQuaternion(invAxes).toArray();
  const forward=new THREE.Vector3().subVectors(target3,eye3);
  if(forward.lengthSq()<1e-10)return {position,rotation:[0,0,0]};
  forward.normalize();
  const right=new THREE.Vector3().crossVectors(forward,up3);
  if(right.lengthSq()<1e-10)right.set(1,0,0);
  else right.normalize();
  const trueUp=new THREE.Vector3().crossVectors(right,forward).normalize();
  const basis=new THREE.Matrix4().makeBasis(right,trueUp,forward.clone().negate());
  const quat3=new THREE.Quaternion().setFromRotationMatrix(basis);
  const blenderQuat=invAxes.clone().multiply(quat3).multiply(worldAxes);
  const euler=new THREE.Euler().setFromQuaternion(blenderQuat,order);
  const rotation=[THREE.MathUtils.radToDeg(euler.x),THREE.MathUtils.radToDeg(euler.y),THREE.MathUtils.radToDeg(euler.z)];
  return {position,rotation};
}

function lightAimRotation(position,order='XYZ'){
  if(!Array.isArray(position)||position.length<3)return [0,0,0];
  const from=new THREE.Vector3(...position);
  if(from.lengthSq()<1e-10)return [0,0,0];
  const dir=from.clone().negate().normalize();
  const up=Math.abs(dir.z)>.98?new THREE.Vector3(0,1,0):new THREE.Vector3(0,0,1);
  const right=new THREE.Vector3().crossVectors(dir,up).normalize();
  const trueUp=new THREE.Vector3().crossVectors(right,dir).normalize();
  const basis=new THREE.Matrix4().makeBasis(right,trueUp,dir.clone().negate());
  const euler=new THREE.Euler().setFromRotationMatrix(basis,order);
  return [THREE.MathUtils.radToDeg(euler.x),THREE.MathUtils.radToDeg(euler.y),THREE.MathUtils.radToDeg(euler.z)];
}

function createScrubField({label,unit='',decimals=4,step=.01,min=-Infinity,max=Infinity,ariaLabel,onCommit}){
  const row=el('div','vp-npanel-field');
  const labelEl=el('span','vp-npanel-field-label',label);
  const valueEl=el('span','vp-npanel-field-value','0');
  const input=el('input','vp-npanel-field-input');
  input.type='text';input.inputMode='decimal';input.hidden=true;
  input.setAttribute('aria-label',ariaLabel||label);
  row.tabIndex=0;
  row.setAttribute('role','spinbutton');
  row.setAttribute('aria-label',ariaLabel||label);
  row.append(labelEl,valueEl,input);

  let current=0,disabled=false,editing=false,drag=null;

  function renderValue(v=current){
    valueEl.textContent=formatValue(v,unit,decimals);
    if(Number.isFinite(v))row.setAttribute('aria-valuenow',String(Number(v.toFixed(decimals))));
  }

  function clamp(v){return Math.max(min,Math.min(max,v));}

  function commitValue(value){
    const next=clamp(value);
    const changed=next!==current;
    current=next;
    renderValue(current);
    if(changed)onCommit?.(current);
  }

  function enterEdit(){
    if(disabled||editing)return;
    editing=true;
    row.setAttribute('data-editing','');
    input.hidden=false;
    input.defaultValue=Number.isFinite(current)?String(Number(current.toFixed(decimals))):'0';
    input.value=input.defaultValue;
    input.focus();input.select();
  }

  function exitEdit(commit){
    if(!editing)return;
    editing=false;
    row.removeAttribute('data-editing');
    input.hidden=true;
    if(commit&&input.value!==input.defaultValue){
      const parsed=parseSidebarValue(input.value,unit);
      if(Number.isFinite(parsed)){
        commitValue(parsed);
        return;
      }
    }
    renderValue(current);
  }

  input.addEventListener('keydown',event=>{
    event.stopPropagation();
    if(event.key==='Enter'){event.preventDefault();exitEdit(true);}
    else if(event.key==='Escape'){event.preventDefault();exitEdit(false);}
  });
  input.addEventListener('blur',()=>exitEdit(true));

  row.addEventListener('pointerdown',event=>{
    if(disabled||editing||event.button!==0||event.target===input)return;
    event.preventDefault();
    event.stopPropagation();
    drag={pointer:event.pointerId,startX:event.clientX,startValue:Number.isFinite(current)?current:0,lastValue:current,moved:false};
    row.setPointerCapture(event.pointerId);
  });
  row.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    const dx=event.clientX-drag.startX;
    if(!drag.moved&&Math.abs(dx)<3)return;
    drag.moved=true;
    row.setAttribute('data-dragging','');
    const precision=event.shiftKey?.1:1;
    const next=clamp(drag.startValue+dx*step*precision);
    drag.lastValue=next;
    renderValue(next);
  });
  const finishDrag=event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    const done=drag;drag=null;
    row.removeAttribute('data-dragging');
    if(row.hasPointerCapture(done.pointer))row.releasePointerCapture(done.pointer);
    if(event.type==='pointercancel'){renderValue(current);return;}
    if(!done.moved){enterEdit();return;}
    if(Number.isFinite(done.lastValue)&&Math.abs(done.lastValue-done.startValue)>1e-7){
      commitValue(done.lastValue);
    }else renderValue(current);
  };
  row.addEventListener('pointerup',finishDrag);
  row.addEventListener('pointercancel',finishDrag);
  row.addEventListener('keydown',event=>{
    if(disabled||editing)return;
    if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();enterEdit();}
    else if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
      event.preventDefault();event.stopPropagation();
      const delta=(event.key==='ArrowRight'?1:-1)*step*(event.shiftKey?1:10);
      commitValue((Number.isFinite(current)?current:0)+delta);
    }
  });

  return {
    el:row,
    set(value,{isDisabled=false}={}){
      disabled=!!isDisabled;
      row.toggleAttribute('data-disabled',disabled);
      row.setAttribute('aria-disabled',String(disabled));
      row.tabIndex=disabled?-1:0;
      if(!editing&&!drag){
        current=Number.isFinite(value)?value:NaN;
        renderValue(current);
      }
    }
  };
}

function createCard(title,open=true){
  const card=el('details','vp-npanel-card');
  card.open=open;
  const summary=el('summary','vp-npanel-card-header');
  const chev=el('span','vp-npanel-chevron-wrap');chev.innerHTML=CHEVRON_DOWN_SVG;
  const grip=el('span','vp-npanel-grip-wrap');grip.innerHTML=GRIP_DOTS_SVG;
  summary.append(chev,el('span','vp-npanel-card-title',title),grip);
  const body=el('div','vp-npanel-card-body');
  card.append(summary,body);
  return {card,body};
}

export function createViewportSidebar({stage,areaId,project,bridge,viewport,state={},onChange,signal,actions}){
  let open=state.sidebarOpen===true;
  let width=Number.isFinite(state.sidebarWidth)?Math.max(190,Math.min(420,Math.round(state.sidebarWidth))):254;
  let activeTab=['item','tool','view'].includes(state.sidebarTab)?state.sidebarTab:'item';
  let rotationOrder=ROTATION_ORDERS.some(([k])=>k===state.rotationOrder)?state.rotationOrder:'XYZ';
  const locksByTarget=new Map();
  function locksFor(target){
    const key=JSON.stringify([project.document.id,target.kind,target.object?.binding,target.object?.id??target.id]);
    let locks=locksByTarget.get(key);
    if(!locks){
      locks={position:[false,false,false],rotation:[false,false,false],scale:[false,false,false]};
      locksByTarget.set(key,locks);
    }
    return locks;
  }
  let busy=false;

  const root=el('div','vp-npanel');
  root.id='viewport-sidebar-'+areaId;
  root.setAttribute('role','complementary');
  root.setAttribute('aria-label','3D 视口侧边栏');

  const pullBtn=el('button','vp-npanel-pull');
  pullBtn.type='button';
  pullBtn.innerHTML=PULL_CHEVRON_SVG;
  pullBtn.title='拖出或点击展开侧边栏  N';
  pullBtn.setAttribute('aria-controls',root.id);
  pullBtn.setAttribute('aria-label','展开侧边栏');
  pullBtn.setAttribute('aria-keyshortcuts','N');

  const resizeHandle=el('div','vp-npanel-resize');
  resizeHandle.setAttribute('role','separator');
  resizeHandle.setAttribute('aria-orientation','vertical');
  resizeHandle.setAttribute('aria-label','拖动调整侧边栏宽度，向右拖到底可收起');
  resizeHandle.title='左右拖动调整宽度，向右拖到底收起侧边栏';

  const panel=el('div','vp-npanel-surface');
  const tabsBar=el('div','vp-npanel-tabs');
  tabsBar.setAttribute('role','tablist');
  tabsBar.setAttribute('aria-label','侧边栏分类');
  tabsBar.setAttribute('aria-orientation','vertical');

  const tabSpecs=[
    ['item','条目'],
    ['tool','工具'],
    ['view','视图']
  ];
  const tabButtons=new Map(),tabPanels=new Map();

  for(const [key,label] of tabSpecs){
    const btn=el('button','vp-npanel-tab',label);
    btn.type='button';btn.dataset.tab=key;btn.setAttribute('role','tab');
    btn.setAttribute('aria-selected','false');
    btn.title=label;
    btn.onclick=()=>{
      if(activeTab!==key){activeTab=key;sync();onChange?.();}
      if(!open)setOpen(true);
    };
    const pane=el('div','vp-npanel-pane');
    pane.dataset.pane=key;pane.setAttribute('role','tabpanel');
    pane.hidden=true;
    tabButtons.set(key,btn);
    tabPanels.set(key,pane);
    tabsBar.append(btn);
    panel.append(pane);
  }

  const unmountPlugins=mountViewportPlugins(tabsBar,{areaId,project,bridge,className:'vp-npanel-tab'});
  root.append(resizeHandle,panel,tabsBar);
  stage.append(pullBtn,root);

  function applyWidth(px){
    const clamped=Math.max(190,Math.min(420,Math.round(px)));
    stage.style.setProperty('--npanel-w',clamped+'px');
    return clamped;
  }
  applyWidth(width);

  // Blender-authentic pull-out gesture on the closed '<' handle (click OR drag left).
  let pullDrag=null;
  pullBtn.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    event.preventDefault();event.stopPropagation();
    pullDrag={pointer:event.pointerId,startX:event.clientX,opened:false};
    pullBtn.setPointerCapture(event.pointerId);
  },{signal});
  pullBtn.addEventListener('pointermove',event=>{
    if(!pullDrag||event.pointerId!==pullDrag.pointer)return;
    const pulled=pullDrag.startX-event.clientX;
    if(!pullDrag.opened&&pulled>18){
      pullDrag.opened=true;
      setOpen(true,{focusCanvas:false});
    }
    if(pullDrag.opened){
      const targetW=Math.max(190,Math.min(420,pulled+36));
      width=applyWidth(targetW);
    }
  },{signal});
  const endPull=event=>{
    if(!pullDrag||event.pointerId!==pullDrag.pointer)return;
    const done=pullDrag;pullDrag=null;
    if(pullBtn.hasPointerCapture(done.pointer))pullBtn.releasePointerCapture(done.pointer);
    if(event.type==='pointercancel')return;
    if(!done.opened)setOpen(true,{focusCanvas:true});
    else{actions.focusCanvas?.();onChange?.();}
  };
  pullBtn.addEventListener('pointerup',endPull,{signal});
  pullBtn.addEventListener('pointercancel',endPull,{signal});
  pullBtn.addEventListener('click',()=>{if(!open)setOpen(true);},{signal});
  pullBtn.addEventListener('keydown',event=>{
    if(event.key==='Enter'||event.key===' '){event.preventDefault();setOpen(true,{focusCanvas:true});}
  },{signal});

  // Blender-authentic left-edge resize + drag-right-to-collapse gesture.
  let resizeDrag=null;
  resizeHandle.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    event.preventDefault();event.stopPropagation();
    resizeDrag={pointer:event.pointerId,startX:event.clientX,startWidth:width,collapsing:false};
    resizeHandle.setPointerCapture(event.pointerId);
    root.setAttribute('data-resizing','');
  },{signal});
  resizeHandle.addEventListener('pointermove',event=>{
    if(!resizeDrag||event.pointerId!==resizeDrag.pointer)return;
    const raw=resizeDrag.startWidth+(resizeDrag.startX-event.clientX);
    const collapsing=raw<135;
    resizeDrag.collapsing=collapsing;
    root.toggleAttribute('data-collapsing',collapsing);
    if(!collapsing)width=applyWidth(raw);
  },{signal});
  const endResize=event=>{
    if(!resizeDrag||event.pointerId!==resizeDrag.pointer)return;
    const done=resizeDrag;resizeDrag=null;
    root.removeAttribute('data-resizing');
    root.removeAttribute('data-collapsing');
    if(resizeHandle.hasPointerCapture(done.pointer))resizeHandle.releasePointerCapture(done.pointer);
    if(event.type==='pointercancel'){width=applyWidth(done.startWidth);return;}
    if(done.collapsing){
      width=applyWidth(done.startWidth);
      setOpen(false,{focusCanvas:true});
    }else{
      onChange?.();
    }
  };
  resizeHandle.addEventListener('pointerup',endResize,{signal});
  resizeHandle.addEventListener('pointercancel',endResize,{signal});

  // Stop viewport canvas clicks/wheel from leaking through the floating N-panel.
  for(const evt of ['pointerdown','pointerup','wheel','contextmenu']){
    root.addEventListener(evt,e=>e.stopPropagation(),{signal});
  }

  // ── TAB 1: 条目 (Item) ─────────────────────────────────────────────────
  const itemPane=tabPanels.get('item');
  const transformCard=createCard('变换',true);
  itemPane.append(transformCard.card);

  function buildAxisGroup(parent,groupKey,title,{unit,decimals,step,min,max,showLocks=true,onAxisCommit}){
    const heading=el('div','vp-npanel-group-label',title);
    const grid=el('div',showLocks?'vp-npanel-axis-grid':'vp-npanel-axis-grid vp-npanel-axis-grid--nolock');
    const stack=el('div','vp-npanel-axis-stack');
    const lockCol=showLocks?el('div','vp-npanel-lock-col'):null;
    const fields=[],lockBtns=[];
    for(const [i,axis] of ['X','Y','Z'].entries()){
      const field=createScrubField({
        label:axis,unit,decimals,step,min,max,
        ariaLabel:title.replace(':','')+' '+axis,
        onCommit:value=>onAxisCommit?.(i,value)
      });
      stack.append(field.el);
      fields.push(field);
      if(showLocks){
        const lockBtn=el('button','vp-npanel-lock');
        lockBtn.type='button';
        lockBtn.innerHTML=LOCK_OPEN_SVG;
        lockBtn.setAttribute('aria-pressed','false');
        lockBtn.setAttribute('aria-label','锁定'+title.replace(':','')+' '+axis);
        lockBtn.title='锁定 / 解锁 '+axis+' 轴';
        lockBtn.onclick=()=>{
          const target=currentTarget();
          if(!target)return;
          const locks=locksFor(target);
          locks[groupKey][i]=!locks[groupKey][i];
          sync();
        };
        lockCol.append(lockBtn);
        lockBtns.push(lockBtn);
      }
    }
    grid.append(stack);
    if(lockCol)grid.append(lockCol);
    parent.append(heading,grid);
    return {heading,grid,fields,lockBtns};
  }

  async function runEdit(task){
    if(busy)return;
    busy=true;
    try{await task();}
    catch(error){actions.error?.(error);}
    finally{busy=false;sync();}
  }

  function currentTarget(){
    const doc=project.document;
    if(!doc)return null;
    const sel=project.sceneElement;
    if(sel?.kind==='light'){
      const lighting=doc.paint?.renderLighting;
      const light=lighting?.preset==='custom'?lighting.lights?.find(l=>l.id===sel.id):null;
      if(light)return {kind:'light',light,lighting};
    }
    if(sel?.kind==='camera'){
      if(sel.id==='main'&&doc.paint?.renderCamera){
        return {kind:'camera',id:'main',name:'主摄像机',camera:doc.paint.renderCamera};
      }
      const bookmark=(doc.paint?.renderBookmarks||[]).find(b=>b.id===sel.id);
      if(bookmark)return {kind:'camera',id:bookmark.id,name:bookmark.name,camera:bookmark.camera,bookmark};
    }
    const obj=actions.inspectActiveObject?.(rotationOrder);
    if(obj)return {kind:'object',object:obj};
    return null;
  }

  const posGroup=buildAxisGroup(transformCard.body,'position','位置:',{
    unit:'m',decimals:4,step:.01,
    onAxisCommit:(index,next)=>{
      const t=currentTarget();
      if(!t||locksFor(t).position[index])return;
      if(t.kind==='object'){
        const delta=[0,0,0];delta[index]=next-t.object.position[index];
        if(Math.abs(delta[index])<1e-6)return;
        void runEdit(()=>actions.transformObject(t.object.id,'translate',delta,'global'));
      }else if(t.kind==='light'){
        const clamped=Math.max(renderLightRanges.position[0],Math.min(renderLightRanges.position[1],next));
        const nextPos=t.light.position.map((v,i)=>i===index?Number(clamped.toFixed(4)):v);
        const origin=project.origin();
        if(!origin)return;
        const nextLights=t.lighting.lights.map(l=>l.id===t.light.id?{...l,position:nextPos}:l);
        void runEdit(()=>project.commands([{op:'renderLighting',lighting:{...t.lighting,lights:nextLights}}],origin));
      }else if(t.kind==='camera'){
        // Convert Blender Z-up [x, y, z] -> Three.js Y-up [x, z, -y]
        const nextEye=[...t.camera.eye];
        const worldAxis=[0,2,1][index];
        nextEye[worldAxis]=index===1?-next:next;
        const camera=translateViewportCamera(t.camera,nextEye);
        void runEdit(()=>actions.commitElementTransform(t,{camera}));
      }
    }
  });

  const rotGroup=buildAxisGroup(transformCard.body,'rotation','旋转:',{
    unit:'°',decimals:3,step:.25,
    onAxisCommit:(index,next)=>{
      const t=currentTarget();
      if(!t||locksFor(t).rotation[index])return;
      if(t.kind==='object'){
        const deltaDeg=next-t.object.rotation[index];
        if(Math.abs(deltaDeg)<1e-5)return;
        const delta=[0,0,0];delta[index]=deltaDeg;
        void runEdit(()=>actions.transformObject(t.object.id,'rotate',delta,'local'));
      }else if(t.kind==='camera'){
        const pose=cameraBlenderPose(t.camera,rotationOrder);
        if(!pose)return;
        const degs=pose.rotation.map((v,i)=>i===index?next:v);
        const euler=new THREE.Euler(THREE.MathUtils.degToRad(degs[0]),THREE.MathUtils.degToRad(degs[1]),THREE.MathUtils.degToRad(degs[2]),rotationOrder);
        const blenderQuat=new THREE.Quaternion().setFromEuler(euler);
        const invAxes=worldAxes.clone().invert();
        const quatThree=worldAxes.clone().multiply(blenderQuat).multiply(invAxes);
        const camera=cameraPoseFromQuaternion(t.camera,quatThree);
        void runEdit(()=>actions.commitElementTransform(t,{camera}));
      }
    }
  });

  const rotOrderSelect=el('select','vp-npanel-select');
  rotOrderSelect.setAttribute('aria-label','旋转模式');
  rotOrderSelect.dataset.searchable='false';
  for(const [value,label] of ROTATION_ORDERS)rotOrderSelect.append(new Option(label,value));
  rotOrderSelect.value=rotationOrder;
  rotOrderSelect.onchange=()=>{rotationOrder=rotOrderSelect.value;sync();onChange?.();};
  const rotOrderRow=el('div','vp-npanel-select-row');
  rotOrderRow.append(rotOrderSelect);
  transformCard.body.append(rotOrderRow);
  enhanceSelectMenu(rotOrderSelect);

  const scaleGroup=buildAxisGroup(transformCard.body,'scale','缩放:',{
    unit:'',decimals:3,step:.01,min:.01,
    onAxisCommit:(index,next)=>{
      const t=currentTarget();
      if(!t||locksFor(t).scale[index])return;
      if(t.kind==='object'){
        const cur=Math.abs(t.object.scale[index])>1e-5?t.object.scale[index]:1;
        const factor=Math.max(.01,next/cur);
        if(Math.abs(factor-1)<1e-5)return;
        const factors=[1,1,1];factors[index]=factor;
        void runEdit(()=>actions.transformObject(t.object.id,'scale',factors,'local'));
      }else if(t.kind==='light'&&index<2){
        const kind=resolvedLightKind(t.light);
        if(kind!=='area'&&kind!=='point')return;
        const clamped=Math.max(renderLightRanges.size[0],Math.min(renderLightRanges.size[1],next));
        const patch=kind==='point'?{width:clamped,height:clamped}:(index===0?{width:clamped}:{height:clamped});
        const origin=project.origin();
        if(!origin)return;
        const nextLights=t.lighting.lights.map(l=>l.id===t.light.id?{...l,...patch}:l);
        void runEdit(()=>project.commands([{op:'renderLighting',lighting:{...t.lighting,lights:nextLights}}],origin));
      }
    }
  });

  const dimGroup=buildAxisGroup(transformCard.body,'dimensions','尺寸:',{
    unit:'m',decimals:4,step:.01,showLocks:false
  });

  // ── TAB 2: 工具 (Tool) ─────────────────────────────────────────────────
  const toolPane=tabPanels.get('tool');
  const activeToolCard=createCard('活动工具',true);
  toolPane.append(activeToolCard.card);
  const toolNameRow=el('div','vp-npanel-kv');
  const toolNameVal=el('span','vp-npanel-kv-value','框选');
  toolNameRow.append(el('span','vp-npanel-kv-label','当前工具'),toolNameVal);
  activeToolCard.body.append(toolNameRow);

  const boxModeRow=el('div','vp-npanel-kv');
  const boxModeBtns=el('div','vp-npanel-seg');
  const boxModeMap=new Map();
  for(const [op,label] of [['replace','替换'],['extend','追加'],['subtract','减选'],['intersect','交集']]){
    const btn=el('button','vp-npanel-seg-btn',label);btn.type='button';
    btn.onclick=()=>actions.setBoxOperation?.(op);
    boxModeMap.set(op,btn);boxModeBtns.append(btn);
  }
  boxModeRow.append(el('span','vp-npanel-kv-label','框选方式'),boxModeBtns);
  activeToolCard.body.append(boxModeRow);

  const transformOptCard=createCard('变换选项',true);
  toolPane.append(transformOptCard.card);
  const orientSelect=el('select','vp-npanel-select');orientSelect.setAttribute('aria-label','侧边栏变换坐标系');orientSelect.dataset.searchable='false';
  orientSelect.append(new Option('全局','global'),new Option('局部','local'));
  orientSelect.onchange=()=>actions.setOrientation?.(orientSelect.value);
  const orientRow=el('div','vp-npanel-kv');orientRow.append(el('span','vp-npanel-kv-label','坐标系'),orientSelect);
  transformOptCard.body.append(orientRow);enhanceSelectMenu(orientSelect);

  const pivotSelect=el('select','vp-npanel-select');pivotSelect.setAttribute('aria-label','侧边栏变换枢轴');pivotSelect.dataset.searchable='false';
  for(const [k,label] of Object.entries(modelPivotLabels))pivotSelect.append(new Option(label,k));
  pivotSelect.onchange=()=>actions.setPivot?.(pivotSelect.value);
  const pivotRow=el('div','vp-npanel-kv');pivotRow.append(el('span','vp-npanel-kv-label','枢轴点'),pivotSelect);
  transformOptCard.body.append(pivotRow);enhanceSelectMenu(pivotSelect);

  // ── TAB 3: 视图 (View) ─────────────────────────────────────────────────
  const viewPane=tabPanels.get('view');
  const viewCard=createCard('视图',true);
  viewPane.append(viewCard.card);

  // The camera frame has the output aspect, even when the surrounding stage
  // is wider or temporarily has no size during layout changes.
  const lensAspect=()=>actions.readFrameAspect?.()??(stage.clientHeight?stage.clientWidth/stage.clientHeight:0);
  const viewFocalField=createScrubField({
    label:'焦距',unit:'mm',decimals:1,step:.5,min:10,max:250,ariaLabel:'视口相机焦距 (mm)',
    onCommit:mm=>{
      const aspect=lensAspect();
      if(!aspect)return;
      const fov=fovFromFocalLength(mm,aspect);
      if(Number.isFinite(fov))viewport.setFov?.(fov);
    }
  });
  const focalStack=el('div','vp-npanel-axis-stack');focalStack.append(viewFocalField.el);
  viewCard.body.append(focalStack);

  const clipHeading=el('div','vp-npanel-group-label','裁剪范围:');
  const clipStack=el('div','vp-npanel-axis-stack');
  const clipNearField=createScrubField({label:'起点',unit:'m',decimals:4,step:.001});
  const clipFarField=createScrubField({label:'结束',unit:'m',decimals:2,step:1});
  clipStack.append(clipNearField.el,clipFarField.el);
  viewCard.body.append(clipHeading,clipStack);

  const activeCamSelect=el('select','vp-npanel-select');
  activeCamSelect.setAttribute('aria-label','活动摄像机');
  activeCamSelect.dataset.searchable='false';
  activeCamSelect.onchange=()=>{
    if(activeCamSelect.value)void runEdit(()=>actions.activateCamera?.(activeCamSelect.value,{enterView:true,toggleIfActive:false}));
  };
  const activeCamRow=el('div','vp-npanel-kv vp-npanel-cam-row');
  activeCamRow.append(el('span','vp-npanel-kv-label','摄像机'),activeCamSelect);
  viewCard.body.append(activeCamRow);
  enhanceSelectMenu(activeCamSelect);
  let activeCamOptionsKey='';

  const lockCamCheck=el('label','vp-npanel-check');
  const lockCamInput=el('input');lockCamInput.type='checkbox';lockCamInput.setAttribute('aria-label','锁定相机到视图');
  lockCamInput.onchange=()=>actions.setCameraLocked?.(lockCamInput.checked);
  lockCamCheck.append(lockCamInput,el('span','','锁定相机到视图'));
  viewCard.body.append(lockCamCheck);

  const guideRow=el('div','vp-npanel-kv vp-npanel-cam-row');
  const guideInput=cameraGuideSelect(project,'相机参考线');
  guideInput.className='vp-npanel-select';
  guideRow.append(el('span','vp-npanel-kv-label','参考线'),guideInput);
  viewCard.body.append(guideRow);
  enhanceSelectMenu(guideInput,{menuIcon:cameraGuideIcon});

  const cursorCard=createCard('3D 游标',true);
  viewPane.append(cursorCard.card);
  const cursorGroup=buildAxisGroup(cursorCard.body,'cursor','位置:',{
    unit:'m',decimals:4,step:.01,showLocks:false,
    onAxisCommit:(index,next)=>{
      const cur=project.document?.paint?.sceneCursor||[0,0,0];
      const nextPos=cur.map((v,i)=>i===index?next:v);
      void runEdit(()=>actions.saveSceneCursor?.(nextPos));
    }
  });
  const resetCursorBtn=el('button','vp-npanel-action-btn','游标回到世界原点');
  resetCursorBtn.type='button';
  resetCursorBtn.onclick=()=>void runEdit(()=>actions.saveSceneCursor?.(null));
  cursorCard.body.append(resetCursorBtn);

  function setOpen(next,{focusCanvas=false}={}){
    const value=!!next;
    const changed=open!==value;
    open=value;
    root.toggleAttribute('data-open',open);
    stage.toggleAttribute('data-sidebar-open',open);
    pullBtn.hidden=open;
    pullBtn.setAttribute('aria-expanded',String(open));
    syncTabs();
    if(open)sync();
    if(focusCanvas)actions.focusCanvas?.();
    if(changed)onChange?.();
  }

  function syncTabs(hasItem=!!currentTarget()){
    const itemBtn=tabButtons.get('item');
    itemBtn.hidden=!hasItem;
    const effectiveTab=!hasItem&&activeTab==='item'?'tool':activeTab;
    for(const [key,btn] of tabButtons){
      const selected=open&&effectiveTab===key&&!btn.hidden;
      btn.setAttribute('aria-selected',String(selected));
      tabPanels.get(key).hidden=!selected;
    }
  }

  function sync(){
    const t=currentTarget();
    syncTabs(!!t);
    if(!open)return;

    // 1. Sync Item tab
    const locks=t&&locksFor(t);
    const lockSync=(groupKey,btns,disableAll)=>{
      btns.forEach((btn,i)=>{
        const locked=locks[groupKey][i];
        btn.setAttribute('aria-pressed',String(locked));
        btn.innerHTML=locked?LOCK_CLOSED_SVG:LOCK_OPEN_SVG;
        btn.disabled=disableAll;
      });
    };

    if(!t){
      transformCard.card.hidden=true;
    }else if(t.kind==='object'){
      transformCard.card.hidden=false;
      const obj=t.object;
      posGroup.fields.forEach((f,i)=>f.set(obj.position[i],{isDisabled:busy||locks.position[i]}));
      rotGroup.fields.forEach((f,i)=>f.set(obj.rotation[i],{isDisabled:busy||locks.rotation[i]}));
      scaleGroup.fields.forEach((f,i)=>f.set(obj.scale[i],{isDisabled:busy||locks.scale[i]}));
      dimGroup.heading.hidden=dimGroup.grid.hidden=false;
      dimGroup.fields.forEach((f,i)=>f.set(obj.dimensions[i],{isDisabled:true}));
      rotOrderSelect.disabled=false;rotOrderSelect.value=rotationOrder;syncSelectMenu(rotOrderSelect);
      lockSync('position',posGroup.lockBtns,false);
      lockSync('rotation',rotGroup.lockBtns,false);
      lockSync('scale',scaleGroup.lockBtns,false);
    }else if(t.kind==='light'){
      const kind=resolvedLightKind(t.light);
      transformCard.card.hidden=false;
      const aimRot=lightAimRotation(t.light.position,rotationOrder);
      posGroup.fields.forEach((f,i)=>f.set(t.light.position[i],{isDisabled:busy||locks.position[i]}));
      rotGroup.fields.forEach((f,i)=>f.set(aimRot[i],{isDisabled:true}));
      const canScale=kind==='area'||kind==='point';
      const sc=[t.light.width??1,t.light.height??1,1];
      scaleGroup.fields.forEach((f,i)=>f.set(sc[i],{isDisabled:busy||!canScale||i===2||locks.scale[i]}));
      dimGroup.heading.hidden=dimGroup.grid.hidden=true;
      rotOrderSelect.disabled=false;rotOrderSelect.value=rotationOrder;syncSelectMenu(rotOrderSelect);
      lockSync('position',posGroup.lockBtns,false);
      lockSync('rotation',rotGroup.lockBtns,true);
      lockSync('scale',scaleGroup.lockBtns,!canScale);
    }else if(t.kind==='camera'){
      transformCard.card.hidden=false;
      const pose=cameraBlenderPose(t.camera,rotationOrder);
      posGroup.fields.forEach((f,i)=>f.set(pose?pose.position[i]:NaN,{isDisabled:busy||locks.position[i]}));
      rotGroup.fields.forEach((f,i)=>f.set(pose?pose.rotation[i]:NaN,{isDisabled:busy||locks.rotation[i]}));
      scaleGroup.fields.forEach(f=>f.set(1,{isDisabled:true}));
      dimGroup.heading.hidden=dimGroup.grid.hidden=true;
      rotOrderSelect.disabled=false;rotOrderSelect.value=rotationOrder;syncSelectMenu(rotOrderSelect);
      lockSync('position',posGroup.lockBtns,false);
      lockSync('rotation',rotGroup.lockBtns,false);
      lockSync('scale',scaleGroup.lockBtns,true);
    }

    // 2. Sync Tool tab
    const toolInfo=actions.readToolState?.()||{};
    const toolNames={select:'框选',translate:'移动',rotate:'旋转',scale:'缩放',cursor:'3D 游标',annotate:'标注',measure:'测量'};
    toolNameVal.textContent=toolNames[toolInfo.viewportTool]||'选择';
    boxModeRow.hidden=toolInfo.viewportTool!=='select';
    for(const [op,btn] of boxModeMap)btn.setAttribute('aria-pressed',String(op===toolInfo.boxOperation));
    orientSelect.value=toolInfo.orientation||'global';syncSelectMenu(orientSelect);
    pivotSelect.value=toolInfo.pivot||'median';syncSelectMenu(pivotSelect);

    // 3. Sync View tab
    const camState=viewport.readCamera?.();
    const vpState=viewport.getState?.();
    const aspect=lensAspect();
    const focalMm=aspect&&camState?.projection==='perspective'?focalLengthFromFov(camState.fov||38,aspect):NaN;
    viewFocalField.set(focalMm,{isDisabled:!Number.isFinite(focalMm)});
    clipNearField.set(vpState?.clipping?.near??NaN,{isDisabled:true});
    clipFarField.set(vpState?.clipping?.far??NaN,{isDisabled:true});
    const camLockInfo=actions.readCameraLock?.()||{};
    lockCamInput.checked=!!camLockInfo.locked;
    lockCamInput.disabled=!camLockInfo.available;
    if(guideInput.value!==project.cameraGuideMode){guideInput.value=project.cameraGuideMode;syncSelectMenu(guideInput);}

    const mainCam=project.document?.paint?.renderCamera;
    const bms=project.document?.paint?.renderBookmarks||[];
    const activeBm=mainCam?bms.find(b=>sameDeliveryCamera(b.camera,mainCam)):null;
    const camOpts=[];
    if(mainCam&&!activeBm)camOpts.push(['main','摄像机']);
    for(const b of bms)camOpts.push([b.id,b.name]);
    const nextCamKey=JSON.stringify(camOpts);
    if(nextCamKey!==activeCamOptionsKey){
      activeCamOptionsKey=nextCamKey;
      activeCamSelect.replaceChildren(...(camOpts.length?camOpts.map(([id,name])=>new Option(name,id)):[new Option('无摄像机','')]));
    }
    activeCamRow.hidden=!camOpts.length;
    activeCamSelect.value=activeBm?activeBm.id:(mainCam?'main':'');
    activeCamSelect.disabled=busy||!camOpts.length;
    syncSelectMenu(activeCamSelect);
    const cursor=project.document?.paint?.sceneCursor||[0,0,0];
    cursorGroup.fields.forEach((f,i)=>f.set(cursor[i],{isDisabled:busy||!actions.canEditCursor?.()}));
    resetCursorBtn.disabled=busy||!project.document?.paint?.sceneCursor;
  }

  setOpen(open);

  return {
    toggle(){setOpen(!open,{focusCanvas:true});},
    setOpen,
    isOpen:()=>open,
    sync,
    getState:()=>({sidebarOpen:open,sidebarWidth:width,sidebarTab:activeTab,rotationOrder}),
    dispose(){unmountPlugins();pullBtn.remove();root.remove();stage.removeAttribute('data-sidebar-open');}
  };
}
