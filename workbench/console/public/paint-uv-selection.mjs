import {canvasCoordinates,canvasPoint,svgCanvasMatrix} from './image-canvas-coordinates.mjs';
import {nativeSelectionBounds,nativeSelectionDelta,nativeSelectionMove,nativeSelectionSize,rememberInverseSelection} from './drawing-selection-mask.mjs';
import {uvShapePayload,maxUVFeather} from './uv-selection-region.mjs';
import {canvasUVRect,uvBounds,uvCorners,uvSelectionModes,selectionContours,selectionDragDelta,marqueeGeometry,combineUVSelections,offsetUVSelection,
  transformUVSelection,insideSelectionOutline,dragSelectionDraft,selectionDraftControls,selectionPixelAxes,selectionDraftPoint,selectionRotationHandle,
  selectionImageBounds,selectionImagePatch,selectionEllipse,selectionLassoStep,selectionPolygonCursor,
  selectionHasShape,createRefinementHistory} from './uv-selection-geometry.mjs';

const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const center=([left,top,right,bottom])=>[(left+right)/2,(top+bottom)/2];
const shapePath=(rings,map)=>rings.map(ring=>'M'+ring.map(point=>map(point).join(',')).join(' L')+' Z').join(' ');
const resolution=4096;
const nativeBoard=state=>state?.canvasSize?.some(n=>n>resolution)??false;

const nativeFrame=state=>nativeBoard(state)?state.canvasRect??canvasUVRect:undefined;

// An 8K vector may cover one output pixel inside a two-pixel editing
// envelope. Measure its actual rings for readouts, movement and alignment.
function hairlineBounds(region,state){
  if(!nativeBoard(state)||!region.regions?.length)return;
  const [l,t,r,b]=region.rect;
  if(Math.min(r-l,b-t)>2/resolution)return;
  const bounds=uvBounds(region.regions.flat(2));
  if(Math.min(bounds[2]-bounds[0],bounds[3]-bounds[1])<1/resolution)return bounds;
}

// Test thin gestures in output pixels. Keep the actual contour separate
// from the padded editing-grid rectangle required by saved commands.
function finishedShape(region,state){
  const {rect,polygon}=region;
  if(selectionHasShape(rect,polygon))return region;
  if(!nativeBoard(state))return null;
  const [x,y]=selectionPixelAxes(state);
  const width=(rect[2]-rect[0])*x,height=(rect[3]-rect[1])*y;
  if(!selectionHasShape([0,0,(width+1e-7)/resolution,(height+1e-7)/resolution],polygon))return null;
  return transformUVSelection(region,{offset:[0,0],scale:[1,1],angle:0,pivot:[0,0]},state.canvasRect,true);
}

// The renderer includes samples by pixel center. A one-column flip must
// keep that column fixed even if the pointer landed between grid lines.
function pixelExtent(bounds){
  const side=resolution*2;
  const edges=bounds.map(value=>Math.ceil(value*side-.5)/side);
  return edges[2]>edges[0]&&edges[3]>edges[1]?edges:bounds;
}

function moveVector(region,offset,state){
  if(!hairlineBounds(region,state))return offsetUVSelection(region,offset);
  return transformUVSelection(region,{offset,scale:[1,1],angle:0,pivot:[0,0]},state.canvasRect,true);
}

export function createUVSelection({pane,canvas,startLayerTransform,context,isHandHeld,activate,preview,commit,fillOperation,onTransformState=()=>{},
  selectionMode='replace',selectionFeather=0,onSelectionDisplay,onSelectionActions,onMode=()=>{},onError=()=>{},requestSelection,wandOptions,elements=null}) {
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
  let previewShift=null;
  let combination=uvSelectionModes.includes(selectionMode)?selectionMode:'replace';
  let feather=featherControl&&Number.isInteger(selectionFeather)?clamp(selectionFeather,0,maxUVFeather):0;
  if(featherControl)featherControl.value=feather;
  const refinementHistory=createRefinementHistory();
  const selecting=()=>['rect','ellipse','lasso','polygon','wand','colorRange'].includes(tool);
  const busySelection=()=>!!gesture||!!trace||!!request;
  const sameOwner=(a,b)=>!!a&&!!b&&a.projectId===b.projectId&&
    (a.imageDocumentId||b.imageDocumentId?a.imageDocumentId===b.imageDocumentId:a.id===b.id);
  const sameEditOwner=(a,b)=>sameOwner(a,b)&&a.id===b.id&&a.editTarget===b.editTarget;
  const assign=(next,state,preserveHistory=false)=>{
    if(!preserveHistory)refinementHistory.reset();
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
    if(['alpha','visibleAlpha','mask'].includes(spec.source))task.layers=[];
    let finish;
    task.done=new Promise(resolve=>{finish=resolve;});
    request=task;render();
    try{
      // A rapid series of thumbnail clicks is a single pending selection.
      // Each Rust request consumes the preceding coverage, never a stale clip.
      let value=before,current;
      do{
        value=await requestSelection({...spec,previous:spec.nativeMask?undefined:payload(value)},state,task.controller.signal,value);
        current=context();
        if(request!==task||!sameEditOwner(state,current)||state.revision!==current.revision||!current.active)return false;
        if(!task.layers?.length)break;
        spec=task.layers.shift();
      }while(true);
      if(!value&&onResult)throw Error('变换后的选区超出画布');
      if(spec.operation==='invert')rememberInverseSelection(value,before,current.canvasRect);
      if(spec.operation==='localEdge'){
        refinementHistory.record(current,before);
        assign(value,current,true);
      }else assign(value,current);
      // The saved feather belongs to the region as well as a brush stroke
      // queued while its grayscale snapshot was being read.
      onResult?.();
      if(region)task.clip={clip:region.rect.slice(),...uvShapePayload(region)};
      return true;
    }catch(error){if(request===task&&error.name!=='AbortError')onError(error);return false;}
    finally{if(request===task){request=null;render();}finish(task.clip);}
  }
  function combine(before,next,mode,state){
    if(mode!=='replace'&&(before?.coverage||next?.coverage)){
      assign(before,state);
      void sample({source:'refine',operation:mode,candidate:payload(softened(next))},state,before);
      return;
    }
    assign(softened(combineUVSelections(before,next,mode,nativeFrame(state))),state);
  }
  function point(event){
    return canvasPoint(canvas,event);
  }
  function limitPoint(p,frame){
    return frame?p.map((v,i)=>clamp(v,frame[i],frame[i+2])):p;
  }
  function selectionShift(selection,start,end,state){
    const dx=end[0]-start[0],dy=end[1]-start[1];
    const native=selection.coverage&&nativeSelectionDelta(selection,state,dx,dy);
    return native?selectionDragDelta(nativeSelectionBounds(selection,state)??selection.rect,...native,false,state.canvasRect):
      selectionDragDelta(hairlineBounds(selection,state)??selection.rect,dx,dy,!!selection.coverage,state?.canvasRect);
  }
  function moveCoverage(selected,state,offset){
    if(offset.some(n=>n!==0))void sample(nativeSelectionMove(selected,state,offset)??{
      source:'refine',operation:'reshape',transform:{offset,scale:[1,1],angle:0,pivot:center(selected.rect)}
    },state,selected);
  }
  function currentSelection(state=context()){
    const selected=selectedRegion(state);
    return selected&&!selected.coverage&&gesture?.kind==='move-selection'
      ? moveVector(selected,gesture.shift,state):selected;
  }
  function changed(){
    return draft&&(draft.angle!==0||draft.offset.some(n=>n!==0)||draft.scale.some(n=>n!==1));
  }
  function operation(){
    const {offset,scale,angle,copy,owner,region,editRect}=draft;
    if(owner.image)return {op:'update',id:owner.id,patch:selectionImagePatch(draft)};
    return {op:'transformUV',id:owner.id,transform:{rect:editRect??region.rect,...uvShapePayload(region),offset,scale,angle,copy,
      ...(editRect?{pivot:center(region.rect)}:{}),
      ...(owner.imageDocumentId?{interpolation:'linear'}:{})}};
  }
  function draftAngle(state){return (state.owner.image?.rotation??0)+state.angle;}
  function transformUnavailable(state,selected){
    if(!state.active)return '请先打开图像文档';
    if(!selected&&startLayerTransform)return '';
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
      String(tool==='none'&&$('viewport').dataset.tool==='orbit'&&!pane.matches('[data-text-placement],[data-gradient-tool],[data-shape-tool],[data-fill-tool],[data-image-move],[data-image-warp],[data-rotate-view],[data-image-pen],[data-edge-refine],[data-zoom-tool]')));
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
    const axes=selectionPixelAxes(state),extent=selected&&(hairlineBounds(selected,state)??rect);
    const size=selected&&(nativeSelectionSize(selected,state)??[
      Math.round((extent[2]-extent[0])*axes[0]),Math.round((extent[3]-extent[1])*axes[1])]);
    $('uv-selection-size').textContent=request?'正在计算选区…':trace?`${trace.points.length} 个顶点 · Enter 闭合`:selected
      ? size.join(' × ')+' px'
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
    if(!visible){onSelectionActions?.(null);overlay.removeAttribute('data-moving');return;}

    const host=pane.getBoundingClientRect(),project=canvasCoordinates(canvas).toLocal(host);
    const bounds=draft?.region.rect||rect;
    const [cx,cy]=center(bounds);
    const shift=gesture?.kind==='move-selection'?gesture.shift:previewShift;
    const transform=point=>project(draft?selectionDraftPoint(draft,point):shift?point.map((n,i)=>n+shift[i]):point);
    const points=uvCorners(bounds).map(transform);
    onSelectionActions?.(!draft&&selected&&!busySelection()&&state.interactive&&!isHandHeld()&&!previewShift
      ?{points,bounds:host,state,feather:selected.feather??0}:null);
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
    const rotation=selectionRotationHandle(points,transform([cx,cy]),host);
    [...points,rotation].forEach(([x,y],i)=>{
      circles[i].setAttribute('cx',x);circles[i].setAttribute('cy',y);
    });
    const values=selectionDraftControls(draft);
    fields.forEach((field,i)=>{
      const [value,min,max]=values[i];
      field.min=min;field.max=max;
      if(document.activeElement!==field)field.value=value;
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
    try{assign(selected?softened(combineUVSelections(full,selected,'subtract',nativeFrame(state))):full,state);}
    catch(error){onError(error);return false;}
    render();return true;
  }
  function reselect(){
    const state=context();
    if(!state.active||!state.interactive||busySelection()||draft||!sameOwner(lastDeselected?.owner,state))return false;
    restoreFeather(lastDeselected.region.feather);
    assign(lastDeselected.region,state);render();return true;
  }
  function loadSelection(selection,nativeMask){
    const state=context();
    if(!state.active||!state.interactive||busySelection()||draft)return false;
    if(nativeMask){
      // Recompute the bounds in Rust from the saved grayscale samples.
      // Do not trust a former layer position or a cached native footprint.
      void sample({source:'mask',operation:'replace',layerId:'nativeSelection',nativeMask},state,null,()=>{
        restoreFeather(selection.feather);
        region=softened(region);
      });
      return true;
    }
    restoreFeather(selection.feather);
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
    const extent=selected&&hairlineBounds(selected,state);
    draft={owner:target,region:target.image?{rect:selectionImageBounds(target.image)}:
      extent?{...selected,rect:boundary?extent:pixelExtent(extent)}:selected,
      editRect:extent?selected.rect:null,boundary,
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
        },draft.owner.canvasRect,nativeBoard(draft.owner));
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
    const axes=selectionPixelAxes(state);
    const move=[dx,dy].map((value,i)=>value*step/axes[i]);
    if(draft){
      Object.assign(draft,dragSelectionDraft(draft,'move',[0,0],move));
      update();
    }else{
      const selected=selectedRegion(state);
      if(!selected)return false;
      // At 8K a single output pixel may be half an editing cell.
      // Only the legacy coverage path needs whole editing-pixel steps.
      if(selected.coverage&&!nativeSelectionDelta(selected,state,...move)){
        for(let i=0;i<2;i++){
          move[i]=Math.sign(move[i])*Math.max(1,Math.round(Math.abs(move[i])*resolution))/resolution;
        }
      }
      const shift=selectionShift(selected,[0,0],move,state);
      if(selected.coverage){
        moveCoverage(selected,state,shift);
        return true;
      }
      assign(moveVector(selected,shift,state),state);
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
  transformTool.onclick=startLayerTransform??(()=>start());
  $('uv-transform-start').onclick=()=>start();
  if(transformBoundaryButton)transformBoundaryButton.onclick=()=>start(true);
  $('uv-transform-cancel').onclick=cancel;
  $('uv-selection-clear').onclick=()=>clear(true);
  if(inverseButton)inverseButton.onclick=invert;
  function restoreFeather(value=0){
    if(!featherControl)return;
    feather=value;
    if(featherControl.valueAsNumber!==value)featherControl.value=value;
  }
  function setFeather(value){
    if(!featherControl||!Number.isInteger(value)||value<0||value>maxUVFeather||busySelection()||draft)return;
    restoreFeather(value);
    const state=context(),selected=selectedRegion(state);
    if(selected){
      const {feather:previous,...geometry}=selected;
      assign(softened(geometry),state);
    }
    render();
  }
  if(featherControl){
    featherControl.oninput=()=>setFeather(featherControl.valueAsNumber);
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
    if(i<2)draft.offset[i]=value/selectionPixelAxes(draft.owner)[i];
    else if(i<4)draft.scale[i-2]=Math.sign(draft.scale[i-2])*value/100;
    else draft.angle=value;
    update();
  });

  function updateLasso(end,final=false){
    const step=selectionLassoStep(gesture.path,limitPoint(end,owner?.canvasRect),canvasCoordinates(canvas),final);
    gesture.path=step.path;region=step.region;
  }

  function updateMarquee(p,event){
    const {kind}=gesture;
    const previous=gesture.last;
    gesture.last=p;
    if(gesture.reposition){
      const shift=selectionShift(region,previous,p,owner);
      gesture.start=gesture.start.map((n,i)=>n+shift[i]);
      gesture.end=gesture.end.map((n,i)=>n+shift[i]);
      region=offsetUVSelection(region,shift);
      return;
    }
    const {start,offset}=gesture;
    if(!event.altKey)gesture.altMode=false;
    const centered=event.altKey&&!gesture.altMode;
    const square=lockShape(event),frame=owner?.canvasRect;
    const axes=square&&frame?canvasCoordinates(canvas):null;
    const {end,rect}=marqueeGeometry(start,p,offset,centered,square,frame,axes?axes.height/axes.width:1);
    gesture.end=end;
    region=kind==='ellipse'?{rect,polygon:selectionEllipse(rect)}:{rect};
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
    const frame=trace.origin.canvasRect;
    const {cursor,close,append}=selectionPolygonCursor(limitPoint(point(event),frame),trace.points[0],trace.points.at(-1),
      canvasCoordinates(canvas),trace.points.length>=3,event.shiftKey);
    trace.cursor=limitPoint(cursor,frame);trace.close=close;
    return append;
  }
  function renderTrace(){
    assign({rect:uvBounds(trace.points),polygon:trace.points.slice()},trace.origin);
    render();
  }
  function finishTrace(){
    if(!trace||trace.points.length<3)return false;
    const {points,before,origin,combination}=trace,rect=uvBounds(points);
    try{
      const shape=finishedShape({rect,polygon:points},origin);
      if(!shape)return false;
      trace=null;
      combine(before.region,shape,combination,origin);
    }catch(error){trace=null;assign(before.region,before.owner);onError(error);}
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
      const append=updateTrace(event);
      if(trace.close)return finishTrace();
      if(trace.points.length>=256){onError(Error('多边形套索最多支持 256 个顶点'));return true;}
      if(append)trace.points.push(trace.cursor);
    }
    renderTrace();
    return true;
  }

  pane.addEventListener('pointerdown',event=>{
    const state=context();
    if(!state.interactive||gesture||request||tool==='none'||event.button!==0||isHandHeld()||
       event.target.closest('.uv-controls,#uv-wipe-control'))return;
    const start=point(event);
    const frame=state.canvasRect;
    if(!draft&&!trace&&frame&&start.some((n,i)=>n<frame[i]||n>frame[i+2]))return;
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
        const rect=[...start,...start];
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
      gesture.shift=selectionShift(before.region,start,p,before.owner);
      render();
    }else{
      gesture.last=p;
      Object.assign(draft,dragSelectionDraft(before,kind,start,p,event.shiftKey));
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
      const {before,combination:mode}=previous;
      try{
        const shape=event.type==='pointerup'&&finishedShape(region,owner);
        if(shape)combine(before.region,shape,mode,owner);
        else{
          assign(before.region,before.owner);
          if(event.type==='pointerup'&&mode==='replace')clear(true);
        }
      }catch(error){assign(before.region,before.owner);onError(error);}
      render();
    }else if(previous.kind==='move-selection'){
      const {before,start}=previous;
      if(event.type!=='pointerup')assign(before.region,before.owner);
      else {
        const shift=selectionShift(before.region,start,point(event),before.owner);
        if(!before.region.coverage)region=moveVector(before.region,shift,before.owner);
        else moveCoverage(before.region,context(),shift);
      }
      render();
    }else if(event.type==='pointerup'){
      // The release can arrive beyond the final coalesced move. Keep a
      // stationary click and the last constrained preview unchanged.
      const {before,kind,start,last=start}=previous,p=point(event);
      if(p.some((v,i)=>v!==last[i])){
        Object.assign(draft,dragSelectionDraft(before,kind,start,p,event.shiftKey));
        update();
      }
    }else if(previous.before){
      draft=previous.before;update();
    }
    event.stopImmediatePropagation();
  }
  for(const name of ['pointerup','pointercancel','lostpointercapture'])pane.addEventListener(name,end,true);
  if(polygonTool)pane.addEventListener('dblclick',event=>{
    if(finishTrace()){event.preventDefault();event.stopImmediatePropagation();}
  },true);
  const observer=new ResizeObserver(render);observer.observe(pane);
  return {dispose(){stopRequest();cancel();observer.disconnect();refinementHistory.close();},choose,selectAll,invert,reselect,loadSelection,start,clear:()=>clear(true),erase,fill,nudge,stop,cancel,apply,sync,render,
    previewOffset(offset){
      if(!previewShift&&!offset)return;
      previewShift=offset;render();
    },
    moveBoundary(offset){
      previewShift=null;
      const state=context(),selected=selectedRegion(state);
      if(!selected)return;
      const transform={offset,scale:[1,1],angle:0,pivot:center(selected.rect)};
      if(selected.coverage)return sample({source:'refine',operation:'reshape',transform},state,selected);
      assign(transformUVSelection(selected,transform,state.canvasRect,nativeBoard(state)),state);render();
    },
    sampleLayer(layerId,source,operation){
      const state=context(),spec={layerId,source,operation};
      if(draft||gesture||trace||!state.active||!state.interactive)return false;
      if(!request)return sample(spec,state);
      if(!request.layers||!sameEditOwner(request.state,state)||request.state.revision!==state.revision)return false;
      request.layers.push(spec);
      return request.done.then(Boolean);
    },
    paintMask:strokes=>{
      const state=context();
      return !draft&&!busySelection()&&state.active&&state.interactive&&
        sample({source:'refine',operation:'quickMask',strokes},state);
    },
    refineLocal:edge=>{const state=context(),selected=selectedRegion(state);return !!selected&&!busySelection()&&!draft&&state.interactive&&
      sample({source:'refine',operation:'localEdge',edge},state,selected);},
    refinementStatus:()=>refinementHistory.status(context()),
    travelRefinement(direction){
      const state=context();
      if(busySelection()||!state.interactive)return false;
      const entry=refinementHistory.travel(state,selectedRegion(state),direction==='redo');
      if(!entry)return false;
      assign(entry.selection,state,true);render();return true;
    },
    fromPath:(path,operation)=>{const state=context();return !draft&&!busySelection()&&state.active&&state.interactive&&
      sample({source:'path',path,operation,feather},state);},
    refine:(operation,pixels)=>{const state=context(),selected=selectedRegion(state);return !!selected&&!busySelection()&&!draft&&state.interactive&&
      sample({source:'refine',operation,pixels},state,selected);},
    setFeather,getFeather:()=>feather,isTracing:()=>!!trace,finishTrace,removeTracePoint,repositionMarquee,
    // Positioning uses the measured native extent, while paint commands
    // still address the coverage raster in its own editing-grid coordinates.
    bounds:()=>{
      const state=context(),selected=!trace&&currentSelection(state);
      return selected?(nativeSelectionBounds(selected,state)??hairlineBounds(selected,state)??selected.rect.slice()):null;
    },
    clip:()=>{const selected=!trace&&currentSelection();return selected?{clip:selected.rect.slice(),...uvShapePayload(selected)}:null;},
    snapshot:()=>{const selected=currentSelection();return selected?{...payload(selected),...(selected.outline?{outline:selected.outline}:{})}:null;},
    pendingSample:()=>request,
    getCombination:()=>combination,hasSelection:()=>!!region&&!trace,isTransforming:()=>!!draft,
    isTransformingBoundary:()=>draft?.boundary===true,isDragging:busySelection};
}
