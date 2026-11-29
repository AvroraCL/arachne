import {canvasCoordinates,canvasPoint,svgCanvasMatrix} from './image-canvas-coordinates.mjs';
import {uvShapePayload,maxUVFeather} from './uv-selection-region.mjs';
import {canvasUVRect,uvBounds,uvCorners,uvSelectionModes,selectionContours,selectionDragDelta,marqueeGeometry,combineUVSelections,offsetUVSelection,transformUVSelection,insideSelectionOutline} from './uv-selection-geometry.mjs';

const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const radians=degrees=>degrees*Math.PI/180;
const rotate=([x,y],angle)=>[x*Math.cos(angle)-y*Math.sin(angle),x*Math.sin(angle)+y*Math.cos(angle)];
const normalizeAngle=angle=>((angle+180)%360+360)%360-180;
const center=([left,top,right,bottom])=>[(left+right)/2,(top+bottom)/2];
const rectFrom=(a,b)=>[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
const shapePath=(rings,map)=>rings.map(ring=>'M'+ring.map(point=>map(point).join(',')).join(' L')+' Z').join(' ');
const resolution=4096;
const ellipseUnit=Array.from({length:192},(_,i)=>{
  const angle=2*Math.PI*i/192;
  return [(1+Math.cos(angle))/2,(1+Math.sin(angle))/2];
});
const ellipse=([left,top,right,bottom])=>ellipseUnit.map(([u,v])=>[
  clamp(left+u*(right-left),left,right),clamp(top+v*(bottom-top),top,bottom)
]);

function imageBounds(image){
  const [w,h]=image.size,unit=image.scale/Math.max(w,h);
  const halfWidth=w*unit*Math.abs(image.stretch[0])/2,halfHeight=h*unit*Math.abs(image.stretch[1])/2;
  return [image.x-halfWidth,image.y-halfHeight,image.x+halfWidth,image.y+halfHeight];
}

export function createUVSelection({pane,canvas,context,isHandHeld,activate,preview,commit,fillOperation,onTransformState=()=>{},
  selectionMode='replace',selectionFeather=0,onSelectionDisplay,onMode=()=>{},onError=()=>{},requestSelection,wandOptions,elements=null}) {
  const $=id=>elements?.[id]||document.getElementById(id);
  const overlay=$('uv-selection-overlay'), border=$('uv-selection-border'), handles=$('uv-selection-handles');
  const lassoBorder=$('uv-lasso-border');
  const baseBorder=elements?.['uv-selection-base'];
  for(const path of [lassoBorder,baseBorder])path?.setAttribute('vector-effect','non-scaling-stroke');
  const contourPaths=new WeakMap();
  function contourPath(selection,contours){
    if(!contourPaths.has(selection))contourPaths.set(selection,shapePath(contours,point=>point));
    return contourPaths.get(selection);
  }
  const modeControls=elements?.selectionModes||[];
  const inverseButton=elements?.['uv-selection-inverse'];
  const transformBoundaryButton=elements?.['uv-transform-boundary'];
  const featherControl=elements?.['uv-selection-feather'];
  const selectTool=$('uv-select-tool'),lassoTool=$('uv-lasso-tool'),transformTool=$('uv-transform-tool');
  const ellipseTool=elements?.['uv-ellipse-tool'];
  const polygonTool=elements?.['uv-polygon-tool'];
  const wandTool=elements?.['uv-wand-tool'],colorRangeTool=elements?.['uv-color-range-tool'];
  const options=$('uv-transform-options'), selectionOptions=$('uv-selection-options');
  const eraseButton=$('uv-selection-erase'), fillMaterial=$('uv-selection-fill-material'), fillMask=$('uv-selection-fill-mask');
  const maskValue=$('uv-selection-mask-value');
  const fields=[...options.querySelectorAll('[data-transform-field]')];
  const flipButtons=[$('uv-flip-x'),$('uv-flip-y')],copy=$('uv-transform-copy');
  const circles=['nw','ne','se','sw','rotate'].map(name=>{
    const circle=document.createElementNS('http://www.w3.org/2000/svg','circle');
    circle.dataset.handle=name;
    circle.setAttribute('r',name==='rotate'?'5':'4');
    handles.append(circle);
    return circle;
  });
  const traceAnchor=polygonTool?document.createElementNS('http://www.w3.org/2000/svg','circle'):null;
  if(traceAnchor){traceAnchor.classList.add('uv-polygon-anchor');traceAnchor.setAttribute('r','4');overlay.append(traceAnchor);}
  let tool='none',region=null,owner=null,draft=null,gesture=null,trace=null,lastDeselected=null,request=null;
  let combination=uvSelectionModes.includes(selectionMode)?selectionMode:'replace';
  let feather=featherControl&&Number.isInteger(selectionFeather)?clamp(selectionFeather,0,maxUVFeather):0;
  if(featherControl)featherControl.value=feather;
  let refinementUndo=[],refinementRedo=[],refinementRevision=null;
  const selecting=()=>['rect','ellipse','lasso','polygon','wand','colorRange'].includes(tool);
  const busySelection=()=>!!gesture||!!trace||!!request;
  const sameOwner=(a,b)=>!!a&&!!b&&a.projectId===b.projectId&&
    (a.imageDocumentId||b.imageDocumentId?a.imageDocumentId===b.imageDocumentId:a.id===b.id);
  const sameEditOwner=(a,b)=>sameOwner(a,b)&&a.id===b.id&&a.editTarget===b.editTarget;
  const assign=(next,state,preserveHistory=false)=>{
    if(!preserveHistory){refinementUndo=[];refinementRedo=[];refinementRevision=null;}
    region=next;owner=next?state:null;
  };
  const softened=next=>next&&feather?{...next,feather}:next;
  const selectedRegion=state=>sameOwner(owner,state)?region:null;
  const payload=value=>value?{rect:value.rect,...uvShapePayload(value)}:undefined;
  function stopRequest(){
    if(!request)return false;
    request.controller.abort();request=null;return true;
  }
  async function sample(spec,state=context(),before=selectedRegion(state),onResult){
    stopRequest();
    const task={state,controller:new AbortController(),clip:null};
    let finish;
    task.done=new Promise(resolve=>{finish=resolve;});
    request=task;render();
    try{
      const value=await requestSelection({...spec,previous:payload(before)},state,task.controller.signal);
      const current=context();
      if(request!==task||!sameEditOwner(state,current)||state.revision!==current.revision||!current.active)return false;
      if(!value&&onResult)throw Error('变换后的选区超出画布');
      if(spec.operation==='localEdge'){
        if(refinementRevision!==current.revision)refinementUndo=[];
        refinementRevision=current.revision;refinementUndo.push(before);refinementRedo=[];
        assign(value,current,true);
      }else assign(value,current);
      if(value)task.clip={clip:value.rect.slice(),...uvShapePayload(value)};
      onResult?.();return true;
    }catch(error){if(request===task&&error.name!=='AbortError')onError(error);return false;}
    finally{if(request===task){request=null;render();}finish(task.clip);}
  }
  function combine(before,next,mode,state){
    if(mode!=='replace'&&(before?.coverage||next?.coverage)){
      assign(before,state);
      void sample({source:'refine',operation:mode,candidate:payload(softened(next))},state,before);
      return;
    }
    assign(softened(combineUVSelections(before,next,mode)),state);
  }
  function point(event){
    return canvasPoint(canvas,event);
  }
  function selectionShift(selection,start,end){
    return selectionDragDelta(selection.rect,end[0]-start[0],end[1]-start[1],!!selection.coverage);
  }
  function currentSelection(){
    const selected=selectedRegion(context());
    return selected&&!selected.coverage&&gesture?.kind==='move-selection'
      ? offsetUVSelection(selected,gesture.shift):selected;
  }
  function changed(){
    return draft&&(draft.angle!==0||draft.offset.some(n=>n!==0)||draft.scale.some(n=>n!==1));
  }
  function operation(){
    const {offset,scale,angle,copy,owner,region}=draft;
    if(owner.image){
      const image=owner.image;
      return {op:'update',id:owner.id,patch:{
        x:clamp(image.x+offset[0],0,1),y:clamp(image.y+offset[1],0,1),
        rotation:normalizeAngle(image.rotation+angle),
        uvScale:image.stretch.map((n,i)=>Math.sign(n*scale[i])*clamp(Math.abs(n*scale[i]),.05,8))
      }};
    }
    return {op:'transformUV',id:owner.id,transform:{rect:region.rect,...uvShapePayload(region),offset,scale,angle,copy,
      ...(owner.imageDocumentId?{interpolation:'linear'}:{})}};
  }
  function offsetRange(state,i){
    const image=state.owner.image;
    if(!image)return [-2,2];
    const center=i===0?image.x:image.y;
    return [-center,1-center];
  }
  function scaleRange(state,i){
    const magnitude=Math.abs(state.owner.image?.stretch[i]??1);
    return [.05/magnitude,8/magnitude];
  }
  function draftAngle(state){return (state.owner.image?.rotation??0)+state.angle;}
  function transformPoint(state,[x,y]){
    const [cx,cy]=center(state.region.rect);
    const [u,v]=rotate([(x-cx)*state.scale[0],(y-cy)*state.scale[1]],radians(draftAngle(state)));
    return [cx+u+state.offset[0],cy+v+state.offset[1]];
  }
  function relativeScale(state,i,value){
    return Math.sign(state.scale[i])*clamp(value,...scaleRange(state,i));
  }
  function transformUnavailable(state,selected){
    if(!state.active)return '请先打开图像文档';
    if(state.maskInspection||state.editTarget==='mask')return '请选择图层内容；蒙版可在解除链接后用移动工具移动';
    if(selected&&state.imageDocumentId&&state.image)return '请先栅格化当前图层，再变换选区内的像素';
    if(!state.canTransform)return state.transformReason||'请选择图片或已有内容的绘制层';
    if(!selected&&!state.image)return '请先建立选区，或用移动工具变换整层';
    return '';
  }
  function render(){
    const state=context(),selected=selectedRegion(state),rect=selected?.rect;
    const visible=!!(selected||draft)&&state.active;
    if(wandOptions?.refine){
      const unavailable=!selected||!!draft||busySelection();
      if(unavailable&&wandOptions.refine.open)wandOptions.refine.open=false;
      wandOptions.refine.toggleAttribute('hidden',unavailable);
    }
    pane.dataset.selectionTool=state.active?tool:'none';
    if(state.active)$('surface-orbit').setAttribute('aria-pressed',
      String(tool==='none'&&$('viewport').dataset.tool==='orbit'&&!pane.matches('[data-text-placement],[data-gradient-tool],[data-shape-tool],[data-fill-tool],[data-image-move],[data-image-warp],[data-rotate-view],[data-image-pen],[data-edge-refine]')));
    selectTool.setAttribute('aria-pressed',String(tool==='rect'&&state.active));
    lassoTool.setAttribute('aria-pressed',String(tool==='lasso'&&state.active));
    ellipseTool?.setAttribute('aria-pressed',String(tool==='ellipse'&&state.active));
    polygonTool?.setAttribute('aria-pressed',String(tool==='polygon'&&state.active));
    wandTool?.setAttribute('aria-pressed',String(tool==='wand'&&state.active));
    colorRangeTool?.setAttribute('aria-pressed',String(tool==='colorRange'&&state.active));
    if(wandOptions?.host)wandOptions.host.hidden=tool!=='wand'||!!draft;
    if(wandOptions?.rangeHost)wandOptions.rangeHost.hidden=tool!=='colorRange'||!!draft;
    overlay.toggleAttribute('data-sampling',!!request);
    transformTool.setAttribute('aria-pressed',String(!!draft&&state.active));
    const transformReason=transformUnavailable(state,selected);
    const transformTitle=transformReason||(state.imageDocumentId?(selected?'变换选区内容 · ⌘T':'自由变换图层 · ⌘T'):'自由变换 · V / ⌘T');
    const transformStart=$('uv-transform-start');
    if(state.imageDocumentId)transformStart.textContent=selected?'变换选区内容':'自由变换图层';
    transformStart.disabled=transformTool.disabled=busySelection()||!!transformReason;
    transformStart.title=transformTool.title=transformTitle;
    overlay.toggleAttribute('hidden',!visible);
    onSelectionDisplay?.();
    options.hidden=!visible||!draft;
    onTransformState(!options.hidden,draft?.boundary);
    selectionOptions.hidden=!state.active||tool==='none'||!!draft;
    for(const control of modeControls){
      control.setAttribute('aria-pressed',String(combination===control.dataset.selectionMode));
      control.disabled=busySelection();
    }
    if(featherControl)featherControl.disabled=busySelection()||!!draft||!state.active;
    $('uv-selection-size').textContent=request?'正在计算选区…':trace?`${trace.points.length} 个顶点 · Enter 闭合`:selected
      ? Math.round((rect[2]-rect[0])*resolution)+' × '+Math.round((rect[3]-rect[1])*resolution)+' px'
      : {lasso:'沿边缘拖动，松开闭合选区',polygon:'逐点单击 · 双击或 Enter 闭合',
        ellipse:'拖出椭圆 · Shift 正圆',rect:'拖出矩形 · Shift 正方形',wand:'点击要取样的颜色',colorRange:'点击取样 · Shift 添加 · Alt 减去'}[tool]||'';
    $('uv-selection-clear').disabled=!selected;
    if(inverseButton)inverseButton.disabled=!state.active||busySelection()||!!draft;
    if(transformBoundaryButton)transformBoundaryButton.disabled=!selected||!state.interactive||busySelection()||!!draft;
    if(elements?.['uv-selection-fit'])elements['uv-selection-fit'].disabled=!selected||busySelection()||!!draft;
    eraseButton.disabled=!selected||!state.canClear||busySelection();
    fillMaterial.disabled=!selected||!state.canFillMaterial||busySelection();
    fillMask.disabled=!selected||!state.canFillMask||busySelection();
    if(traceAnchor)traceAnchor.style.display=trace?'':'none';
    if(!visible){overlay.removeAttribute('data-moving');return;}

    const host=pane.getBoundingClientRect(),project=canvasCoordinates(canvas).toLocal(host);
    const bounds=draft?.region.rect||rect;
    const [cx,cy]=center(bounds);
    const shift=gesture?.kind==='move-selection'?gesture.shift:null;
    const transform=point=>project(draft?transformPoint(draft,point):shift?point.map((n,i)=>n+shift[i]):point);
    const points=uvCorners(bounds).map(transform);
    border.setAttribute('points',points.map(p=>p.join(',')).join(' '));
    const boundary=draft?.region||selected,outline=boundary?.outline;
    const contours=selectionContours(boundary);
    lassoBorder.style.display=contours.length||outline?'':'none';
    lassoBorder.removeAttribute('transform');
    lassoBorder.toggleAttribute('data-pixel-outline',!!outline);
    if(trace){
      const points=trace.cursor?[...trace.points,trace.cursor]:trace.points;
      lassoBorder.setAttribute('d','M'+points.map(point=>transform(point).join(',')).join(' L'));
      const [x,y]=project(trace.points[0]);
      traceAnchor.setAttribute('cx',x);traceAnchor.setAttribute('cy',y);
      traceAnchor.toggleAttribute('data-close',trace.close===true);
    }else if(outline){
      lassoBorder.setAttribute('d',outline.path);
      lassoBorder.setAttribute('transform',svgCanvasMatrix(transform,outline.size));
    }else if(contours.length){
      lassoBorder.setAttribute('d',contourPath(boundary,contours));
      lassoBorder.setAttribute('transform',svgCanvasMatrix(transform,1));
    }
    const selectionGesture=gesture||trace;
    const base=selectionGesture?.combination&&selectionGesture.combination!=='replace'?selectionGesture.before?.region:null;
    if(baseBorder){
      baseBorder.style.display=base?'':'none';
      baseBorder.removeAttribute('transform');
      baseBorder.toggleAttribute('data-pixel-outline',!!base?.outline);
      if(base){
        if(base.outline){
          baseBorder.setAttribute('d',base.outline.path);
          baseBorder.setAttribute('transform',svgCanvasMatrix(project,base.outline.size));
        }else{
          const rings=selectionContours(base);
          baseBorder.setAttribute('d',contourPath(base,rings.length?rings:[uvCorners(base.rect)]));
          baseBorder.setAttribute('transform',svgCanvasMatrix(project,1));
        }
      }
    }
    overlay.toggleAttribute('data-transforming',!!draft);
    overlay.toggleAttribute('data-polygon',contours.length>0||!!outline);
    overlay.toggleAttribute('data-combining',!!base);
    overlay.toggleAttribute('data-tracing',!!trace);
    overlay.toggleAttribute('data-moving',gesture?.kind==='move-selection'||gesture?.reposition===true);
    overlay.toggleAttribute('data-marquee',!draft&&selecting());
    overlay.toggleAttribute('data-move-selection',!draft&&!['polygon','wand','colorRange'].includes(tool)&&!selected?.coverage&&selecting()&&combination==='replace'&&!busySelection());
    handles.style.display=draft?'':'none';
    if(!draft)return;
    const pivot=transform([cx,cy]);
    const rotationPositions=[[0,1],[2,3],[1,2],[3,0]].map(([a,b])=>{
      const midpoint=points[a].map((n,i)=>(n+points[b][i])/2);
      const [dx,dy]=midpoint.map((n,i)=>n-pivot[i]);
      const length=Math.hypot(dx,dy)||1;
      return [midpoint[0]+dx*23/length,midpoint[1]+dy*23/length];
    });
    const rotation=rotationPositions.find(([x,y])=>x>=8&&y>=8&&x<=host.width-8&&y<=host.height-8)
      || rotationPositions[0];
    [...points,rotation].forEach(([x,y],i)=>{
      circles[i].setAttribute('cx',x);circles[i].setAttribute('cy',y);
    });
    const values=[draft.offset[0]*resolution,draft.offset[1]*resolution,...draft.scale.map(n=>Math.abs(n)*100),draft.angle];
    fields.forEach((field,i)=>{
      const [min,max]=i<2?offsetRange(draft,i).map(n=>n*resolution):
        i<4?scaleRange(draft,i-2).map(n=>n*100):[-360,360];
      field.min=min;field.max=max;
      if(document.activeElement!==field)field.value=clamp(values[i],min,max);
    });
    flipButtons.forEach((button,i)=>button.setAttribute('aria-pressed',String(draft.scale[i]<0)));
    copy.checked=draft.copy;
    copy.closest('label').hidden=!!draft.owner.image||draft.boundary;
  }
  function cancel(){
    if(stopRequest()){render();return true;}
    if(!draft){
      if(trace){
        const {before}=trace;trace=null;
        assign(before.region,before.owner);render();return true;
      }
      if(!gesture)return false;
      const {before,pointer}=gesture;gesture=null;
      assign(before?.region,before?.owner);
      if(pane.hasPointerCapture(pointer))pane.releasePointerCapture(pointer);
      render();return true;
    }
    tool=draft.selectionTool;
    const pointer=gesture?.pointer;
    draft=null;gesture=null;
    if(pointer!==undefined&&pane.hasPointerCapture(pointer))pane.releasePointerCapture(pointer);
    preview(null);
    render();
    return true;
  }
  function clear(remember=false){
    cancel();
    if(remember&&region&&sameOwner(owner,context()))lastDeselected={region,owner};
    assign(null,null);render();
  }
  function stop(keepSampling=false){
    if(!request||!keepSampling)cancel();
    tool='none';render();
  }
  function sync(){
    const state=context();
    if(request&&(!sameEditOwner(request.state,state)||request.state.revision!==state.revision||!state.active))stopRequest();
    if(owner&&!sameOwner(owner,state))clear();
    else if(draft&&(!sameEditOwner(draft.owner,state)||draft.owner.revision!==state.revision||!state.active))cancel();
    render();
  }
  function choose(shape='rect',{focus=true}={}){
    if(gesture||!context().interactive||!activate())return false;
    cancel();tool=shape;render();if(focus)pane.focus({preventScroll:true});
    return true;
  }
  function selectAll(shape='rect'){
    if(!context().active||!choose(selecting()?tool:shape))return false;
    const state=context();assign({rect:state.canvasRect??canvasUVRect},state);render();
    return true;
  }
  function invert(){
    const state=context();
    if(!state.active||!state.interactive||busySelection()||draft)return false;
    const selected=selectedRegion(state),full={rect:state.canvasRect??canvasUVRect};
    if(selected?.coverage){void sample({source:'refine',operation:'invert'},state,selected);return true;}
    try{assign(selected?softened(combineUVSelections(full,selected,'subtract')):full,state);}
    catch(error){onError(error);return false;}
    render();return true;
  }
  function reselect(){
    const state=context();
    if(!state.active||!state.interactive||busySelection()||draft||!sameOwner(lastDeselected?.owner,state))return false;
    assign(lastDeselected.region,state);render();return true;
  }
  function loadSelection(selection){
    const state=context();
    if(!state.active||!state.interactive||busySelection()||draft)return false;
    assign(structuredClone({...payload(selection),...(selection.outline?{outline:selection.outline}:{})}),state);
    render();
    return true;
  }
  function setCombination(next){
    if(!uvSelectionModes.includes(next)||combination===next)return;
    combination=next;onMode(next);render();
  }
  function start(boundary=false){
    if(draft)return true;
    const state=context();
    const selected=selectedRegion(state);
    if(busySelection()||!state.interactive||boundary&&!selected)return false;
    if(!boundary){
      const reason=transformUnavailable(state,selected);
      if(reason){if(state.imageDocumentId)onError(Error(reason));return false;}
    }
    if(!activate())return false;
    const target=boundary?{...state,image:null}:state;
    draft={owner:target,region:target.image?{rect:imageBounds(target.image)}:selected,boundary,
      selectionTool:tool,offset:[0,0],scale:[1,1],angle:0,copy:false};
    tool='transform';
    render();
    pane.focus({preventScroll:true});
    return true;
  }
  async function apply(){
    if(!draft||gesture||request)return false;
    if(!changed()){cancel();return true;}
    if(draft.boundary){
      if(draft.region.coverage){
        const current=draft;
        return sample({source:'refine',operation:'reshape',transform:{offset:current.offset,scale:current.scale,angle:current.angle,
          pivot:center(current.region.rect)}},current.owner,current.region,()=>{tool=current.selectionTool;draft=null;});
      }
      try{
        const transformed=transformUVSelection(draft.region,{
          pivot:center(draft.region.rect),offset:draft.offset,scale:draft.scale,angle:draftAngle(draft)
        });
        if(!transformed)throw Error('变换后的选区超出画布');
        const state=draft.owner;
        tool=draft.selectionTool;draft=null;
        assign(transformed,state);render();
        return true;
      }catch(error){onError(error);return false;}
    }
    const op=operation(),state=draft.owner,previous=draft,marquee=region;
    draft=null;assign(null,null);tool=previous.selectionTool;render();
    if(await commit(op,state))return true;
    const latest=context();
    if(latest.active&&sameEditOwner(state,latest)&&state.revision===latest.revision){
      assign(marquee,state);draft=previous;tool='transform';
      update();
    }
    return false;
  }
  function erase(){
    const state=context(),selected=selectedRegion(state);
    if(!selected||!state.canClear||busySelection()||draft)return false;
    void commit({op:'clearUV',id:state.id,rect:selected.rect.slice(),...uvShapePayload(selected)},state);
    return true;
  }
  function fill(target){
    const state=context(),selected=selectedRegion(state);
    if(!selected||busySelection()||draft||
       !(target==='material'?state.canFillMaterial:state.canFillMask))return false;
    const op=fillOperation(selected.rect.slice(),target,Number(maskValue.value),uvShapePayload(selected));
    if(!op)return false;
    void commit(op,state);
    return true;
  }
  function nudge(dx,dy,step){
    const state=context();
    if(busySelection()||!state.interactive)return false;
    const move=[dx,dy].map(value=>value*step/resolution);
    if(draft){
      draft.offset=draft.offset.map((value,i)=>clamp(value+move[i],...offsetRange(draft,i)));
      update();
    }else{
      const selected=selectedRegion(state);
      if(!selected)return false;
      const {rect}=selected;
      const shift=selectionDragDelta(rect,move[0],move[1],false);
      if(selected.coverage){
        if(shift.some(value=>value!==0))void sample({source:'refine',operation:'reshape',
          transform:{offset:shift,scale:[1,1],angle:0,pivot:center(rect)}},state,selected);
        return true;
      }
      assign(offsetUVSelection(selected,shift),state);
      render();
    }
    return true;
  }
  function update(){
    if(!draft.boundary){if(changed())preview(operation());else preview(null);}
    render();
  }

  selectTool.onclick=()=>choose('rect');
  lassoTool.onclick=()=>choose('lasso');
  if(ellipseTool)ellipseTool.onclick=()=>choose('ellipse');
  if(polygonTool)polygonTool.onclick=()=>choose('polygon');
  if(wandTool)wandTool.onclick=()=>choose('wand');
  if(colorRangeTool)colorRangeTool.onclick=()=>choose('colorRange');
  transformTool.onclick=$('uv-transform-start').onclick=()=>start();
  if(transformBoundaryButton)transformBoundaryButton.onclick=()=>start(true);
  $('uv-transform-cancel').onclick=cancel;
  $('uv-selection-clear').onclick=()=>clear(true);
  if(inverseButton)inverseButton.onclick=invert;
  if(featherControl){
    featherControl.oninput=()=>{
      const value=featherControl.valueAsNumber;
      if(!featherControl.validity.valid||!Number.isFinite(value))return;
      feather=value;
      const state=context(),selected=selectedRegion(state);
      if(selected){
        const {feather:previous,...geometry}=selected;
        assign(softened(geometry),state);
      }
      render();
    };
    featherControl.onchange=onMode;
  }
  for(const control of modeControls)control.onclick=()=>setCombination(control.dataset.selectionMode);
  eraseButton.onclick=erase;
  fillMaterial.onclick=()=>fill('material');
  fillMask.onclick=()=>fill('mask');
  options.onsubmit=event=>{event.preventDefault();void apply();};
  flipButtons.forEach((button,i)=>button.onclick=()=>{
    if(!draft||gesture)return;
    draft.scale[i]*=-1;update();
  });
  copy.onchange=()=>{
    if(!draft||gesture)return;
    draft.copy=copy.checked;update();
  };
  fields.forEach((field,i)=>field.oninput=()=>{
    if(!draft||!field.validity.valid||!Number.isFinite(field.valueAsNumber))return;
    const value=field.valueAsNumber;
    if(i<2)draft.offset[i]=value/resolution;
    else if(i<4)draft.scale[i-2]=Math.sign(draft.scale[i-2])*value/100;
    else draft.angle=value;
    update();
  });

  function updateLasso(end,final=false){
    const box=canvasCoordinates(canvas),last=gesture.path.at(-1);
    const cursor=end.map(n=>clamp(n,0,1));
    const distance=Math.hypot((last[0]-cursor[0])*box.width,(last[1]-cursor[1])*box.height);
    if(distance&&(final||distance>=3)){
      if(gesture.path.length>=256)gesture.path=gesture.path.filter((_,i)=>i%2===0||i===255);
      gesture.path.push(cursor);
    }
    const polygon=!final&&distance>0&&distance<3?[...gesture.path,cursor]:gesture.path.slice();
    region={rect:uvBounds(polygon),polygon};
  }

  function updateMarquee(p,event){
    const {kind}=gesture;
    const previous=gesture.last;
    gesture.last=p;
    if(gesture.reposition){
      const shift=selectionShift(region,previous,p);
      gesture.start=gesture.start.map((n,i)=>n+shift[i]);
      gesture.end=gesture.end.map((n,i)=>n+shift[i]);
      region=offsetUVSelection(region,shift);
      return;
    }
    const {start,offset}=gesture;
    if(!event.altKey)gesture.altMode=false;
    const centered=event.altKey&&!gesture.altMode;
    const {end,rect}=marqueeGeometry(start,p,offset,centered,lockShape(event));
    gesture.end=end;
    region=kind==='ellipse'?{rect,polygon:ellipse(rect)}:{rect};
  }
  function repositionMarquee(held){
    if(!['rect','ellipse'].includes(gesture?.kind))return false;
    if(!held&&gesture.reposition)gesture.offset=gesture.last.map((n,i)=>n-gesture.end[i]);
    gesture.reposition=held;
    render();
    return true;
  }
  function lockShape(event){
    if(!event.shiftKey)gesture.shiftMode=false;
    return event.shiftKey&&!gesture.shiftMode;
  }
  function gestureCombination(event,selected){
    const modifier=modeControls.length&&selected&&combination==='replace'&&(event.shiftKey||event.altKey);
    const mode=modifier?(event.shiftKey&&event.altKey?'intersect':event.shiftKey?'add':'subtract'):combination;
    return {mode,modifier};
  }
  function updateTrace(event){
    const raw=point(event),first=trace.points[0],box=canvasCoordinates(canvas);
    trace.close=trace.points.length>=3&&Math.hypot((raw[0]-first[0])*box.width,(raw[1]-first[1])*box.height)<=8;
    let next=raw.map(n=>clamp(n,0,1));
    if(trace.close)next=first;
    else if(event.shiftKey){
      const last=trace.points.at(-1),delta=next.map((n,i)=>n-last[i]),step=Math.PI/4;
      const angle=Math.round(Math.atan2(delta[1],delta[0])/step)*step;
      const unit=[Math.cos(angle),Math.sin(angle)];
      const length=Math.min(Math.hypot(...delta),...unit.map((n,i)=>Math.abs(n)<1e-9?Infinity:
        (n>0?1-last[i]:last[i])/Math.abs(n)));
      next=last.map((n,i)=>clamp(n+unit[i]*length,0,1));
    }
    trace.cursor=next;
  }
  function renderTrace(){
    assign({rect:uvBounds(trace.points),polygon:trace.points.slice()},trace.origin);
    render();
  }
  function finishTrace(){
    if(!trace||trace.points.length<3)return false;
    const {points,before,origin,combination}=trace,rect=uvBounds(points);
    if(rect[2]-rect[0]<1/resolution||rect[3]-rect[1]<1/resolution)return false;
    trace=null;
    try{combine(before.region,{rect,polygon:points},combination,origin);}
    catch(error){assign(before.region,before.owner);onError(error);}
    render();
    return true;
  }
  function removeTracePoint(){
    if(!trace)return false;
    if(trace.points.length===1)return cancel();
    trace.points.pop();trace.close=false;renderTrace();return true;
  }
  function traceClick(event,state,start){
    if(!trace){
      if(!start.every(n=>n>=0&&n<=1))return false;
      const selected=selectedRegion(state),{mode}=gestureCombination(event,selected);
      trace={origin:state,before:{region:selected,owner:state},points:[start],combination:mode,cursor:null,close:false};
    }else{
      updateTrace(event);
      if(trace.close)return finishTrace();
      if(trace.points.length>=256){onError(Error('多边形套索最多支持 256 个顶点'));return true;}
      const last=trace.points.at(-1),next=trace.cursor,box=canvasCoordinates(canvas);
      if(Math.hypot((next[0]-last[0])*box.width,(next[1]-last[1])*box.height)>=1)trace.points.push(next);
    }
    renderTrace();
    return true;
  }

  pane.addEventListener('pointerdown',event=>{
    const state=context();
    if(!state.interactive||gesture||request||tool==='none'||event.button!==0||isHandHeld()||
       event.target.closest('.uv-controls,#uv-wipe-control'))return;
    const start=point(event);
    if((tool==='wand'||tool==='colorRange')&&!draft){
      if(start.every(n=>n>=0&&n<=1)){
        const selected=selectedRegion(state),{mode}=gestureCombination(event,selected),range=tool==='colorRange';
        const settings=range?wandOptions.readRange():wandOptions.read();
        if(!settings.merged&&!state.canSampleLayer){onError(Error('请选择含像素的图层，或启用可见合成取样'));return;}
        void sample({source:tool,point:start,operation:mode,tolerance:settings.tolerance,
          ...(range?{}:{contiguous:settings.contiguous}),...(settings.merged?{}:{layerId:state.id})},state,selected);
      }
      pane.focus({preventScroll:true});event.preventDefault();event.stopImmediatePropagation();
      return;
    }
    if(tool==='polygon'&&!draft){
      if(traceClick(event,state,start)){
        pane.focus({preventScroll:true});
        event.preventDefault();event.stopImmediatePropagation();
      }
      return;
    }
    if(draft){
      const kind=event.target.dataset.handle||(event.target===border?'move':null);
      if(kind)gesture={kind,pointer:event.pointerId,start,before:structuredClone(draft)};
    }else if(start.every(n=>n>=0&&n<=1)){
      const selected=selectedRegion(state),before={region:selected,owner:state};
      const {mode,modifier}=gestureCombination(event,selected);
      if(selected&&mode==='replace'&&!event.shiftKey&&
         (selected.outline?insideSelectionOutline(selected.outline,start):event.target===border||event.target===lassoBorder)){
        gesture={kind:'move-selection',pointer:event.pointerId,start,before,shift:[0,0]};
      }else{
        const rect=rectFrom(start,start);
        assign(tool==='lasso'?{rect,polygon:[start]}:{rect},state);
        gesture={kind:tool,pointer:event.pointerId,start,path:tool==='lasso'?[start]:null,
          before,combination:mode,shiftMode:!!(modifier&&event.shiftKey),altMode:!!(modifier&&event.altKey),
          last:start,end:start,offset:[0,0]};
      }
    }else if(combination==='replace')clear(true);
    if(gesture){
      pane.focus({preventScroll:true});
      pane.setPointerCapture(event.pointerId);
    }
    render();
    event.preventDefault();event.stopImmediatePropagation();
  },true);
  pane.addEventListener('pointermove',event=>{
    if(trace&&!isHandHeld()){updateTrace(event);render();return;}
    if(gesture?.pointer!==event.pointerId)return;
    const p=point(event),{kind,start,before}=gesture;
    if(kind==='lasso'){
      updateLasso(p);render();
    }else if(kind==='rect'||kind==='ellipse'){
      updateMarquee(p,event);render();
    }else if(kind==='move-selection'){
      gesture.shift=selectionShift(before.region,start,p);
      render();
    }else if(kind==='move'){
      const delta=p.map((n,i)=>n-start[i]);
      if(event.shiftKey)delta[Math.abs(delta[0])>=Math.abs(delta[1])?1:0]=0;
      draft.offset=before.offset.map((n,i)=>clamp(n+delta[i],...offsetRange(before,i)));
      update();
    }else{
      const pivot=center(draft.region.rect).map((n,i)=>n+before.offset[i]);
      const a=start.map((n,i)=>n-pivot[i]),b=p.map((n,i)=>n-pivot[i]);
      if(kind==='rotate'){
        draft.angle=normalizeAngle(before.angle+(Math.atan2(b[1],b[0])-Math.atan2(a[1],a[0]))*180/Math.PI);
        if(event.shiftKey)draft.angle=Math.round(draft.angle/15)*15;
      }else{
        const previous=rotate(a,-radians(draftAngle(before))),next=rotate(b,-radians(draftAngle(before)));
        draft.scale=before.scale.map((n,i)=>relativeScale(before,i,Math.abs(n)*next[i]/(previous[i]||.00001)));
        if(event.shiftKey){
          const ratio=Math.min(draft.scale[0]/before.scale[0],draft.scale[1]/before.scale[1]);
          draft.scale=before.scale.map((n,i)=>relativeScale(before,i,Math.abs(n)*ratio));
        }
      }
      update();
    }
    event.stopImmediatePropagation();
  },true);
  function end(event){
    if(gesture?.pointer!==event.pointerId)return;
    const previous=gesture;
    if(event.type==='pointerup'){
      if(previous.kind==='lasso')updateLasso(point(event),true);
      else if(previous.kind==='rect'||previous.kind==='ellipse')updateMarquee(point(event),event);
    }
    gesture=null;
    if(['rect','ellipse','lasso'].includes(previous.kind)){
      const {before,combination:mode}=previous,{rect,polygon}=region;
      if(event.type!=='pointerup'){
        assign(before.region,before.owner);
      }else if(rect[2]-rect[0]<1/resolution||rect[3]-rect[1]<1/resolution||
               polygon&&new Set(polygon.map(p=>p.join(','))).size<3){
        assign(before.region,before.owner);
        if(mode==='replace')clear(true);
      }else{
        try{combine(before.region,region,mode,owner);}
        catch(error){assign(before.region,before.owner);onError(error);}
      }
      render();
    }else if(previous.kind==='move-selection'){
      const {before,start}=previous;
      if(event.type!=='pointerup')assign(before.region,before.owner);
      else {
        const shift=selectionShift(before.region,start,point(event));
        if(!before.region.coverage)region=offsetUVSelection(before.region,shift);
        else if(shift.some(n=>n!==0)){
          const state=context();
          void sample({source:'refine',operation:'reshape',
            transform:{offset:shift,scale:[1,1],angle:0,pivot:center(before.region.rect)}},state,before.region);
        }
      }
      render();
    }else if(event.type!=='pointerup'&&previous.before){
      draft=previous.before;update();
    }
    event.stopImmediatePropagation();
  }
  for(const name of ['pointerup','pointercancel','lostpointercapture'])pane.addEventListener(name,end,true);
  if(polygonTool)pane.addEventListener('dblclick',event=>{
    if(finishTrace()){event.preventDefault();event.stopImmediatePropagation();}
  },true);
  const observer=new ResizeObserver(render);observer.observe(pane);
  return {dispose(){stopRequest();cancel();observer.disconnect();},choose,selectAll,invert,reselect,loadSelection,start,clear:()=>clear(true),erase,fill,nudge,stop,cancel,apply,sync,render,
    sampleLayer:(layerId,source,operation)=>{const state=context();return !draft&&!busySelection()&&state.active&&state.interactive&&
      sample({layerId,source,operation},state);},
    refineLocal:edge=>{const state=context(),selected=selectedRegion(state);return !!selected&&!busySelection()&&!draft&&state.interactive&&
      sample({source:'refine',operation:'localEdge',edge},state,selected);},
    canTravelRefinement:direction=>context().revision===refinementRevision&&!!(direction==='undo'?refinementUndo:refinementRedo).length,
    travelRefinement(direction){
      const state=context(),from=direction==='undo'?refinementUndo:refinementRedo,to=direction==='undo'?refinementRedo:refinementUndo;
      if(state.revision!==refinementRevision||!from.length||busySelection()||!state.interactive)return false;
      to.push(selectedRegion(state));assign(from.pop(),state,true);render();return true;
    },
    fromPath:(path,operation)=>{const state=context();return !draft&&!busySelection()&&state.active&&state.interactive&&
      sample({source:'path',path,operation,feather},state);},
    refine:(operation,pixels)=>{const state=context(),selected=selectedRegion(state);return !!selected&&!busySelection()&&!draft&&state.interactive&&
      sample({source:'refine',operation,pixels},state,selected);},
    getFeather:()=>feather,isTracing:()=>!!trace,finishTrace,removeTracePoint,repositionMarquee,
    clip:()=>{const selected=!trace&&currentSelection();return selected?{clip:selected.rect.slice(),...uvShapePayload(selected)}:null;},
    snapshot:()=>{const selected=currentSelection();return selected?{...payload(selected),...(selected.outline?{outline:selected.outline}:{})}:null;},
    pendingSample:()=>request,
    getCombination:()=>combination,hasSelection:()=>!!region&&!trace,isTransforming:()=>!!draft,
    isTransformingBoundary:()=>draft?.boundary===true,isDragging:busySelection};
}
