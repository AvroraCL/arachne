import {brushPresets as presets} from './area-paint-controls.mjs';
import {adjustmentKeys,relativeMotion} from './adjustment-gesture.mjs';
import {studio,penPressure} from './studio-runtime.mjs';
import {recordedGesture} from './ui-gesture.mjs';
import {mapImageMaskPoint} from './image-warp.mjs';
import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {drawingBrushLimits,imageBrushOutline,materialStampLimit} from './uv-selection-geometry.mjs';
import {paintChannels,effectiveValues} from './paint-channels.mjs';
import {Vector3} from 'three';
import {orientProjector} from './chromove-decal-chart.mjs';
import {setSelectValue} from './paint-select.mjs';
import {brushTipDefaults} from './material-graph.mjs';
import {brushChannelKey,materialBrushChannels,readBrushChannels} from './material-brush-channels.mjs';
import {brushInputBuffer,prepareMoveKernel,recordBrushInput,recordMaterialBrushStamp,sampleMaterialBrushSegment,thinBrushHistory} from './image-move-kernel.mjs';

await prepareMoveKernel();

const $=id=>document.getElementById(id);
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const vec=v=>new Vector3(...v);
const maxStrokeBreaks=64;

export function createSurfaceTools({viewport,onBlocked,host,uvHost,context,preview,commit,place,sample,isHandHeld,uvClip,swapInk,
  onIdle=()=>{},onStrokeLimit=message=>{document.getElementById('status').textContent=message;},elements=null,settingsKey:customKey=null,preserveUnavailableMode=false,stickySample=false,sampleAnyLayer=false,
  cloneTool=()=>null,uvBounds=null,uvPixelScale=()=>1}){
  const $=id=>elements?.[id]||document.getElementById(id);
  const gizmo=$('projector-gizmo');
  const radiusInput=$('brush-radius'),brushCursor=$('brush-cursor');
  const mirrorButton=$('brush-mirror'),mirrorCursor=$('mirror-cursor');
  const uvCanvas=$('live-uv'),uvCursor=$('uv-brush-cursor'),uvRadius=$('brush-uv-radius');
  const pressureControl=$('brush-uv-pressure'),presetControl=$('brush-preset');
  const hardness=$('brush-hardness'),opacity=$('brush-opacity'),eraseControl=$('brush-erase');
  const flow=elements?.['brush-flow'],spacingControl=elements?.['brush-spacing'];
  const pressureSize=elements?.['brush-pressure-size'],smoothing=elements?.['brush-smoothing'];
  const drawingBrush=!!flow;
  const uvBrushRadius=()=>Number(uvRadius.value)*uvPixelScale()/4096;
  const tipControls=drawingBrush?Object.fromEntries(Object.keys(brushTipDefaults).map(key=>[key,elements['brush-'+key]])):{};
  let tipAsset='',textureAsset='';
  const tipNotice=drawingBrush||uvHost.classList.contains('editor-image-stage')?document.createElement('output'):null;
  if(tipNotice){
    tipNotice.className='document-brush-tip-readout';tipNotice.hidden=true;
    tipNotice.setAttribute('aria-label','笔尖调节');
    uvHost.append(tipNotice);
  }
  const sliders=[radiusInput,uvRadius,hardness,opacity];
  const savedControls=[...sliders,pressureControl,...(drawingBrush?[flow,spacingControl,pressureSize,smoothing,...Object.values(tipControls)]:[])];
  const factor=control=>control.hasAttribute('data-brush-percent')?100:1;
  const amount=control=>Number(control.value)/factor(control);
  function brushTip(assets=context().brushAssets){
    if(!drawingBrush)return null;
    const angle=amount(tipControls.tipAngle),roundness=amount(tipControls.roundness)/100;
    const scatter=amount(tipControls.scatter)/100,grain=amount(tipControls.grain)/100;
    const image=tipAsset&&Object.hasOwn(assets??{},tipAsset),texture=grain&&textureAsset&&Object.hasOwn(assets??{},textureAsset);
    return roundness<1||scatter||grain||image?{angle,roundness,scatter,grain,...(image?{tipAsset}:{}),...(texture?{textureAsset}:{})}:null;
  }
  // Keep the requested preset radius across document changes. Only the
  // active toolbar and brush use the range representable in the current grid.
  let radiusScale,requestedRadius=amount(uvRadius);
  const readControl=control=>drawingBrush&&control===uvRadius?requestedRadius:control.type==='checkbox'?control.checked:amount(control);
  const writeControl=(control,value)=>{
    if(drawingBrush&&control===uvRadius)requestedRadius=clamp(value,.5,2048);
    if(control.type==='checkbox')control.checked=value;
    else control.value=clamp(value*factor(control),Number(control.min),Number(control.max));
  };
  const adjustUVRadius=value=>writeControl(uvRadius,clamp(value,Number(uvRadius.min),Number(uvRadius.max)));
  function syncDrawingRadius(){
    const scale=uvPixelScale();
    if(scale===radiusScale)return;
    radiusScale=scale;
    const [min,max]=drawingBrushLimits(scale);
    uvRadius.min=min;uvRadius.max=max;
    writeControl(uvRadius,requestedRadius);
    $('brush-uv-size').textContent=uvRadius.value+' px';
    syncPreset();
  }
  const initialControls=savedControls.map(readControl);
  const settingsKey=customKey||'arachne-paint-brush-v1';
  let profile=drawingBrush&&eraseControl.checked?'eraser':'paint',brushAnchor=null;
  const profileKey=()=>settingsKey+(profile==='paint'?'':':'+profile);
  let mode='orbit',beforeSample='orbit',gesture=null,tipGesture=null,mirrorX=false,hover=null,hoverFrame=null,uvHover=null;
  const repairMode=()=>['clone','heal','spot'].includes(mode);
  const brushMode=()=>mode==='paint'||mode==='mask'||repairMode();
  const pixelBrush=()=>mode==='paint'||repairMode();
  const pixelAnchorKey=(project,document,layer,target,erase)=>JSON.stringify([project,document,layer,target,erase]);
  function adoptBrushLayer(source,id){
    if(brushAnchor?.key===pixelAnchorKey(source.id,source.documentId,source.layerId,'material',false))
      brushAnchor.key=pixelAnchorKey(source.id,source.documentId,id,'material',false);
  }
  const canInk=state=>state.layer?.kind==='paint'||(mode==='paint'&&state.newPixel&&!eraseControl.checked);
  function lineAnchor(state,key){
    if(!key||key!==brushAnchor?.key)return null;
    // Inspect only the latest mark in this document or the last pending dab.
    // Never carry a discarded point across undo, a fill, a transform or a cut.
    const tail=state.brushTail?.();
    if(!tail||tail.clone||(!state.maskTarget&&!!tail.erase!==eraseControl.checked))return null;
    const point=tail.stamps?.at(-1);
    if(!point)return null;
    if(!state.maskTarget||(!state.layer.maskTransform&&!state.layer.maskWarpSteps?.length))return point;
    const mapped=mapImageMaskPoint(state.layer,tail,point.slice(0,2));
    return mapped?.every(n=>n>=0&&n<=1)?[...mapped,...point.slice(2)]:null;
  }
  let lineGuide=null;
  function shiftPreview(held){
    if(uvHover&&uvHover.shift!==held){
      uvHover.shift=held;
      if(held)refreshUVCursor();
      else if(lineGuide)lineGuide.hidden=true;
    }
  }
  function previewLine(state,canvas,bounds,x,y){
    const target=pixelBrush()?'material':'mask';
    const anchor=lineAnchor(state,pixelAnchorKey(state.id,state.imageDocumentId,state.layer.id,target,eraseControl.checked));
    if(!anchor)return false;
    const [ax,ay]=canvas.toLocal(bounds)(anchor);
    const dx=x-bounds.left-ax,dy=y-bounds.top-ay,distance=Math.hypot(dx,dy);
    if(distance<2)return false;
    if(!lineGuide){
      lineGuide=document.createElement('span');
      lineGuide.className='document-brush-line';lineGuide.setAttribute('aria-hidden','true');
      uvHost.append(lineGuide);
    }
    lineGuide.style.width=distance+'px';
    lineGuide.style.transform=`translate(${ax}px,${ay}px) rotate(${Math.atan2(dy,dx)}rad)`;
    if(lineGuide.hidden)lineGuide.hidden=false;
    return true;
  }
  uvCursor.hidden=true;
  uvCursor.setAttribute('aria-hidden','true');

  function syncPreset(){
    const match=Object.entries(presets).find(([,values])=>values.every((value,i)=>value===amount(sliders[i])));
    const next=match?.[0]||'';
    if(presetControl.value!==next)setSelectValue(presetControl,next);
  }
  function saveBrush(){
    const settings=Object.fromEntries(savedControls.map(control=>[control.id||control.dataset.brushSetting,readControl(control)]));
    try{localStorage.setItem(profileKey(),JSON.stringify({...settings,mirrorX,...(drawingBrush?{tipAsset,textureAsset}:{})}));}catch{}
    syncPreset();
  }
  function restoreBrush(){
    savedControls.forEach((control,index)=>writeControl(control,initialControls[index]));
    tipAsset=textureAsset='';
    mirrorX=false;
    try{
      const settings=JSON.parse(localStorage.getItem(profileKey()));
      if(settings&&typeof settings==='object'){
        for(const control of savedControls){
          const value=settings[control.id||control.dataset.brushSetting];
          if(control.type==='checkbox'?typeof value==='boolean':Number.isFinite(value))writeControl(control,value);
        }
        mirrorX=settings.mirrorX===true;
        if(drawingBrush){
          tipAsset=typeof settings.tipAsset==='string'?settings.tipAsset:'';
          textureAsset=typeof settings.textureAsset==='string'?settings.textureAsset:'';
        }
      }
    }catch{}
    mirrorButton.setAttribute('aria-pressed',String(mirrorX));
    uvRadius.oninput();
    syncPreset();
  }

  function hideSurfaceCursors(){
    hover=null;brushCursor.hidden=mirrorCursor.hidden=true;
  }
  function setUVCursorVisible(visible){
    uvCursor.hidden=!visible;
    if(!visible&&lineGuide)lineGuide.hidden=true;
    uvHost.toggleAttribute('data-uv-brush-cursor',visible);
  }
  function clearUVCursor(){
    uvHover=null;
    if(tipGesture){drawTipGesture();return;}
    setUVCursorVisible(false);
    if(repairMode())cloneTool()?.track(null);
  }
  function hideCursors(){
    hideSurfaceCursors();
    clearUVCursor();
  }
  function toggleMirror(){
    if(!brushMode()||gesture)return;
    mirrorX=!mirrorX;
    mirrorButton.setAttribute('aria-pressed',String(mirrorX));
    scheduleCursors();
    saveBrush();
  }
  mirrorButton.onclick=toggleMirror;
  function adjustRadius(direction,uv=false){
    if(!brushMode()||gesture||tipGesture)return false;
    if(uv){
      const value=Number(uvRadius.value);
      adjustUVRadius(value+direction*Math.max(1,Math.round(value*.15)));
      uvRadius.oninput();
      saveBrush();
      return true;
    }
    const value=Number(radiusInput.value);
    const delta=Math.max(.01,Math.round(value*.15*100)/100);
    radiusInput.value=clamp(value+direction*delta,Number(radiusInput.min),Number(radiusInput.max)).toFixed(2);
    scheduleCursors();saveBrush();return true;
  }
  radiusInput.oninput=scheduleCursors;
  uvRadius.oninput=event=>{
    if(drawingBrush&&event)adjustUVRadius(amount(uvRadius));
    $('brush-uv-size').textContent=uvRadius.value+' px';
    refreshUVCursor();
  };
  for(const control of savedControls)control.addEventListener('change',saveBrush);
  for(const control of Object.values(tipControls))control.addEventListener('input',()=>refreshUVCursor());
  presetControl.onchange=()=>{
    const name=presetControl.value;
    if(!Object.hasOwn(presets,name))return;
    presets[name].forEach((value,i)=>writeControl(sliders[i],value));
    uvRadius.oninput();
    scheduleCursors();
    saveBrush();
  };
  restoreBrush();
  function uvPoint(x,y,coordinates=canvasCoordinates(uvCanvas),bounds=uvBounds?.()??[0,0,1,1]){
    const [u,v]=coordinates.fromClient(x,y);
    const [left,top,right,bottom]=bounds;
    return u>=left&&u<=right&&v>=top&&v<=bottom?[u,v]:null;
  }
  function trackUVCursor(event,x=event.clientX,y=event.clientY,defer=false){
    uvHover={x,y,buttons:event.buttons,shift:event.shiftKey,sampling:event.altKey,penPressure:event.pointerType==='pen'?event.pressure:null,overControls:uvControl(event)};
    if(!defer)refreshUVCursor(gesture?.state);
  }
  function refreshUVCursor(state){
    if(tipGesture){drawTipGesture();return;}
    if(!uvHover||!brushMode())return setUVCursorVisible(false);
    state??=context();
    const {x,y,buttons,sampling,penPressure,overControls}=uvHover;
    if(!state.uvEnabled||!state.layer?.visible||state.layer.locked||
       (pixelBrush()&&!canInk(state))||isHandHeld()||
       (buttons&&!gesture?.uv)||overControls){
      if(repairMode())cloneTool()?.track(null);
      return setUVCursorVisible(false);
    }
    const canvasBounds=canvasCoordinates(uvCanvas),bounds=uvHost.getBoundingClientRect();
    const point=uvPoint(x,y,canvasBounds);
    if(repairMode())cloneTool()?.track(point,gesture?.stroke?.clone?.offset,sampling);
    if(!point||sampling||x<bounds.left||x>bounds.right||y<bounds.top||y>bounds.bottom)
      return setUVCursorVisible(false);
    const line=drawingBrush&&uvHover.shift&&!gesture&&!buttons&&!repairMode()&&previewLine(state,canvasBounds,bounds,x,y);
    if(!line&&lineGuide&&!lineGuide.hidden)lineGuide.hidden=true;
    const radius=gesture?.uv?gesture.stroke.radius:uvBrushRadius();
    const scale=gesture?.uv&&drawingBrush&&pressureSize.checked&&penPressure!==null?Math.max(.05,penPressure):1;
    const diameter=2*radius*scale*canvasBounds.width;
    setTipOutline(canvasBounds,diameter,gesture?.stroke.tip??brushTip());
    uvCursor.toggleAttribute('data-small',diameter<6);
    uvCursor.style.left=x-bounds.left+'px';
    uvCursor.style.top=y-bounds.top+'px';
    setUVCursorVisible(true);
  }
  function setTipOutline(coordinates,diameter,tip){
    const [width,height,angle]=drawingBrush
      ?imageBrushOutline(coordinates.height/coordinates.width,tip?.roundness??1,tip?.angle??0):[1];
    uvCursor.style.setProperty('--brush-diameter',Math.max(3,diameter*width)+'px');
    if(!drawingBrush)return;
    uvCursor.style.setProperty('--brush-tip-height',Math.max(3,diameter*height)+'px');
    uvCursor.style.setProperty('--brush-tip-angle',coordinates.direction(angle)+'deg');
  }
  function uvControl(event){return event.target.closest('.uv-controls,#uv-wipe-control');}
  function showCursor(node,point,anchor,radius){
    const right=vec(viewport.viewFrame().right);
    const edge=viewport.screenPoint(vec(point).addScaledVector(right,radius).toArray())||
      viewport.screenPoint(vec(point).addScaledVector(right,-radius).toArray());
    const diameter=edge?2*Math.hypot(edge[0]-anchor[0],edge[1]-anchor[1]):2*host.clientWidth;
    node.style.setProperty('--brush-diameter',Math.max(5,diameter)+'px');
    node.style.left=anchor[0]+'px';node.style.top=anchor[1]+'px';
    node.hidden=false;
  }
  function updateCursors(event){
    if(!brushMode()||gesture||event.buttons||!event.target.matches('canvas')){
      hideSurfaceCursors();return;
    }
    hover=[event.clientX,event.clientY];
    scheduleCursors();
  }
  function scheduleCursors(){
    if(hoverFrame!==null)return;
    hoverFrame=requestAnimationFrame(()=>{
      hoverFrame=null;brushCursor.hidden=mirrorCursor.hidden=true;
      const state=context();
      if(!hover||!state.enabled||state.strokeEnabled===false||!state.layer?.visible||state.layer.locked||(mode==='paint'&&state.layer.kind!=='paint'))return;
      const hit=viewport.pickTargetUV(...hover);
      if(!hit)return;
      const radius=Number(radiusInput.value),source=viewport.screenPoint(hit.point);
      if(source)showCursor(brushCursor,hit.point,source,radius);
      if(!mirrorX||Math.abs(hit.point[0])<.0005)return;
      const point=[-hit.point[0],hit.point[1],hit.point[2]];
      const normal=[-hit.normal[0],hit.normal[1],hit.normal[2]];
      const anchor=viewport.screenPoint(point);
      if(!anchor)return;
      const bounds=host.getBoundingClientRect();
      const counterpart=viewport.pickTargetUV(bounds.left+anchor[0],bounds.top+anchor[1]);
      const tolerance=Math.min(.02,radius*.15);
      if(!counterpart||vec(counterpart.point).distanceTo(vec(point))>tolerance||
         vec(counterpart.normal).dot(vec(normal))<.6)return;
      showCursor(mirrorCursor,point,anchor,radius);
    });
  }

  function render(){
    if(drawingBrush)syncDrawingRadius();
    const state=context(),{layer,enabled,uvEnabled}=state;
    const writable=layer&&!layer.locked&&!state.busy,canSample=!!layer&&!state.busy&&(sampleAnyLayer||(writable&&layer.kind==='paint'));
    const unavailable=(pixelBrush()&&(!writable||!canInk(state)))||
      (mode==='sample'&&!canSample)||
      (['mask','fill'].includes(mode)&&!writable);
    if(unavailable&&!preserveUnavailableMode)mode='orbit';
    if((!enabled&&!uvEnabled)||!brushMode()||unavailable)hideSurfaceCursors();
    refreshUVCursor(state);
    uvHost.toggleAttribute('data-brushing',uvEnabled&&!!layer?.visible&&!unavailable&&(brushMode()||mode==='sample'));
    host.dataset.tool=mode;
    const activeTool=state.imageTool??mode;
    for(const tool of ['orbit','paint','mask','fill','sample']){
      const pressed=activeTool===tool||state.imageTool==='mask'&&tool==='paint';
      $('surface-'+tool).setAttribute('aria-pressed',String(pressed));
    }
    if(uvHost.matches('[data-text-placement],[data-gradient-tool],[data-shape-tool],[data-fill-tool]')||
       uvHost.dataset.selectionTool&&uvHost.dataset.selectionTool!=='none')$('surface-orbit').setAttribute('aria-pressed','false');
    $('surface-paint').disabled=!writable||layer.kind!=='paint'&&!state.maskTarget&&!state.newPixel;
    const erasing=brushMode()&&$('brush-erase').checked;
    $('uv-eraser-tool').disabled=!writable||!state.maskTarget&&(layer.kind!=='paint'||drawingBrush&&!!layer.alphaLocked);
    $('uv-eraser-tool').setAttribute('aria-pressed',String(erasing));
    if((uvEnabled||state.imageTool)&&erasing)for(const id of ['surface-paint','surface-mask'])$(id).setAttribute('aria-pressed','false');
    $('surface-sample').hidden=(!sampleAnyLayer&&layer?.kind!=='paint')||state.maskTarget;
    $('surface-sample').disabled=!canSample;
    if(state.brushColor||layer?.values?.color)$('brush-ink-color').value=state.brushColor||layer.values.color;
    $('surface-mask').disabled=$('surface-fill').disabled=!writable;
    $('surface-brush').hidden=!brushMode();
    $('surface-material').hidden=mode!=='paint';
    $('surface-mask-ink').hidden=!['mask','fill'].includes(mode);
    $('surface-fill-region').hidden=mode!=='fill';
    $('surface-hint').textContent=mode==='sample'?(stickySample?'点击取样':'点击取样 · Esc 返回'):
      mode==='place'?'点选机体表面放置贴花 · Esc 取消':
      mode==='fill'?'点击表面填充 · X 切换遮盖与恢复':'';
    const projector=gesture?.projector||layer?.projector;
    const anchor=projector&&layer.projectionCurrent!==false&&enabled&&writable&&mode==='orbit'&&
      (gesture?.projector||vec(viewport.viewFrame().normal).dot(vec(projector.normal))>-.25)&&viewport.screenPoint(projector.center);
    gizmo.hidden=!anchor;
    if(anchor){
      gizmo.style.left=anchor[0]+'px';
      gizmo.style.top=anchor[1]+'px';
    }
  }
  function setMode(next){
    if(next==='sample'&&!stickySample){
      if(mode==='sample')next=beforeSample;
      else beforeSample=mode;
    }
    const nextProfile=['clone','heal','spot'].includes(next)?next:eraseControl.checked?'eraser':'paint';
    if(drawingBrush&&profile!==nextProfile){
      profile=nextProfile;
      restoreBrush();
    }
    mode=next;render();
  }
  function cancel({preserveMode=false}={}){
    const prior=gesture;
    if(prior?.previewFrame)cancelAnimationFrame(prior.previewFrame);
    gesture=null;
    const adjusting=finishTipGesture(false);
    clearUVCursor();
    if(preserveMode)render();else setMode(mode==='sample'?beforeSample:'orbit');
    if(prior){preview(null,prior.state);onIdle();}
    return !!prior||adjusting;
  }
  function projectorAt(hit){
    const view=viewport.viewFrame();
    const normal=vec(view.normal).normalize(),up=vec(view.up).normalize();
    const size=hit.extent?clamp(hit.extent*.31,.02,4):clamp(view.radius*.16,.1,4);
    return orientProjector(hit,{center:hit.point,normal:normal.toArray(),up:up.toArray(),size,
      depth:Math.max(.005,size*.16),maxAngle:60,rotation:0});
  }
  function stamp(g,x,y,pressure,coordinates,finish=false){
    const {stamps,radius}=g.stroke;
    if(g.stampLimit)return;
    const hit=g.uv?{point:uvPoint(x,y,coordinates)}:viewport.pickTargetUV(x,y);
    if(!hit?.point)return;
    const sample=recordMaterialBrushStamp(hit.point,hit.normal,stamps.at(-1),pressure,radius,finish);
    if(!g.uv)g.pendingWorldHit=!sample;
    if(!sample)return;
    // Shift-click prepends the previous contact when the stroke is committed.
    if(stamps.length+(g.anchor?1:0)>=materialStampLimit){
      g.stampLimit=true;
      onStrokeLimit('单笔采样已达上限，请抬笔后继续绘制');
      return;
    }
    stamps.push(sample);
  }
  function drawingSamples(g,events,x,y,pressure,finish=false){
    if(g.breakLimit)return false;
    const coordinates=canvasCoordinates(uvCanvas);
    const bounds=uvBounds?.()??[0,0,1,1];
    function point(x,y,value){
      const [u,v]=uvPoint(x,y,coordinates,bounds)??[NaN,NaN];
      return [u,v,value??NaN];
    }
    const points=events.map(sample=>point(sample.clientX,sample.clientY,pressure===null?null:penPressure(sample.pressure)));
    points.push(point(x,y,pressure));
    const result=recordBrushInput(points,g.smoothPoint,g.stroke.stamps.at(-1),g.lifted,g.anchor?0:g.smoothing||0,finish);
    g.smoothPoint=result.smooth;
    g.lifted=result.lifted;
    let breakpoint=0;
    for(const [index,sample] of result.stamps.entries()){
      const {stamps}=g.stroke;
      const start=result.breaks[breakpoint]===index;
      if(start&&g.stroke.breaks.length>=maxStrokeBreaks){
        // Never bridge disconnected paths when the stored format is full.
        g.breakLimit=true;
        g.lifted=true;
        onStrokeLimit();
        return index>0;
      }
      // Only the first sample of a stationary path paints. Keep its peak
      // pressure and the latest pressure for interpolation once the pen moves.
      if(!start&&sample.length===3&&stamps.length){
        const first=g.stroke.breaks.at(-1)??0,head=stamps[first],last=stamps.at(-1);
        if(stamps.length<=first+2&&head[0]===sample[0]&&head[1]===sample[1]&&
           last[0]===sample[0]&&last[1]===sample[1]){
          stamps.length=first+1;
          if(sample[2]>=head[2]){
            stamps[first]=sample;
            continue;
          }
        }
      }
      if(stamps.length>=2048)Object.assign(g.stroke,thinBrushHistory(stamps,g.stroke.breaks));
      if(start){
        breakpoint++;
        if(g.stroke.stamps.length)g.stroke.breaks.push(g.stroke.stamps.length);
      }
      g.stroke.stamps.push(sample);
    }
    return result.stamps.length>0;
  }
  function pauseDrawing(){
    if(!gesture?.isDrawing||gesture.stroke.breaks.length>=maxStrokeBreaks)return false;
    gesture.lifted=true;
    gesture.smoothPoint=null;
    gesture.anchor=null;
    gesture.axisStart=null;
    gesture.axis=undefined;
    return true;
  }
  function strokeOp(g,finished=false){
    const {breaks,...stroke}=g.stroke;
    const snapshot={...stroke,stamps:finished?stroke.stamps:stroke.stamps.slice()};
    if(breaks?.length)snapshot.breaks=finished?breaks:breaks.slice();
    if(g.isDrawing)snapshot[brushInputBuffer]=stroke.stamps;
    return {op:'stroke',id:g.layerId,target:g.target,stroke:snapshot};
  }
  function scheduleStrokePreview(g){
    if(g.previewFrame)return;
    g.previewFrame=requestAnimationFrame(()=>{
      g.previewFrame=0;
      if(gesture===g){
        if(g.previewDirty){g.previewDirty=false;preview(strokeOp(g),g.state);}
        if(g.uv)refreshUVCursor(g.state);
      }
    });
  }
  function transformOp(g){
    return {op:'update',id:g.layerId,patch:{projector:g.projector}};
  }
  function strokeInk(layer,target,state=context()){
    if(target==='mask')return {value:state.maskValue??Number($('brush-ink').value)};
    const sampled=state.sampledMaterial;
    const channels=state.brushMaterial&&!sampled&&!drawingBrush
      ?materialBrushChannels(layer.channels,readBrushChannels(brushChannelKey(state.id,state.brushMaterial,layer.id)))
      :Object.fromEntries(paintChannels.map(name=>[name,layer.channels[name]===true&&(!!sampled||($('brush-'+name)?.checked??true))]));
    if(!Object.values(channels).some(Boolean)){
      if(state.brushMaterial)$('status').textContent='请在材质属性中启用图层通道并选择笔刷写入通道';
      return null;
    }
    const values=sampled||{...effectiveValues(layer.values),color:state.brushColor||layer.values.color};
    return {values,channels,erase:eraseControl.checked};
  }
  function fillUV(rect,target,maskValue,shape={},options={}){
    const state=context();
    if(!state.uvEnabled||!state.layer?.visible||state.layer.locked||target==='material'&&state.layer.kind!=='paint')return null;
    const params=target==='mask'?{value:maskValue}:strokeInk(state.layer,target,state);
    if(!params)return null;
    if(target==='material')params.erase=false;
    if(target==='material'&&options.color)params.values={...params.values,color:options.color};
    return {op:'stroke',id:state.layer.id,target,stroke:{
      uv:true,rect,...shape,opacity:options.opacity??amount(opacity),...params}};
  }
  function beginStroke(event,uv=false,state=context()){
    if(!(uv?state.uvEnabled:state.enabled)||state.strokeEnabled===false||!state.layer||state.layer.locked||!brushMode()||(pixelBrush()&&!canInk(state))||state.layer.visible===false){
      if(!uv&&brushMode()&&onBlocked){event.preventDefault();event.stopImmediatePropagation();onBlocked(event,state);}
      return;
    }
    const target=pixelBrush()?'material':'mask',params=strokeInk(state.layer,target,state);
    if(!params)return;
    const isDrawing=uv&&drawingBrush;
    const tip=isDrawing?brushTip(state.brushAssets):null;
    if(isDrawing&&(amount(opacity)===0||target==='material'&&params.erase&&state.layer.alphaLocked))return;
    const clone=repairMode()?cloneTool()?.prepare(uvPoint(event.clientX,event.clientY),state):null;
    if(repairMode()&&!clone)return;
    const clip=uv?uvClip():null;
    const sizePressure=isDrawing&&pressureSize.checked;
    const pressure=event.pointerType==='pen'&&(pressureControl.checked||sizePressure)?penPressure(event.pressure):null;
    const anchorKey=isDrawing&&!clone?pixelAnchorKey(state.id,state.imageDocumentId,state.layer.id,target,eraseControl.checked):null;
    gesture={started:recordedGesture&&performance.now(),pointer:event.pointerId,state,layerId:state.layer.id,target,uv,x:event.clientX,y:event.clientY,pressure,
      isDrawing,anchorKey,smoothing:isDrawing?Math.max(Number(smoothing.value),studio.stabilizer):0,
      anchor:event.shiftKey?lineAnchor(state,anchorKey):null,
      axisStart:uv&&event.shiftKey?[event.clientX,event.clientY]:null,
      stroke:{radius:uv?uvBrushRadius():Number(radiusInput.value),hardness:amount(hardness),
        opacity:amount(opacity),stamps:[],
        ...(isDrawing?{flow:amount(flow),spacing:amount(spacingControl),breaks:[],
          ...(!clone&&state.symmetry?{symmetry:state.symmetry}:{}),
          ...(!clone&&target==='material'&&!params.erase&&state.brushBlend&&state.brushBlend!=='normal'
            ?{brushBlend:state.brushBlend}:{})}:{}),
        ...(tip?{tip:{...tip,seed:tip.scatter?crypto.getRandomValues(new Uint32Array(1))[0]:0}}:{}),
        ...(pressure!==null&&sizePressure?{pressureMode:pressureControl.checked?'both':'size'}:{}),
        ...(clone?{clone}:{}),
        ...(uv?{uv:true,...clip}:mirrorX?{mirrorX}:{}),...params}};
    if(!uv)hideCursors();
    if(isDrawing)drawingSamples(gesture,[],event.clientX,event.clientY,pressure);
    else stamp(gesture,event.clientX,event.clientY,pressure??NaN);
    if(!uv&&onBlocked&&!gesture.stroke.stamps.length){
      gesture=null;event.preventDefault();event.stopImmediatePropagation();onBlocked(event,state);return;
    }
    if(gesture.stroke.stamps.length){
      const operation=strokeOp(gesture);
      if(gesture.anchor)operation.stroke.stamps.unshift(gesture.anchor);
      preview(operation,state);
    }
    if(uv)trackUVCursor(event);
    event.target.focus({preventScroll:true});
    event.target.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopImmediatePropagation();
  }
  function drawTipGesture(){
    if(lineGuide&&!lineGuide.hidden)lineGuide.hidden=true;
    const bounds=uvHost.getBoundingClientRect(),coordinates=canvasCoordinates(uvCanvas);
    const x=tipGesture.x-bounds.left,y=tipGesture.y-bounds.top;
    setTipOutline(coordinates,2*uvBrushRadius()*coordinates.width,brushTip());
    uvCursor.style.setProperty('--brush-hardness',Math.round(100*amount(hardness))+'%');
    uvCursor.removeAttribute('data-small');uvCursor.setAttribute('data-tip-adjust','');
    uvCursor.style.left=x+'px';uvCursor.style.top=y+'px';
    setUVCursorVisible(true);
    const label=tipNotice.textContent=`半径 ${uvRadius.value} px · 硬度 ${Math.round(amount(hardness)*100)}%`;
    if(tipNotice.getAttribute('aria-label')!==label)tipNotice.setAttribute('aria-label',label);
    tipNotice.style.left=clamp(x+16,4,Math.max(4,bounds.width-160))+'px';
    tipNotice.style.top=clamp(y+16,4,Math.max(4,bounds.height-32))+'px';
    tipNotice.hidden=false;
  }
  function startTipGesture(event){
    tipGesture={pointer:event.pointerId,x:event.clientX,y:event.clientY,radius:amount(uvRadius),savedRadius:readControl(uvRadius),hardness:amount(hardness)};
    tipGesture.motion=relativeMotion(event);
    tipGesture.releaseKeys=adjustmentKeys(uvHost,commit=>{finishTipGesture(commit);onIdle();});
    uvHover=null;
    event.target.focus({preventScroll:true});
    uvHost.setPointerCapture(event.pointerId);
    drawTipGesture();
    event.preventDefault();event.stopImmediatePropagation();
  }
  function moveTipGesture(event){
    const {dx,dy}=tipGesture.motion(event);
    adjustUVRadius(Math.round(tipGesture.radius*Math.exp(dx/105)));
    writeControl(hardness,Math.round((tipGesture.hardness-dy/160)*100)/100);
    uvRadius.oninput();
    event.preventDefault();event.stopImmediatePropagation();
  }
  function finishTipGesture(commit){
    const current=tipGesture;
    if(!current)return false;
    tipGesture=null;current.releaseKeys();
    if(uvHost.hasPointerCapture(current.pointer))uvHost.releasePointerCapture(current.pointer);
    uvCursor.removeAttribute('data-tip-adjust');
    tipNotice.hidden=true;
    if(commit)saveBrush();
    else{writeControl(uvRadius,current.savedRadius);writeControl(hardness,current.hardness);}
    uvRadius.oninput();clearUVCursor();
    return true;
  }
  function beginUV(event){
    if(gesture||tipGesture||isHandHeld()||uvControl(event)||event.target?.closest?.('.document-rulers,.document-guide-line'))return;
    const state=context();
    if(!state.uvEnabled)return;
    const uv=uvPoint(event.clientX,event.clientY);
    if(!uv)return;
    const adjust=event.button===2&&(event.ctrlKey||event.metaKey||event.altKey)||event.button===0&&event.ctrlKey&&event.altKey;
    if(tipNotice&&brushMode()&&state.layer?.visible&&!state.layer.locked&&adjust){
      startTipGesture(event);
      return;
    }
    if(event.button!==0)return;
    if((mode==='clone'||mode==='heal')&&event.altKey&&state.layer?.kind==='paint'&&!state.layer.locked){
      cloneTool()?.pick(uv,state);
      event.target.focus({preventScroll:true});
      event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    if(mode==='sample'||event.altKey&&mode==='paint'){
      if(state.layer&&(sampleAnyLayer||(state.layer.kind==='paint'&&!state.layer.locked))&&sample({u:uv[0],v:uv[1]},state)&&mode==='sample'&&!stickySample)setMode(beforeSample);
      event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    if(!event.altKey)beginStroke(event,true,state);
  }
  function begin(event){
    if(event.button!==0||event.altKey||gesture||!event.target.matches('canvas'))return;
    if(mode==='sample'){
      const state=context();
      if(state.enabled&&state.layer?.kind==='paint'&&!state.layer.locked){
        const hit=viewport.pickTargetUV(event.clientX,event.clientY);
        if(hit&&sample(hit,state)&&!stickySample)setMode(beforeSample);
      }
      event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    if(mode==='fill'){
      const state=context();
      if(!state.enabled||state.strokeEnabled===false||!state.layer?.visible||state.layer.locked)return;
      event.target.focus({preventScroll:true});
      const hit=viewport.pickTargetUV(event.clientX,event.clientY);
      if(hit){
        const stroke={region:$('fill-region').value,hit:[...hit.point,...hit.normal],...strokeInk(state.layer,'mask',state),opacity:1};
        commit({op:'stroke',id:state.layer.id,target:'mask',stroke},state);
      }
      event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    if(mode!=='place'){beginStroke(event);return;}
    const state=context();
    if(!state.enabled)return;
    const hit=viewport.pickTargetUV(event.clientX,event.clientY);
    if(hit)place(projectorAt(hit),hit);
    event.preventDefault();event.stopImmediatePropagation();
  }
  function strokePosition(g,event){
    let x=event.clientX,y=event.clientY;
    if(g.axisStart){
      const [originX,originY]=g.axisStart,deltaX=x-originX,deltaY=y-originY;
      if(g.axis===undefined&&Math.hypot(deltaX,deltaY)>=2)g.axis=Math.abs(deltaX)>=Math.abs(deltaY)?'x':'y';
      if(g.axis!=='x')x=originX;
      if(g.axis!=='y')y=originY;
    }
    return [x,y];
  }
  function materialSamples(g,x,y,pressure,finish=false){
    const coordinates=g.uv?canvasCoordinates(uvCanvas):null;
    const spacing=coordinates?Math.max(.35,g.stroke.radius*coordinates.width*.35):3;
    const samples=sampleMaterialBrushSegment([g.x,g.y,g.pressure??NaN],[x,y,pressure??NaN],spacing,g.uv,finish);
    if(!samples.length)return false;
    const length=g.stroke.stamps.length;
    for(let i=0;i<samples.length&&!g.stampLimit;i+=3)
      stamp(g,samples[i],samples[i+1],samples[i+2],coordinates,finish&&i===samples.length-3);
    g.x=x;g.y=y;g.pressure=pressure;
    if(length!==g.stroke.stamps.length)g.previewDirty=true;
    return true;
  }
  function move(event){
    if(tipGesture?.pointer===event.pointerId){moveTipGesture(event);return;}
    const g=gesture;
    if(g?.pointer!==event.pointerId||g.isDrawing&&isHandHeld())return;
    let [x,y]=strokePosition(g,event);
    if(g.stroke&&!g.isDrawing&&studio.stabilizer){
      x+=(g.x-x)*studio.stabilizer/100;y+=(g.y-y)*studio.stabilizer/100;
    }
    const dx=x-g.x,dy=y-g.y;
    if(g.stroke){
      if(g.uv)trackUVCursor(event,x,y,true);
      if(g.isDrawing){
        const pressure=g.pressure===null?null:penPressure(event.pressure);
        const events=g.axisStart?[]:event.getCoalescedEvents?.()||[];
        if(g.anchor&&Math.hypot(event.clientX-g.x,event.clientY-g.y)>=3)g.anchor=null;
        const added=!g.anchor&&drawingSamples(g,events,x,y,pressure);
        g.pressure=pressure;
        if(added)g.previewDirty=true;
        scheduleStrokePreview(g);
        event.preventDefault();event.stopImmediatePropagation();
        return;
      }
      const pressure=g.pressure===null?null:penPressure(event.pressure);
      g.contactPressure=pressure;
      if(!materialSamples(g,x,y,pressure)){if(g.uv)scheduleStrokePreview(g);return;}
      if(g.uv||g.previewDirty)scheduleStrokePreview(g);
    }else{
      const original=g.original;
      const patch={};
      if(g.tool==='move'){
        const hit=viewport.pickTargetUV(event.clientX-g.offset[0],event.clientY-g.offset[1]);
        if(hit)patch.center=hit.point;
        else return;
      }else if(g.tool==='scale')patch.size=clamp(original.size*Math.exp(dx/130),.02,40);
      else if(g.tool==='rotate')patch.rotation=clamp(original.rotation+dx,-36000,36000);
      else{
        const frame=viewport.viewFrame();
        const yaw=vec(frame.up).normalize(),pitch=vec(frame.right).normalize();
        const turn=v=>vec(v).applyAxisAngle(yaw,dx*.009).applyAxisAngle(pitch,dy*.009).normalize().toArray();
        patch.normal=turn(original.normal);patch.up=turn(original.up);
      }
      g.projector={...original,...patch};
      preview(transformOp(g),g.state);render();
    }
    event.preventDefault();event.stopImmediatePropagation();
  }
  function finish(event){
    if(tipGesture?.pointer===event.pointerId){
      finishTipGesture(event.type==='pointerup');onIdle();event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    const g=gesture;
    if(g?.pointer!==event.pointerId){
      if(event.currentTarget===uvHost&&event.type==='pointerup')trackUVCursor(event);
      return;
    }
    gesture=null;
    if(g.previewFrame)cancelAnimationFrame(g.previewFrame);
    if(g.uv){
      if(event.type==='pointerup')trackUVCursor(event);
      else clearUVCursor();
    }
    render();
    if(event.type==='pointerup'){
      if(g.stroke?.stamps.length){
        // Pointer-up can be ahead of the last move even without smoothing.
        // Keep contact pressure, since the release event reports zero.
        if(g.isDrawing&&!g.anchor&&!g.lifted&&!isHandHeld()){
          const last=g.stroke.stamps.at(-1);
          const [x,y]=strokePosition(g,event);
          drawingSamples(g,[],x,y,g.pressure===null?null:last[2]??g.pressure,true);
        }else if(!g.isDrawing&&(!g.uv||!isHandHeld())){
          const [x,y]=strokePosition(g,event);
          if(x!==g.x||y!==g.y||g.pendingWorldHit)materialSamples(g,x,y,g.contactPressure??g.pressure,true);
        }
        if(g.anchorKey){
          brushAnchor={key:g.anchorKey};
          if(g.anchor)g.stroke.stamps.unshift(g.anchor);
        }
        const operation=strokeOp(g,true);
        if(recordedGesture&&g.started!=null&&(g.state.pendingSample||g.uv&&!g.isDrawing))
          recordedGesture(null,'采样合并或 UV 编辑器笔触未录制');
        else if(recordedGesture&&g.started!=null){
          const target=g.isDrawing?'image.brush':'viewport.brush';
          recordedGesture({op:'stroke',target,writes:1,value:{
            plane:g.target,layer:g.layerId,document:g.state.imageDocumentId,
            duration:Math.round(performance.now()-g.started),brush:operation.stroke
          }});
        }
        commit(operation,g.state);
      }
      else if(g.projector!==undefined&&g.projector!==g.original)commit(transformOp(g),g.state);
    }else preview(null,g.state);
    onIdle(!!g.stroke);
    event.preventDefault();event.stopImmediatePropagation();
  }
  gizmo.addEventListener('pointerdown',event=>{
    const tool=event.target.dataset.projectTool;
    const state=context(),original=state.layer?.projector;
    if(event.button!==0||!tool||!state.enabled||!original||state.layer.locked||gesture)return;
    const anchor=viewport.screenPoint(original.center);
    const bounds=host.getBoundingClientRect();
    gesture={pointer:event.pointerId,state,layerId:state.layer.id,tool,original,projector:original,
      x:event.clientX,y:event.clientY,offset:[event.clientX-anchor[0]-bounds.left,event.clientY-anchor[1]-bounds.top]};
    event.target.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  host.addEventListener('pointerdown',begin,true);
  host.addEventListener('pointermove',move,true);
  host.addEventListener('pointermove',updateCursors,true);
  host.addEventListener('pointerleave',hideCursors);
  for(const name of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(name,finish,true);
  host.addEventListener('viewport-camera',()=>{hideCursors();render();});
  uvHost.addEventListener('pointerdown',beginUV,true);
  uvHost.addEventListener('pointermove',move,true);
  uvHost.addEventListener('pointerenter',event=>trackUVCursor(event));
  uvHost.addEventListener('pointermove',event=>{if(!gesture?.uv)trackUVCursor(event);},true);
  uvHost.addEventListener('pointerleave',clearUVCursor);
  if(tipNotice)uvHost.addEventListener('contextmenu',event=>{
    if(brushMode()&&(event.ctrlKey||event.metaKey||event.altKey||tipGesture))event.preventDefault();
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])uvHost.addEventListener(name,finish,true);
  const observer=new ResizeObserver(render);observer.observe(host);
  async function replayStroke({brush,plane,layer},play,signal,issue){
    const state=context(),uv=!!brush.uv;
    if(!(uv?state.uvEnabled:state.enabled)||state.strokeEnabled===false||gesture||state.layer?.id!==layer||
       state.layer.locked||!state.layer.visible||plane==='material'&&state.layer.kind!=='paint'&&(!state.newPixel||brush.erase||brush.clone)||
       (plane==='mask')!==!!state.maskTarget||state.pendingSample)
      throw Error('画笔目标不可用，请检查所选图层、蒙版及锁定状态');
    const op={op:'stroke',id:layer,target:plane,stroke:brush};
    let completed=false;
    try{
      const bounds=uv?canvasCoordinates(uvCanvas):host.getBoundingClientRect();
      await play(index=>{
        const pt=brush.stamps[index];
        // A preview must not see future samples or pen lifts.
        const partial={...brush,stamps:brush.stamps.slice(0,index+1)};
        if(brush.breaks)partial.breaks=brush.breaks.filter(n=>n<=index);
        preview({...op,stroke:partial},state);
        if(uv)return bounds.toLocal({left:0,top:0})(pt);
        const xy=viewport.screenPoint(pt);
        return xy&&[bounds.left+xy[0],bounds.top+xy[1]];
      });
      signal.throwIfAborted();
      const current=context();
      if(current.id!==state.id||current.revision!==state.revision||current.layer?.id!==layer||
        current.imageDocumentId!==state.imageDocumentId)throw Error('绘制目标已变化');
      issue();commit(op,state);completed=true;
    }finally{
      if(!completed)preview(null,state);
      onIdle(true);
    }
  }
  return {shiftPreview,adoptBrushLayer,replayStroke,dispose(){cancel();observer.disconnect();hideCursors();},render,setMode,cancel,projectorAt,toggleMirror,adjustRadius,fillUV,refreshUVCursor,pauseDrawing,isDrawing:()=>!!gesture?.isDrawing,isEditing:()=>!!gesture||!!tipGesture,
    getSettings:()=>({worldRadius:Number(radiusInput.value),uvRadius:readControl(uvRadius),hardness:amount(hardness),
      opacity:amount(opacity),pressure:pressureControl.checked,mirror:mirrorX,
      ...(drawingBrush?{pressureSize:pressureSize.checked,smoothing:amount(smoothing),flow:amount(flow),spacing:amount(spacingControl),
        tipAsset,textureAsset,...Object.fromEntries(Object.entries(tipControls).map(([key,control])=>[key,amount(control)]))}:{})}),
    setSettings(settings,{persist=true}={}){
      [settings.worldRadius,settings.uvRadius,settings.hardness,settings.opacity].forEach((value,index)=>writeControl(sliders[index],value));
      pressureControl.checked=settings.pressure;mirrorX=settings.mirror;
      if(drawingBrush){
        if(typeof settings.pressureSize==='boolean')pressureSize.checked=settings.pressureSize;
        if(typeof settings.tipAsset==='string')tipAsset=settings.tipAsset;
        if(typeof settings.textureAsset==='string')textureAsset=settings.textureAsset;
        for(const [key,control] of Object.entries({smoothing,flow,spacing:spacingControl,...tipControls}))
          if(Number.isFinite(settings[key]))writeControl(control,settings[key]);
      }
      mirrorButton.setAttribute('aria-pressed',String(mirrorX));uvRadius.oninput();if(persist)saveBrush();else syncPreset();render();
    },invertInk(){
    if(!['mask','fill'].includes(mode))return;
    if(swapInk){swapInk();return;}
    const ink=$('brush-ink');setSelectValue(ink,ink.value==='0'?'1':'0');
  }};
}
