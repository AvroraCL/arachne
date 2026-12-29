import {lockedAlignment,openSpacing,spacingCopies} from './image-spacing.mjs';
import {alignmentActions,alignmentBounds,previewAlignment} from './image-alignment.mjs';
import {installMoveOptions,pivotGrid,warpActions} from './image-move-options.mjs';
import {recordedGesture,traceTransform} from './ui-gesture.mjs';
import {canvasCoordinates,canvasPoint} from './image-canvas-coordinates.mjs';
import {boundsCenter,imageLayoutTargets,layoutKinds,maskLayoutBounds,maskLayoutTransform,placedImageBounds,rootLayoutBounds,unionImageBounds} from './image-layout.mjs';
import {imageLayoutGesture,imageLayoutNudge,layoutAxes,layoutScale,mapLayoutPoints,selectionPixelAxes} from './uv-selection-geometry.mjs';
import {documentClip,documentFrame,editingSide} from './image-document-size.mjs';
import {hasImageStyle} from './image-text-style.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';
import {checkImageLayerDuplicate} from './image-layer-batch.mjs';
import {chromeButton,createContextActions} from './area-chrome.mjs';

const svgNS='http://www.w3.org/2000/svg';
const element=(tag,cls)=>{const node=document.createElement(tag);if(cls)node.className=cls;return node;};
const svg=(tag,cls)=>{const node=document.createElementNS(svgNS,tag);if(cls)node.setAttribute('class',cls);return node;};
const button=(label,action)=>{const node=element('button');node.type='button';node.textContent=label;node.onclick=action;return node;};
const pixelAxes=({image})=>selectionPixelAxes({canvasRect:documentClip(image),canvasSize:[image.width,image.height]});

export function createImageMoveTool({stage,canvas,parameters,signal,rulers,settings={},context,select,preview,continueSelection,commit,commitCopies,onError,onChange,selection,onTransformState,warp}){
  const options=element('div','editor-toolbar document-move-options');
  const overlay=svg('svg','document-layout-overlay'),guides=svg('g','document-layout-guides');
  const box=svg('g','document-layout-handles'),outline=svg('polygon','document-layout-outline');
  const arm=svg('line','document-layout-arm'),handleNames=['nw','ne','se','sw','n','e','s','w','rotate'];
  const handles=handleNames.map(name=>{
    const handle=svg('circle','document-layout-handle');
    handle.dataset.layoutHandle=name;handle.setAttribute('r',name==='rotate'?'5':'4');return handle;
  });
  const hover=svg('polygon','layout-hover'),ring=svg('polygon','layout-rotate-ring');
  const inside=svg('polygon','layout-rotate-inset'),pivotHandle=svg('circle','layout-reference');
  ring.dataset.layoutHandle='rotate';pivotHandle.dataset.layoutHandle='pivot';pivotHandle.setAttribute('r','5');
  box.append(ring,inside,outline,arm,...handles,pivotHandle);overlay.append(guides,hover,box);stage.append(overlay);

  const snap=element('input');snap.type='checkbox';snap.checked=settings.snap!==false;
  const snapLabel=element('label','document-move-snap');snapLabel.append(snap,'吸附');
  snap.setAttribute('aria-label','吸附参考线');
  snapLabel.title='吸附画布、参考线和可见图层，自动提示相等间距';
  const transformButton=button('联合变换',()=>startTransform());
  const arrangeButton=button('对齐与分布',openAlign);
  const guideButton=button('参考线',openGuides);
  const guideOptions=element('div','document-move-group'),layerActions=element('div','document-move-group');
  const count=element('span','document-move-status');
  const transformOptions=element('div','editor-toolbar document-layout-options');
  const values={};
  const link=button('锁定宽高比',()=>setLinked(!linked));
  let linked=true;
  function setLinked(value){
    linked=value;
    if(link.isConnected)onTransformState?.(!!draft,linked);
    chromeButton(link,linked?'chain':'chainOff','锁定宽高比');
    link.setAttribute('aria-pressed',String(linked));
    link.title=(linked?'已锁定当前宽高比，点击解除':'宽高独立，点击锁定当前比例')+'。拖动时按 Shift 临时切换，Alt 从中心缩放';
  }
  setLinked(true);
  for(const [key,label,step,suffix] of [['x','水平位移',1,' px'],['y','垂直位移',1,' px'],['width','宽度缩放',.1,'%'],['height','高度缩放',.1,'%'],['angle','旋转',.1,'°']]){
    const field=element('label',key==='x'||key==='y'?'document-layout-offset':''),input=element('input');
    const axis=key==='width'?0:key==='height'?1:-1;
    if(axis===1)transformOptions.append(link);
    field.textContent=({x:'X',y:'Y',width:'宽',height:'高'})[key]??label;field.title=label;input.type='number';input.step=step;input.setAttribute('aria-label',label);
    input.dataset.scrubNumber='';input.dataset.scrubSuffix=suffix;
    if(axis>=0){input.min=5;input.max=800;}
    if(key==='angle'){input.min=-360;input.max=360;}
    input.onchange=()=>{
      if(!draft)return;
      const n=input.valueAsNumber;
      if(!Number.isFinite(n)){syncFields(true);return;}
      const next={...draft.transform,offset:[...draft.transform.offset]};
      if(axis>=0){
        const pair=[...layoutAxes(next.scale)],i=1-axis;
        const value=Math.min(8,Math.max(.05,n/100));
        if(linked){
          const ratio=Math.min(8/pair[i],Math.max(.05/pair[i],value/pair[axis]));
          pair[i]=Math.min(8,Math.max(.05,pair[i]*ratio));
          pair[axis]=Math.min(8,Math.max(.05,pair[axis]*ratio));
        }else pair[axis]=value;
        next.scale=layoutScale(...pair);
      }
      else if(key==='angle')next.angle=n;
      else{
        const i=key==='x'?0:1;
        next.offset[i]=n/pixelAxes(draft.state)[i];
      }
      update(next);syncFields(true);
    };
    values[key]=input;field.append(input);transformOptions.append(field);
  }
  transformOptions.append(button('应用',apply),button('取消',()=>cancel()));
  let alignOrigin,spacingPanel;
  const arrangeMenu=createContextActions('对齐与分布',onError);
  arrangeMenu.bindTrigger(arrangeButton);
  rulers.bindTrigger(guideButton);
  guideOptions.append(snapLabel,guideButton);
  layerActions.append(transformButton,arrangeButton);
  options.append(guideOptions,layerActions,count);
  const cancelWaiting=button('取消变换',()=>cancel());
  cancelWaiting.hidden=true;
  parameters.append(options,transformOptions,cancelWaiting);

  let active=false,gesture=null,draft=null,pick=null,boundsRequest=null,inputSequence=0;
  let requestedTransform=null;
  const clicks=[];
  let drainingClicks=false,applyingClick=false;
  let measurements=new Map(),measurementKey='',measurementError=null;
  let snapped=[null,null],distances;
  const idKey=state=>JSON.stringify([state.origin?.id,state.origin?.revision,state.origin?.documentId]);
  const current=state=>idKey(state)===idKey(context());
  const selectionKey=(state,revision=state.origin?.revision)=>JSON.stringify([state.origin?.id,revision,state.origin?.documentId,
    state.ids,state.origin?.layerId,state.origin?.target]);
  const identity=(pivot=[0,0])=>({pivot,offset:[0,0],scale:1,angle:0});
  // Keep focus on the mask thumbnail for both operations. The normal Rust
  // layout plan transforms all linked masks together with the layer tree.
  const detached=state=>state.mask?.maskLinked===false;
  const plan=state=>detached(state)?{roots:[state.mask],targets:[]}:imageLayoutTargets(state.image.layers,state.ids);
  const boundsFor=(state,layer)=>state.pixelBounds&&state.ids[0]===layer.id?state.pixelBounds:
    placedImageBounds(layer,state.assets)??measurements.get(layer.id);
  const selectedBounds=(state,roots,measure=layer=>boundsFor(state,layer))=>detached(state)?[{id:state.mask.id,bounds:maskLayoutBounds(state.mask,state.image)}]:
    roots.map(root=>({id:root.id,bounds:rootLayoutBounds(state.image.layers,root,measure)})).filter(item=>item.bounds);
  const point=event=>{
    return canvasPoint(canvas,event);
  };
  function copyTarget(state,region){
    if(region){
      const layer=state.image.layers.find(item=>item.id===state.ids[0]);
      if(state.ids.length!==1||layer?.kind!=='pixel')throw Error('复制选区需要单个像素层。按 Ctrl+D 取消选区后可复制整层');
      if(layer.alphaLocked||!layer.visible)throw Error('请先显示图层并解锁透明像素');
      return {region};
    }
    const {roots}=checkImageLayerDuplicate(state.image.layers,state.ids);
    return {copyIds:roots.map(()=>crypto.randomUUID())};
  }
  const command=(state,transforms,copy)=>{
    if(copy?.region){
      const {clip:rect,...shape}=copy.region;
      return {op:'image',action:'transform',documentId:state.origin.documentId,layerId:state.ids[0],
        transform:{rect,...shape,offset:transforms[0].offset,scale:[1,1],angle:0,copy:true,interpolation:'linear'}};
    }
    if(detached(state)){
      return {op:'image',action:'transformMask',documentId:state.origin.documentId,layerId:state.mask.id,
        transform:maskLayoutTransform(transforms[0])};
    }
    return {op:'image',action:'layoutLayers',documentId:state.origin.documentId,transforms,...(copy&&{copyIds:copy.copyIds})};
  };
  const isChanged=transform=>transform.angle!==0||transform.scale!==1||transform.offset.some(n=>Math.abs(n)>1e-8);
  snap.onchange=()=>{snapped=[null,null];distances=null;onChange();layout();};

  async function probe(state,fields,controller){
    const response=await fetch('/api/projects/'+state.origin.id+'/paint/image-layout-probe',{
      method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
      body:JSON.stringify({revision:state.probeRevision??state.origin.revision,documentId:state.origin.documentId,layerIds:[],nativePixel:fields.point?true:undefined,...fields})
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error);
    return result;
  }
  const markPivot=pivotGrid(transformOptions,index=>{
    if(!draft)return;
    const [l,t,r,b]=draft.bounds;
    setPivot([l+(r-l)*(index%3)/2,t+(b-t)*Math.floor(index/3)/2],index);
  });
  const picking=installMoveOptions({options,settings,stage,signal,context,point,select,layout,onChange,
    probe,probeHit,onError,isMoving:()=>active&&!gesture&&!requestedTransform,isDraft:()=>!!draft,transformMenu,
    drawHover(state,layer){
      const bounds=layer&&selectedBounds(state,[layer])[0]?.bounds;
      if(!bounds){hover.removeAttribute('points');return;}
      const [l,t,r,b]=bounds;
      hover.setAttribute('points',[[l,t],[r,t],[r,b],[l,b]].map(overlayCoordinates()).join(' '));
    }});
  function effective(tr){
    if(!draft?.flip)return tr;
    const [x,y]=layoutAxes(tr.scale);
    return {...tr,scale:layoutScale(x*draft.flip[0],y*draft.flip[1])};
  }
  // Rebase the same affine transform. Moving only the pivot never writes pixels.
  function rebase(tr,pivot){
    const [mapped]=mapLayoutPoints([pivot],effective(tr));
    return {...tr,pivot,offset:mapped.map((n,i)=>n-pivot[i])};
  }
  function setPivot(pivot,index){
    const tr=draft.transform,{offset}=rebase(tr,pivot);
    if([...pivot,...offset].some(n=>!Number.isFinite(n)||Math.abs(n)>8))return;
    draft.transform={...tr,pivot,offset};draft.pivotIndex=index;
    positionOverlay(draft.bounds,overlayCoordinates());
  }
  function transformMenu(){
    const actions=['水平翻转','垂直翻转'].map((label,i)=>({label,run(){
      if(!draft)return;
      draft.flip??=[1,1];draft.flip[i]*=-1;
      draft.presented=false;update(draft.transform);
    }}));
    const {state}=draft,layer=state.image.layers.find(l=>l.id===state.ids[0]);
    if(!state.mask&&state.ids.length===1&&['image','shape','pixel'].includes(layer?.kind)){
      const convert=layer.kind==='pixel';
      const switchTo=async kind=>{
        if(!draft||draft.state!==state||!current(state))return;
        if(await apply())await warp(kind,convert);
      };
      const modes=warpActions(switchTo);
      actions.push(null);
      if(convert||isChanged(effective(draft.transform)))
        actions.push({label:convert?'应用并转为内嵌对象后变形':'应用当前变换后变形',children:modes});
      else actions.push(...modes);
    }
    return actions;
  }
  function measure(state){
    const key=idKey(state);
    if(key!==measurementKey){
      boundsRequest?.abort();boundsRequest=null;measurements=new Map();measurementError=null;measurementKey=key;
    }
    const layers=state.image?.layers.filter(layer=>layer.kind==='pixel'&&!measurements.has(layer.id)&&
      !(state.pixelBounds&&state.ids[0]===layer.id)&&
      (layer.raster||layer.strokes?.length))??[];
    if(!layers.length||boundsRequest||measurementError)return;
    const controller=new AbortController();boundsRequest=controller;
    void probe(state,{layerIds:layers.map(layer=>layer.id)},controller).then(({bounds})=>{
      if(boundsRequest!==controller||!current(state))return;
      measurements=new Map([...measurements,...Object.entries(bounds)]);
    }).catch(error=>{
      if(!controller.signal.aborted){measurementError=error.message;onError(error);}
    }).finally(()=>{
      if(boundsRequest!==controller)return;
      boundsRequest=null;
      const request=requestedTransform;
      requestedTransform=null;
      const next=context();
      if(request&&active&&request.sequence===inputSequence&&selectionKey(request.state)===selectionKey(next)&&startTransform())return;
      layout();
    });
  }
  function addLine(host,a,b,cls){
    const line=svg('line',cls);
    line.setAttribute('x1',a[0]);line.setAttribute('y1',a[1]);
    line.setAttribute('x2',b[0]);line.setAttribute('y2',b[1]);host.append(line);
  }
  function syncFields(force=false){
    if(!draft)return;
    const {offset,scale,angle}=draft.transform;
    const [sx,sy]=layoutAxes(scale);
    const [px,py]=pixelAxes(draft.state);
    for(const [key,value] of Object.entries({x:offset[0]*px,y:offset[1]*py,width:sx*100,height:sy*100,angle})){
      const field=values[key],number=Number(value.toFixed(2));
      if((force||document.activeElement!==field)&&field.valueAsNumber!==number)field.value=number;
    }
  }
  function layout(){
    const state=context();
    if((spacingPanel||arrangeMenu.isOpen())&&(!active||draft||!state.enabled||selectionKey(state)!==alignOrigin)){
      arrangeMenu.close();spacingPanel?.close();
    }
    if(nudges&&nudges.owner!==selectionKey(state,null))nudges=null;
    if(!applyingClick&&clicks.length&&clicks[0].selection!==selectionKey(state))clearClicks();
    if(requestedTransform&&selectionKey(requestedTransform.state)!==selectionKey(state))requestedTransform=null;
    // A delayed auto-pick belongs to the selection that started the drag.
    // A chained move validates its own saved revision in pickAfterMove.
    if(pick&&!pick.previousBounds&&selectionKey(pick.state)!==selectionKey(state)){
      pick.controller.abort();pick=null;
    }
    if(draft&&(!current(draft.state)||state.ids.join()!==draft.state.ids.join()||state.mask?.id!==draft.state.mask?.id)){
      release();draft=null;preview(null);
    }
    picking.clearHover();
    onTransformState?.(active&&!!(draft||requestedTransform),linked,!!requestedTransform);
    cancelWaiting.hidden=!active||!requestedTransform;
    stage.toggleAttribute('data-layout-waiting',!cancelWaiting.hidden);
    options.hidden=!active||!!draft||!!requestedTransform;
    transformOptions.hidden=!active||!draft;
    overlay.toggleAttribute('hidden',!active);
    stage.toggleAttribute('data-image-move',active);
    if(!active)return;
    measure(state);
    let roots=[],reason='',locked;
    if(!state.enabled)reason=state.reason;
    else if(state.ids.length)try{({roots}=plan(state));}
    catch(error){
      reason=error.message;
      if(error.status===423&&!state.mask&&state.ids.length>1)locked=lockedAlignment(state.image.layers,state.ids);
    }
    const items=selectedBounds(state,roots);
    const bounds=draft?.bounds??unionImageBounds(items.map(item=>item.bounds));
    const ready=!!bounds&&items.length===roots.length&&!reason;
    const status=reason||(!state.ids.length?'单击画布选择图层':state.mask?(detached(state)?'仅移动蒙版':'与图层一起移动'):
      boundsRequest&&!ready?'正在读取图层边界…':measurementError&&!ready?measurementError:
      state.ids.length>1?state.ids.length+' 层已选':'');
    count.textContent=count.title=status;
    count.hidden=!status;
    layerActions.hidden=!state.ids.length;
    transformButton.textContent=detached(state)?'变换蒙版':'联合变换';
    transformButton.disabled=!ready;transformButton.title=reason;
    snapLabel.hidden=arrangeButton.hidden=!!state.mask;
    const canPin=!!locked&&selectedBounds(state,locked.roots).length===locked.roots.length;
    arrangeButton.disabled=(!ready&&!canPin)||!!state.pendingMove;
    arrangeButton.title=canPin?'固定「'+locked.fixed.name+'」，只调整其他图层':reason||(state.pendingMove?'请等待移动完成':'对齐画板、选区或图层，虚线预览新位置');
    guideButton.disabled=!state.image;
    positionOverlay(bounds,overlayCoordinates());
    spacingPanel?.update();
  }
  function overlayCoordinates(view=canvasCoordinates(canvas)){
    return view.toLocal(stage.getBoundingClientRect());
  }
  function spacingGuides(axis,edges,mid,svgPoint){
    const scale=pixelAxes(draft.state)[axis];
    const px=Number(((edges[1]-edges[0])*scale).toFixed(2))+' px';
    const point=v=>svgPoint(axis?[mid,v]:[v,mid]);
    const group=svg('g','document-equal-spacing');
    guides.append(group);
    for(const k of [0,2]){
      const a=point(edges[k]),b=point(edges[k+1]);
      const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
      if(length<1)continue;
      const nx=-dy/length,ny=dx/length;
      addLine(group,a,b,'document-snap-line');
      for(const [x,y] of [a,b]){
        addLine(group,[x-4*nx,y-4*ny],[x+4*nx,y+4*ny],'document-snap-line');
      }
      // Keep text upright even when the user rotates or mirrors the canvas.
      const width=px.length*7+10;
      if(k&&Math.hypot(...point(edges[0]).map((v,i)=>v-a[i]))<width+4)continue;
      const badge=svg('g'),plate=svg('rect'),label=svg('text');
      const side=axis?(nx<0?1:-1):(ny<0?1:-1),offset=axis?width/2+6:16;
      badge.setAttribute('transform','translate('+[(a[0]+b[0])/2+nx*offset*side,(a[1]+b[1])/2+ny*offset*side]+')');
      plate.setAttribute('x',-width/2);plate.setAttribute('y',-9);
      plate.setAttribute('width',width);plate.setAttribute('height',18);plate.setAttribute('rx',3);
      plate.setAttribute('fill','#27232a');label.setAttribute('fill','#ffb8e6');
      label.setAttribute('font-size','11');label.setAttribute('text-anchor','middle');
      label.setAttribute('y',4);label.textContent=px;
      badge.append(plate,label);group.append(badge);
    }
  }
  function positionOverlay(bounds,svgPoint){
    guides.replaceChildren();
    for(const [i,axis] of ['x','y'].entries()){
      if(snapped[i]!==null&&!distances?.[i]){
        const value=snapped[i],ends=i?[[0,value],[1,value]]:[[value,0],[value,1]];
        addLine(guides,...ends.map(svgPoint),'document-snap-line');
      }
    }
    box.toggleAttribute('hidden',!bounds);
    if(!bounds)return;
    const [l,t,r,b]=bounds,transform=draft?effective(draft.transform):identity();
    const mapped=mapLayoutPoints([[l,t],[r,t],[r,b],[l,b]],transform);
    if(distances&&draft)distances.forEach((edges,i)=>{
      if(edges)spacingGuides(i,edges,(mapped[0][1-i]+mapped[2][1-i])/2,svgPoint);
    });
    const corners=mapped.map(svgPoint);
    const points=corners.join(' ');
    for(const item of [outline,ring,inside])item.setAttribute('points',points);
    box.toggleAttribute('data-transforming',!!draft||picking.showHandles());
    box.toggleAttribute('data-editing',!!draft);
    if(draft){
      markPivot(draft.pivotIndex??4);
      const [x,y]=svgPoint(transform.pivot.map((n,i)=>n+transform.offset[i]));
      pivotHandle.setAttribute('cx',x);pivotHandle.setAttribute('cy',y);
    }
    const top=corners[0].map((v,i)=>(v+corners[1][i])/2),edge=corners[1].map((v,i)=>v-corners[0][i]);
    const length=Math.hypot(...edge)||1;
    const side=layoutAxes(transform.scale).reduce((a,b)=>Math.sign(a*b),1);
    const rotation=[top[0]+edge[1]/length*22*side,top[1]-edge[0]/length*22*side];
    const sides=corners.map((p,i)=>p.map((n,j)=>(n+corners[(i+1)%4][j])/2));
    const cursors=['ew','nwse','ns','nesw'];
    const center=sides[0].map((n,j)=>(n+sides[2][j])/2);
    for(const [i,[x,y]] of [...corners,...sides,rotation].entries()){
      if(i<8){
        const direction=Math.round(Math.atan2(y-center[1],x-center[0])*4/Math.PI);
        handles[i].style.cursor=cursors[(direction+4)%4]+'-resize';
        handles[i].toggleAttribute('hidden',i>=4&&Math.hypot(...corners[i-4].map((n,j)=>n-sides[i-4][j]))<10);
      }
      handles[i].setAttribute('cx',x);handles[i].setAttribute('cy',y);
    }
    arm.setAttribute('x1',top[0]);arm.setAttribute('y1',top[1]);arm.setAttribute('x2',rotation[0]);arm.setAttribute('y2',rotation[1]);
    syncFields();
  }
  function openAlign(event){
    const state=context();
    if(!state.enabled||state.pendingMove||state.mask)return;
    let resolved;
    try{resolved=plan(state);}
    catch(error){
      if(error.status===423)resolved=lockedAlignment(state.image.layers,state.ids);
      if(!resolved)return onError(error);
    }
    const {roots,fixed}=resolved;
    const items=selectedBounds(state,roots,layer=>alignmentBounds(layer,l=>boundsFor(state,l)));
    if(!items.length||items.length!==roots.length)return;
    const rect=event.currentTarget.getBoundingClientRect();
    const bounds=new Map(items.map(item=>[item.id,item.bounds]));
    const key=alignOrigin=selectionKey(state);
    const valid=()=>active&&!draft&&key===selectionKey(context());
    const align={
      items,image:state.image,activeId:state.origin.layerId,fixed,
      preview:transforms=>valid()?previewAlignment(overlay,bounds,transforms,overlayCoordinates()):undefined,
      apply:(transforms,copy=false)=>{
        if(!valid()||!context().enabled)throw Error('图层或画板已变化，请重新选择对齐方式');
        if(!transforms.length)return;
        if(copy)return commitCopies(spacingCopies(state.image.layers,state.origin,transforms),state.origin);
        return commit(command(state,transforms),state.origin);
      }
    };
    const actions=alignmentActions({...align,clip:selection.bounds(),spacing:()=>{
      if(!valid())return;
      spacingPanel=openSpacing({...align,trigger:arrangeButton,stage,onClose(){spacingPanel=null;},onError});
    }});
    const label=fixed?'固定「'+fixed.name+'」':items.length>1?'对齐所选图层':'对齐画板';
    arrangeMenu.open({clientX:rect.left,clientY:rect.bottom},label,actions);
  }
  function openGuides(event){
    rulers.openMoveGuides(event);
  }
  function makeDraft(state,duplicate=false){
    if(!state.enabled){if(state.reason)onError(Error(state.reason));return null;}
    let layoutPlan,copy;
    try{
      layoutPlan=plan(state);
      if(duplicate)copy=copyTarget(state,selection.clip());
    }catch(error){onError(error);return null;}
    const items=selectedBounds(state,layoutPlan.roots);
    if(!copy?.region&&(!items.length||items.length!==layoutPlan.roots.length)){onError(Error('请等待所选图层的边界就绪'));return null;}
    const bounds=copy?.region?.clip??unionImageBounds(items.map(item=>item.bounds));
    return {state,bounds,copy,targets:layoutPlan.targets,transform:{...identity(boundsCenter(bounds)),layerIds:state.ids}};
  }
  function startTransform(){
    if(!active||draft||gesture)return false;
    const state=context();
    clearClicks();
    pick?.controller.abort();pick=null;
    if(state.enabled&&!detached(state)&&boundsRequest){
      requestedTransform={state,sequence:inputSequence};
      stage.focus({preventScroll:true});
      layout();return true;
    }
    draft=makeDraft(state);
    if(draft)stage.focus({preventScroll:true});
    layout();return !!draft;
  }
  function update(transform,view,render=true){
    if(!draft)return;
    const [sx,sy]=layoutAxes(transform.scale);
    if(![sx,sy].every(n=>n>=.05&&n<=8)||Math.abs(transform.angle)>360||transform.offset.some(value=>Math.abs(value)>8))return;
    if(draft.targets.some(layer=>{
      if(layer.scale===undefined)return false;
      if(sx===sy)return layer.scale*sx<1/4096||layer.scale*sx>4;
      const s=Math.sin(layer.rotation*Math.PI/180)**2;
      return (layer.stretch??[1,1]).some((v,i)=>{
        const factor=i?sy+(sx-sy)*s:sx+(sy-sx)*s;
        return Math.abs(v*factor)<.05||Math.abs(v*factor)>8;
      });
    }))return;
    if(recordedGesture){
      const {pivot,offset,angle}=transform;
      const [x,y]=layoutAxes(effective(transform).scale);
      traceTransform(draft,[...pivot,0,0,1,0,1],[...pivot,...offset,x,angle,y]);
    }
    if(!render){draft.transform=transform;return;}
    // The first update opens the transform controls. During the gesture their
    // layout is stable; read coordinates before moving the preview surface.
    const currentDraft=draft,previous=draft.transform,coordinates=transformOptions.hidden?null:overlayCoordinates(view);
    draft.transform=transform;
    // Pointer-up usually repeats the last move. It must commit the edit, but
    // does not need another composite of exactly the same pixels.
    if(!draft.presented||previous.angle!==transform.angle||layoutAxes(previous.scale).some((n,i)=>n!==(i?sy:sx))||
       previous.offset.some((v,i)=>v!==transform.offset[i])||previous.pivot.some((v,i)=>v!==transform.pivot[i])){
      draft.presented=true;
      const edit=effective(transform);
      preview(isChanged(edit)?command(draft.state,[edit],draft.copy):null);
    }
    if(coordinates&&draft===currentDraft)positionOverlay(draft.bounds,coordinates);
    else layout();
  }
  function release(){
    const pointer=gesture?.pointer;
    stage.removeAttribute('data-copy-drag');
    gesture=null;snapped=[null,null];distances=null;
    if(pointer!==undefined&&stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
  }
  function clearClicks(){
    for(const click of clicks)click.controller.abort();
    clicks.length=0;
  }
  function cancel(){
    if(spacingPanel){spacingPanel.close();return true;}
    const queued=nudges?.steps.length;
    nudges=null;
    if(!draft&&!gesture&&!pick&&!requestedTransform&&!clicks.length)return !!queued;
    requestedTransform=null;
    inputSequence++;
    clearClicks();
    pick?.controller.abort();pick=null;
    const restore=!!draft||gesture?.continued;
    release();draft=null;
    if(restore)preview(null);
    layout();return true;
  }
  async function apply(){
    if(!draft)return;
    const {state,recording,copy}=draft,transform=effective(draft.transform);
    if(recording&&!copy?.region&&isChanged(transform))recordedGesture?.({op:'drag',target:'image.transform',writes:1,value:{
      kind:'layout',ids:state.ids,mask:detached(state),document:state.origin.documentId,path:recording.path,...(copy&&{copy:true})
    }});
    release();draft=null;
    try{return !isChanged(transform)||await commit(command(state,[transform],copy),state.origin);}
    finally{if(!isChanged(transform))preview(null);layout();}
  }
  function translate(base,start,pointer,shift,allowSnap,view){
    const state=draft.state;
    let snapInput;
    if(!state.mask&&snap.checked&&allowSnap){
      const rect=view??canvasCoordinates(canvas);
      if(draft.measured!==measurements){
        const ignored=new Set(draft.copy?[]:draft.targets.map(layer=>layer.id));
        draft.nearby=state.image.layers.filter(layer=>layoutKinds.includes(layer.kind)&&!ignored.has(layer.id)&&layerIsVisible(state.image.layers,layer))
          .map(layer=>boundsFor(state,layer)).filter(Boolean);
        draft.measured=measurements;
      }
      snapInput={bounds:draft.bounds,frame:documentClip(state.image),nearby:draft.nearby,tolerance:[6/rect.width,6/rect.height],guides:rulers.snapTargets()};
    }
    const layer=draft.targets.length===1&&draft.targets[0];
    const pixels=gesture?.operation!=='transform'&&!state.mask&&layer&&!layer.maskEnabled&&
      (layer.kind==='image'||layer.kind==='pixel')&&!layer.warp&&!layer.embedded;
    const {transform,snapped:matches,distances:gaps}=imageLayoutGesture(base,pixels?'movePixels':'move',start,pointer,shift,snapInput,pixels?pixelAxes(state):null);
    snapped=matches;distances=gaps;
    return transform;
  }
  function capture(event,kind,working,operation){
    gesture={pointer:event.pointerId,start:point(event),startClient:[event.clientX,event.clientY],kind,base:working?.transform,
      operation,state:context(),moved:false,sequence:++inputSequence};
    gesture.copy=event.altKey&&operation!=='transform'&&!gesture.state.mask;
    stage.toggleAttribute('data-copy-drag',gesture.copy);
    stage.setPointerCapture(event.pointerId);
  }
  function localPixelHit(state,[u,v]){
    const frame=state.pickFrame,request=frame?.request;
    if(!request||request.operation||request.inspectMask||request.size!==editingSide||
       request.id!==state.origin.id||request.revision!==state.probeRevision||
       request.documentId!==state.origin.documentId||idKey(state)!==measurementKey)return;
    const [ox,oy,width,height]=documentFrame(state.image);
    const x=Math.min(editingSide-1,Math.floor(u*editingSide))-ox,y=Math.min(editingSide-1,Math.floor(v*editingSide))-oy;
    if(x<0||y<0||x>=width||y>=height||width!==state.image.width||height!==state.image.height)return;
    let candidate=null;
    for(const layer of state.image.layers){
      if(!layer.visible||!layer.opacity)continue;
      if(layer.kind!=='pixel'||layer.parentId||layer.clipped||layer.blend!=='normal'||layer.blendIf||
         layer.edgeDecontaminate||hasImageStyle(layer))return;
      if(!layer.raster&&!layer.strokes?.length)continue;
      const bounds=boundsFor(state,layer);
      if(!bounds)return;
      if(u<bounds[0]||v<bounds[1]||u>=bounds[2]||v>=bounds[3])continue;
      if(candidate)return;
      candidate=layer.id;
    }
    const alpha=frame.pixels[4*(y*width+x)+3];
    if(alpha===0)return null;
    if(alpha>1&&candidate)return candidate;
  }
  function probeHit(state,point,controller){
    const hit=localPixelHit(state,point);
    if(hit!==undefined)return Promise.resolve(picking.resolve(state,hit));
    const width=canvasCoordinates(canvas).width;
    const resolution=width>=1024?1024:width>=512?512:256;
    return probe(state,{point,resolution},controller).then(({hit})=>picking.resolve(state,hit)).catch(error=>{
      if(!controller.signal.aborted&&current(state))onError(error);
    });
  }
  async function pickAfterMove(g,at,controller){
    const before=g.state,{saved,revision}=before.pendingMove;
    const matches=state=>!controller.signal.aborted&&active&&g.sequence===inputSequence&&
      state.probeRevision===revision&&state.origin.id===before.origin.id&&
      state.origin.documentId===before.origin.documentId&&state.origin.target===before.origin.target&&
      state.origin.layerId===before.origin.layerId&&state.ids.join()===before.ids.join();
    if(!await saved)return;
    const savedState=context();
    if(!matches(savedState))return;
    const hit=await probeHit(savedState,at,controller);
    const latest=context();
    if(!matches(latest))return;
    g.state=latest;
    return hit;
  }
  const outsideImage=at=>at.some(n=>n<0||n>1);
  stage.addEventListener('pointerdown',event=>{
    const state=context();
    if(!active||requestedTransform||!state.enabled||event.button!==0||gesture||state.space||event.target.closest('button,input,.document-save-recovery,.document-rulers,.document-guide-line'))return;
    const at=point(event),handle=event.target.dataset.layoutHandle;
    const outside=outsideImage(at),extend=event.shiftKey||event.metaKey||event.ctrlKey;
    const items=state.ids.length?selectedBounds(state,planIfAvailable(state)):[];
    const insideSelected=items.some(({bounds})=>at[0]>=bounds[0]&&at[0]<=bounds[2]&&at[1]>=bounds[1]&&at[1]<=bounds[3]);
    if(!draft&&outside&&!insideSelected&&(extend||!state.ids.length&&!clicks.length))return;
    event.preventDefault();event.stopImmediatePropagation();stage.focus({preventScroll:true});
    pick?.controller.abort();pick=null;
    picking.clear();
    if(!draft&&handle&&picking.showHandles())draft=makeDraft(state);
    if(draft){
      const kind=!handle?'move':handle==='pivot'?'pivot':handle==='rotate'?'rotate':handle.length===2?'corner':
        handle==='e'||handle==='w'?'width':'height';
      capture(event,kind,draft,'transform');return;
    }
    capture(event,'move',null,extend?'extend':'replace');
    // In an existing selection, preserve the whole set for a drag (including off-canvas bounds).
    // Outside it, resolve the hit on pointer-down so an unselected layer can be dragged.
    gesture.manual=!!state.mask||!picking.autoSelect()&&!event.metaKey&&!event.ctrlKey;
    if(gesture.manual||gesture.copy&&selection.hasSelection())return;
    if(!insideSelected){
      if(outside){gesture.hit=Promise.resolve(null);return;}
      const g=gesture;
      const controller=g.controller=new AbortController();pick=g;
      if(state.pendingMove)g.previousBounds=measurements;
      g.hit=(state.pendingMove?pickAfterMove(g,at,controller):probeHit(g.state,at,controller))
        .finally(()=>{if(pick===g)pick=null;});
    }else if(!gesture.copy)gesture.continued=continueSelection?.();
  },{capture:true,signal});
  function planIfAvailable(state){
    try{return plan(state).roots;}catch{return [];}
  }
  function beginDrag(g,event){
    clearClicks();
    // Latch the modifier at drag start, including a key press between the
    // mouse down and the first movement. Releasing Alt must not move the source.
    if(g.copy||!event.altKey||g.operation==='transform'||g.state.mask)return;
    g.copy=true;
    stage.setAttribute('data-copy-drag','');
    if(g.continued){preview(null);g.continued=false;}
    if(selection.hasSelection()){g.controller?.abort();g.hit=null;}
  }
  function movePointer(g,event,at,view,render=true){
    update(translate(g.base,g.start,at,event.shiftKey,g.copy||!event.altKey,view),view,render);
  }
  function updatePointer(g,event,at,view){
    if(g.kind==='move'){movePointer(g,event,at,view);return;}
    if(g.kind==='pivot'){
      const tr=effective(g.base),[[x,y]]=mapLayoutPoints([at],{...identity(tr.pivot.map((n,i)=>n+tr.offset[i])),angle:-tr.angle});
      const axes=layoutAxes(tr.scale);
      setPivot([x,y].map((n,i)=>tr.pivot[i]+(n-tr.pivot[i]-tr.offset[i])/axes[i]),-1);
      return;
    }
    const resize=g.kind!=='rotate';
    const constrained=resize?linked!==event.shiftKey:event.shiftKey;
    const options=resize?{bounds:draft.bounds,center:event.altKey}:undefined;
    // Handle distances in the kernel are measured from the box centre.
    const base=resize?rebase(g.base,boundsCenter(draft.bounds)):g.base;
    const next=imageLayoutGesture(base,g.kind,g.start,at,constrained,options).transform;
    update(resize?rebase(next,g.base.pivot):next,view);
  }
  function startDraggedLayer(g,hit){
    if(!hit||!active||g.controller?.signal.aborted||g.sequence!==inputSequence||selectionKey(g.state)!==selectionKey(context()))return false;
    const previous=g.previousBounds&&!g.state.ids.includes(hit)?g.previousBounds.get(hit):null;
    select(hit,false);
    const state=context();
    if(state.ids.length!==1||state.ids[0]!==hit)return false;
    // Only the previously selected layer was written. Its siblings keep their
    // measured bounds until the next revision's bounds request completes.
    const working=makeDraft(previous&&!state.pixelBounds?{...state,pixelBounds:previous}:state,g.copy);
    if(!working)return false;
    g.base=working.transform;draft=working;return true;
  }
  stage.addEventListener('pointermove',event=>{
    if(!active)return;
    if(!gesture)stage.toggleAttribute('data-copy-drag',event.altKey&&!draft&&!context().mask);
    const view=canvasCoordinates(canvas),at=view.fromClient(event.clientX,event.clientY);
    if(!gesture&&event.target===canvas)rulers.rememberPoint(at);
    if(gesture?.pointer!==event.pointerId)return;
    event.stopImmediatePropagation();
    const g=gesture;
    if(!g.moved&&Math.hypot(event.clientX-g.startClient[0],event.clientY-g.startClient[1])<3)return;
    g.last={event,at};
    if(!g.moved){
      g.moved=true;
      beginDrag(g,event);
      if(!draft){
        if(g.hit){
          void g.hit.then(hit=>{
            if(gesture===g&&startDraggedLayer(g,hit))movePointer(g,g.last.event,g.last.at);
          });
          return;
        }
        const working=makeDraft(g.state,g.copy);
        if(!working){release();return;}
        g.base=working.transform;draft=working;
      }
    }
    if(draft)updatePointer(g,event,at,view);
  },{capture:true,signal});
  function enqueueClick(g,at){
    if(!current(g.state)){
      g.controller?.abort();
      return;
    }
    const controller=g.controller??new AbortController();
    if(pick===g)pick=null;
    const extend=g.operation==='extend';
    if(!extend)clearClicks();
    const result=outsideImage(at)?null:g.hit??probeHit(g.state,at,controller);
    clicks.push({controller,result,extend,selection:selectionKey(context())});
    if(!drainingClicks)void applyClicks();
  }
  async function applyClicks(){
    drainingClicks=true;
    try{
      while(clicks.length){
        const click=clicks[0],hit=await click.result;
        if(clicks[0]!==click)continue;
        if(!active||click.selection!==selectionKey(context())){clearClicks();break;}
        clicks.shift();
        if(hit===undefined||hit===null&&click.extend)continue;
        // Network replies can arrive out of order. Apply each modifier to the
        // selection produced by the preceding click.
        applyingClick=true;
        try{select(hit,click.extend);}
        finally{applyingClick=false;}
        const selected=selectionKey(context());
        for(const pending of clicks)pending.selection=selected;
      }
    }finally{drainingClicks=false;}
  }
  stage.addEventListener('pointerup',event=>{
    if(gesture?.pointer!==event.pointerId)return;
    event.preventDefault();event.stopImmediatePropagation();
    const g=gesture,at=point(event);
    const moved=g.moved||Math.hypot(event.clientX-g.startClient[0],event.clientY-g.startClient[1])>=3;
    if(moved&&!g.moved&&g.operation!=='transform'){
      beginDrag(g,event);
      if(!g.hit){
        const working=makeDraft(g.state,g.copy);
        if(working){g.base=working.transform;draft=working;}
      }
    }
    if(draft&&moved)updatePointer(g,event,at);
    release();
    if(g.operation==='transform'){layout();return;}
    if(moved){
      if(draft)void apply().catch(onError);
      else if(g.hit)void g.hit.then(hit=>{
        if(!gesture&&!draft&&startDraggedLayer(g,hit)){
          // If the previous write held this gesture until after release, go
          // straight to the saved frame instead of rendering an obsolete draft.
          movePointer(g,event,at,undefined,!g.previousBounds);
          return apply();
        }
      }).catch(onError);
      return;
    }
    if(g.continued)preview(null);
    if(g.manual||g.copy){g.controller?.abort();return;}
    if(g.previousBounds){
      void g.hit.then(hit=>{
        if(hit!==undefined&&active&&inputSequence===g.sequence)enqueueClick(g,at);
      }).catch(onError);
    }else if(!g.state.mask||outsideImage(at))enqueueClick(g,at);
  },{capture:true,signal});
  for(const name of ['pointercancel','lostpointercapture'])stage.addEventListener(name,event=>{
    if(gesture?.pointer===event.pointerId)cancel();
  },{signal});
  window.addEventListener('keydown',event=>{
    if(event.key==='Alt'&&active&&!gesture&&!draft&&!context().mask)stage.setAttribute('data-copy-drag','');
  },{signal});
  for(const name of ['keyup','blur'])window.addEventListener(name,event=>{
    if((name==='blur'||event.key==='Alt')&&!gesture)stage.removeAttribute('data-copy-drag');
  },{signal});
  // Keyboard repeats may arrive before the server selects the previous copy.
  // Resolve each step against its predecessor, never against a stale layer ID.
  const repeat=[];
  async function queueCopy(arrow,shift){
    repeat.push({arrow,shift});
    if(repeat.length>1)return;
    const first=context(),sequence=inputSequence;
    try{
      while(repeat.length&&active&&sequence===inputSequence&&!signal.aborted){
        const state=context(),step=repeat[0];
        if(!state.enabled||!state.ids.length||state.mask||state.origin.id!==first.origin.id||
           state.origin.documentId!==first.origin.documentId)break;
        plan(state);
        const copy=copyTarget(state,selection.clip());
        const offset=imageLayoutNudge(...step.arrow,step.shift,pixelAxes(state));
        const tr={...identity(),offset,layerIds:state.ids};
        const op=command(state,[tr],copy);
        if(!await commit(op,state.origin))break;
        const next=context();
        if(copy.copyIds?!copy.copyIds.includes(next.origin.layerId):
          next.origin.layerId!==state.origin.layerId||!selection.hasSelection())break;
        repeat.shift();
      }
    }catch(error){onError(error);}
    finally{repeat.length=0;}
  }
  // Detached masks and non-local layouts cannot use the live move pipeline.
  // Replay only those repeats which arrived while the previous edit was saving.
  let nudges=null;
  function nudge(state,offset){
    if(nudges&&!state.enabled){
      if(nudges.owner===selectionKey(state,null))nudges.steps.push(offset);
      return;
    }
    const batch={owner:selectionKey(state,null),steps:[offset]};
    nudges=batch;
    batch.saved=(async()=>{
      try{
        while(batch.steps.length){
          plan(state);
          const tr={...identity(),offset:batch.steps.shift(),layerIds:state.ids};
          const nextRevision=state.origin.revision+1;
          if(!await commit(command(state,[tr]),state.origin))return false;
          if(batch!==nudges)return false;
          if(!batch.steps.length)break;
          state=context();
          if(!active||signal.aborted||!state.enabled||selectionKey(state,null)!==batch.owner||
             state.origin.revision!==nextRevision)return false;
        }
        return true;
      }catch(error){onError(error);return false;}
      finally{if(nudges===batch)nudges=null;}
    })();
  }
  function key(event){
    if(!active)return false;
    if(event.key==='Escape')return cancel();
    // While awaiting pixel bounds the move tool must not nudge or duplicate
    // the layer outside the transform that the user can still cancel.
    if(requestedTransform)return true;
    if(event.key==='Enter'&&draft){void apply().catch(onError);return true;}
    const arrow={ArrowLeft:[0,-1],ArrowRight:[0,1],ArrowUp:[1,-1],ArrowDown:[1,1]}[event.key];
    if(!arrow||gesture||event.metaKey||event.ctrlKey)return false;
    if(event.altKey){
      if(!draft)queueCopy(arrow,event.shiftKey);
      return true;
    }
    const state=draft?.state??context();
    if(!draft&&(!state.ids.length||!state.enabled&&!nudges))return false;
    const delta=imageLayoutNudge(...arrow,event.shiftKey,pixelAxes(state));
    if(draft)update(translate(draft.transform,[0,0],delta,false,false));
    else nudge(state,delta);
    return true;
  }
  return {
    async replay({ids,path,mask,copy=false},play,signal,issue){
      const state=context();
      if(!active||!state.enabled||draft||gesture||detached(state)!==mask||
         ids.some(id=>!state.image.layers.some(l=>l.id===id)))throw Error('图像移动目标不可用');
      plan(state);
      const duplicate=copy&&!mask?copyTarget({...state,ids}):null;
      function frame(i){
        const [,x,y,dx,dy,sx,angle,sy=sx]=path[i];
        return {pivot:[x,y],offset:[dx,dy],scale:layoutScale(sx,sy),angle,layerIds:ids};
      }
      let saved=false;
      try{
        const local=canvasCoordinates(canvas).toLocal({left:0,top:0});
        await play(i=>{
          const t=frame(i);
          preview(command(state,[t],duplicate));
          return local(t.pivot.map((n,j)=>n+t.offset[j]));
        });
        signal.throwIfAborted();
        if(!current(state))throw Error('图像文档已变化');
        issue();
        saved=await commit(command(state,[frame(path.length-1)],duplicate),state.origin);
        if(!saved)throw Error('图像移动未保存');
      }finally{if(!saved)preview(null);layout();}
    },
    layout,startTransform,key,cancel,pendingNudges:()=>nudges?.saved,
    setActive(next){if(active&&!next){cancel();stage.removeAttribute('data-copy-drag');}active=next;layout();},
    isEditing:()=>!!(draft||gesture||requestedTransform),
    getState:()=>({...picking.getState(),snap:snap.checked}),
    dispose(){picking.clear();cancel();boundsRequest?.abort();arrangeMenu.dispose();}
  };
}
