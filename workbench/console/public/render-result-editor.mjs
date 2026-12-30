import {bindCompareWipe} from './compare-wipe.mjs';
import {renderSlots} from './render-slots.mjs';
import {headerControls,chromeButton,createContextActions} from './area-chrome.mjs';
import {frameActions,passActions,hasDrawingPasses} from './render-drawing-targets.mjs';
import {syncSelectMenu} from './paint-select.mjs';
import {renderProgressLabel} from './render-progress-ui.mjs';
import {renderOutputLabel,renderOutputId,renderSubject,showRenderDownload,showRenderPassDownload,showCompositor} from './render-output-ui.mjs';
import {jobViews} from './job-views.mjs';
import {canvasDragPan,canvasWheelFactor,fitCanvasScale,renderCanvasPose,zoomCanvasPose} from './uv-selection-geometry.mjs';

const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text)node.textContent=text;return node;};
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const kind=job=>job.type==='paint-export'?'交付':'出图';
const resultLabel=item=>`${renderSubject(item)||kind(item)}　r${item.revision}　${renderOutputId(item)}　${new Date(item.created).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`;
const compareLabel=(item,role)=>[role,renderSubject(item),`r${item.revision} · ${renderOutputId(item)}`].filter(Boolean).join(' ');

export function createRenderResultEditor(ctx,source,drawRender){
  const {host,state,onChange}=ctx,lifecycle=new AbortController(),{signal}=lifecycle;
  host.classList.add('render-result-editor');
  const tools=el('div','editor-toolbar'),select=el('select');
  select.setAttribute('aria-label','渲染结果版本');select.dataset.searchable='false';tools.append(select);
  const stage=el('div','render-result-stage'),image=el('img','render-result-image'),empty=el('p','render-result-empty');
  const retry=el('button','','重新加载');retry.type='button';
  stage.tabIndex=0;stage.setAttribute('aria-label','渲染图像，滚轮缩放，拖动平移');
  image.alt='渲染结果';image.draggable=false;image.decoding='async';image.hidden=true;
  const reference=el('img','render-result-image render-result-reference'),wipeHandle=el('div','compare-wipe render-result-wipe');
  reference.draggable=false;reference.decoding='async';reference.hidden=wipeHandle.hidden=true;
  const labels=el('div','render-result-compare-labels'),left=el('span'),right=el('span');labels.hidden=true;labels.append(left,right);
  stage.append(image,reference,empty,wipeHandle,labels);
  const bar=el('div','editor-status-bar render-result-status'),message=el('output','editor-status-text'),meta=el('span','editor-status-value'),zoomStatus=el('output','render-result-zoom');
  message.setAttribute('aria-live','polite');zoomStatus.setAttribute('aria-label','渲染缩放比例');
  const slots=renderSlots({stage,signal,refresh:sync,activate(item,asReference){
    if(asReference){referenceId=item.id;compare=true;}
    else selectVersion(item.id);
    sync();onChange();
  }});
  bar.append(slots.group,slots.notice,message,meta,zoomStatus);host.append(stage,bar);
  let projectId=state.projectId||null,selectedId=state.jobId||null,key='',job=null,drag=null,visible=true;
  let compare=state.compare===true,referenceId=state.referenceId||null,referenceJob=null,referenceKey='';
  let wipe=Number.isFinite(state.wipe)?clamp(state.wipe,0,1):.5;
  let zoom=Number.isFinite(state.zoom)&&state.zoom>=.01&&state.zoom<=16?state.zoom:null;
  let pan=Array.isArray(state.pan)&&state.pan.length===2&&state.pan.every(Number.isFinite)?state.pan.slice():[0,0];
  const button=(label,action)=>{
    const control=el('button','',label);control.type='button';control.onclick=action;tools.append(control);return control;
  };
  const fit=button('适应',()=>reset(null));chromeButton(fit,'fit','适应渲染图像');fit.title='适应渲染图像 · Home / 0';
  const actual=button('100%',()=>reset(1));actual.title='原始像素比例 · 1';
  const tasks=button('出图任务',()=>source.openJobs(job?.type==='paint-render'&&selectedId===job.id?job.id:undefined));
  const compareButton=button('对照',toggleCompare);compareButton.title='对照同尺寸渲染 · C';
  const compareSelect=el('select');compareSelect.setAttribute('aria-label','对照参考渲染');compareSelect.dataset.searchable='false';
  compareSelect.onchange=()=>{referenceId=compareSelect.value||null;sync();onChange();};
  tools.append(compareSelect);
  const compositor=button('合成节点',null);compositor.className='open-compositor';
  let sending=null;
  function ready(frame){
    return visible&&frame&&job?.id===frame.id&&image.complete&&image.naturalWidth>0&&image.getAttribute('src')===frame.renderUrl;
  }
  function updateButtons(){
    options.disabled=!!sending||!ready(job);
    draw.disabled=sending?sending.signal.aborted:!ready(job);
    draw.textContent=sending?'取消置入':'送至绘制';
    draw.title=sending?'停止准备绘制图层':'将当前渲染的 PNG 副本作为新图像打开，保留原三维场景';
  }
  async function sendFrame(doc,frame,target){
    if(!ready(frame)||sending||signal.aborted)return;
    sending=new AbortController();updateButtons();
    try{
      await drawRender(doc,frame.id,target,sending.signal);
      if(sending.signal.aborted&&!signal.aborted){
        const current=source.read().doc;
        message.textContent=current?.id===doc.id&&current.revision===doc.revision?'已取消置入':'工程已更新，请核对图层';
      }
    }catch(error){if(!signal.aborted)message.textContent=error.message;}
    finally{sending=null;updateButtons();}
  }
  const draw=button('送至绘制',()=>{
    if(!sending)return sendFrame(source.read().doc,job);
    sending.abort();updateButtons();
  });
  const targets=createContextActions('送入已有画布',error=>ctx.error(error));
  const options=chromeButton(button('',()=>{
    const {doc}=source.read(),frame=job,rect=options.getBoundingClientRect();
    const size=[image.naturalWidth,image.naturalHeight];
    const existing=frameActions(doc,target=>sendFrame(doc,frame,target),size);
    const linked=target=>sendFrame(doc,frame,{...target,link:true});
    targets.open({clientX:rect.left,clientY:rect.bottom},'送入已有画布',[
      {label:'新建关联画板',icon:'chain',run:()=>linked({}),title:'单帧重新渲染时自动更新底图，保留绘制内容。右键图层可取消关联'},
      ...(hasDrawingPasses(frame)?[{label:'按物体或材质着色',icon:'layers',run:async()=>{
        const {openRenderIdDialog}=await import('./render-id-dialog.mjs');
        return openRenderIdDialog(doc,frame,signal,target=>{
          if(!ready(frame)){message.textContent='渲染版本已变化，请重新选择';return;}
          return sendFrame(doc,frame,target);
        });
      }}]:[]),
      ...passActions(frame,doc,target=>sendFrame(doc,frame,target),size),
      ...(existing.length?[{label:'关联到已有画板',icon:'chain',children:frameActions(doc,linked,size)},null,...existing]:[])
    ]);
  }),'chevron','置入画布或替换图像层');
  options.querySelector('svg').style.transform='rotate(90deg)';
  targets.bindTrigger(options);
  const download=el('a','render-result-download','下载 PNG');download.hidden=true;tools.append(download);
  const passes=el('a','render-result-download','通道 EXR');passes.hidden=true;tools.append(passes);
  headerControls(ctx,tools);
  let dimensions=[0,0];
  const fitted=()=>fitCanvasScale(...dimensions,stage.clientWidth,stage.clientHeight,0,1);
  function setImagePose(){
    const {scale,width,height,pan:boundedPan,handle}=renderCanvasPose(dimensions,stage.clientWidth,stage.clientHeight,zoom,pan,wipe);
    pan=boundedPan;
    image.style.width=width+'px';image.style.height=height+'px';
    image.style.transform=`translate(-50%, -50%) translate(${pan[0]}px, ${pan[1]}px)`;
    if(referenceJob&&!reference.hidden){
      reference.style.width=image.style.width;reference.style.height=image.style.height;reference.style.transform=image.style.transform;
      reference.style.clipPath=`inset(0 ${100-wipe*100}% 0 0)`;
      wipeHandle.style.left=handle.x+'px';wipeHandle.style.top=handle.top+'px';wipeHandle.style.height=handle.height+'px';
      wipeHandle.hidden=!handle.visible;
      wipeHandle.setAttribute('aria-valuenow',String(Math.round(wipe*100)));
    }else wipeHandle.hidden=true;
    stage.toggleAttribute('data-pannable',!!job&&zoom!==null);
    zoomStatus.textContent=job?`${Number((scale*100).toFixed(1))}%`:'';
  }
  function toggleCompare(){
    if(compareButton.disabled)return;
    compare=!compare;sync();onChange();
  }
  const divider=bindCompareWipe(wipeHandle,{
    label:'渲染对照分隔线',signal,canStart:()=>!!referenceJob&&!drag,
    getValue:()=>wipe,width:()=>dimensions[0]*(zoom??fitted()),
    apply(value){wipe=value;setImagePose();},commit:onChange
  });
  function reset(next){
    zoom=next;pan=[0,0];setImagePose();onChange();
  }
  function zoomAt(factor,x=0,y=0){
    if(!job||!Number.isFinite(factor)||factor<=0)return;
    const current=zoom??fitted();
    [zoom,pan]=zoomCanvasPose(current,pan,current*factor,.01,16,x,y);
    setImagePose();onChange();
  }
  stage.addEventListener('wheel',event=>{
    if(!job)return;
    event.preventDefault();
    const rect=stage.getBoundingClientRect(),mode=event.deltaMode;
    zoomAt(canvasWheelFactor(event.deltaY,.0015,mode,rect.height,2),
      event.clientX-rect.left-rect.width/2,event.clientY-rect.top-rect.height/2);
  },{passive:false,signal});
  stage.addEventListener('pointerdown',event=>{
    if(!job||event.target===retry||drag||divider.dragging||![0,1].includes(event.button))return;
    stage.focus({preventScroll:true});
    if(event.button===0&&zoom===null)return;
    if(zoom===null)zoom=fitted();
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,pan:pan.slice()};
    stage.setPointerCapture(event.pointerId);stage.dataset.dragging='';event.preventDefault();
  },{signal});
  stage.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId)return;
    pan=canvasDragPan(drag,event);setImagePose();
  },{signal});
  function finish(event){
    if(drag?.id!==event.pointerId)return;
    drag=null;delete stage.dataset.dragging;onChange();
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(event,finish,{signal});
  stage.addEventListener('dblclick',()=>{if(job)reset(zoom===null?1:null);},{signal});
  stage.addEventListener('keydown',event=>{
    if(!job||event.altKey||event.ctrlKey||event.metaKey)return;
    if(event.key.toLowerCase()==='c')toggleCompare();
    else if(event.key==='0'||event.key==='Home')reset(null);
    else if(event.key==='1')reset(1);
    else if(['+','=','-'].includes(event.key))zoomAt(event.key==='-'?.8:1.25);
    else return;
    event.preventDefault();event.stopPropagation();
  },{signal});
  const failed=(img,item)=>item&&img.getAttribute('src')===item.renderUrl&&img.complete&&!img.naturalWidth;
  function updateImages(){
    // While the current frame is loading or unavailable, never show only
    // the reference half under the current frame's labels and actions.
    image.hidden=!ready(job);
    reference.hidden=labels.hidden=image.hidden||!referenceJob||!reference.complete||!reference.naturalWidth||
      reference.getAttribute('src')!==referenceJob.renderUrl;
    const error=failed(image,job)?'无法读取渲染图像':failed(reference,referenceJob)?'无法读取对照参考':'';
    empty.hidden=!!job&&!error;
    if(error){
      if(empty.firstChild?.textContent!==error+' ')empty.replaceChildren(error+' ',retry);
    }else if(!job)empty.textContent=source.read().doc?'还没有渲染结果':'请先打开工程';
    actual.disabled=fit.disabled=image.hidden;
    updateButtons();setImagePose();
  }
  retry.onclick=()=>{
    if(failed(image,job))image.src=job.renderUrl;
    if(failed(reference,referenceJob))reference.src=referenceJob.renderUrl;
    updateImages();
  };
  for(const img of [image,reference]){
    img.addEventListener('load',updateImages,{signal});
    img.addEventListener('error',updateImages,{signal});
  }
  function selectVersion(id){
    // A slot and the menu must swap the same A/B pair. The first result
    // below "follow latest" is the frame that option will activate.
    if(referenceJob&&referenceJob.id===(id||select.options[1]?.value))referenceId=job.id;
    selectedId=id;
  }
  select.onchange=()=>{selectVersion(select.value||null);sync();onChange();};
  function sync(){
    if(!visible)return;
    const {doc,jobs}=source.read();
    if(doc&&projectId!==doc.id){projectId=doc.id;selectedId=null;referenceId=null;wipe=.5;zoom=null;pan=[0,0];}
    const plan=jobViews(jobs,{view:'result',selected:selectedId,reference:referenceId,slots:slots.read(projectId)});
    const selected=jobs[plan.selected],current=jobs[plan.current],recent=plan.visible.map(index=>jobs[index]);
    dimensions=plan.pixels;
    const selectionKey=JSON.stringify([projectId,recent.map(item=>item.id)]);
    const rebuild=selectionKey!==key;
    if(rebuild){
      key=selectionKey;
      select.replaceChildren(new Option('跟随最新结果',''),...recent.map(item=>new Option(resultLabel(item),item.id)));
      select.disabled=!recent.length;
    }
    if(rebuild||select.value!==(selected?.id||'')){
      select.value=selected?.id||'';syncSelectMenu(select);
    }
    const running=jobs[plan.pending];
    const status=running?`r${running.revision}　${renderProgressLabel(running.progress)||running.stage}`:current?.drawingSync||'';
    if(message.textContent!==status)message.textContent=status;
    if(current?.id!==job?.id||current&&image.getAttribute('src')!==current.renderUrl){
      targets.close();
      // Reuse the native comparison rule (including crop) for the old
      // and new frames, even when one is outside the recent results list.
      if(job&&current&&job.id!==current.id&&zoom!==null&&jobViews([current,job],{view:'result'}).reference!==1){
        zoom=null;pan=[0,0];
      }
      if(current){image.src=current.renderUrl;image.alt=`工程修订 r${current.revision} 的渲染`;}
      else image.removeAttribute('src');
    }
    job=current||null;
    const candidates=plan.references.map(index=>jobs[index]),selectedReference=jobs[plan.reference];
    // Do not build a hidden menu on every A/B switch.
    const nextKey=compare&&JSON.stringify([selectedReference?.id,candidates.map(item=>item.id)]);
    if(compare&&referenceKey!==nextKey){
      referenceKey=nextKey;
      compareSelect.replaceChildren(...candidates.map(item=>new Option(resultLabel(item),item.id)));
      compareSelect.value=selectedReference?.id||'';syncSelectMenu(compareSelect);
    }
    referenceJob=compare?selectedReference||null:null;
    slots.update(plan,jobs,referenceJob,resultLabel);
    compareButton.disabled=!compare&&!candidates.length;
    compareButton.setAttribute('aria-pressed',String(compare&&!!referenceJob));
    compareButton.title=candidates.length?'对照同尺寸渲染 · C':'没有可对照的同尺寸渲染';
    compareSelect.hidden=!referenceJob;
    const compareMenu=compareSelect.closest('.custom-select');if(compareMenu)compareMenu.hidden=!referenceJob;
    if(referenceJob){
      // The reference menu displays a specific frame, even when the planner
      // chose it initially. Only the current side can follow new results.
      referenceId=referenceJob.id;
      if(reference.getAttribute('src')!==referenceJob.renderUrl)reference.src=referenceJob.renderUrl;
      reference.alt=`对照参考 r${referenceJob.revision} 的渲染`;
      left.textContent=slots.label(referenceJob)+compareLabel(referenceJob,'参考');
      right.textContent=slots.label(job)+compareLabel(job,'当前');
    }else reference.removeAttribute('src');
    tasks.disabled=!doc;download.hidden=!job;
    draw.hidden=!job||!drawRender;
    options.hidden=draw.hidden;
    showRenderPassDownload(passes,job);
    showCompositor(compositor,projectId,job,jobs);
    if(job){
      const [width,height]=dimensions;
      showRenderDownload(download,job,doc.name);
      meta.title=meta.textContent=[`r${job.revision}`,`${width} × ${height}`,renderOutputLabel(job),job.render?'路径追踪':job.cycles?.device||job.progress?.device].filter(Boolean).join('　');
    }else meta.title=meta.textContent='';
    ctx.title.textContent=job?`${renderSubject(job)||'r'+job.revision}　${job.render?'路径追踪':'Cycles'}`:'';
    updateImages();
  }
  const observer=new ResizeObserver(setImagePose);observer.observe(stage);
  const unsubscribe=source.subscribe(sync);sync();
  return {kind:'renderResult',sync,getState:()=>({projectId,jobId:selectedId,zoom,pan:pan.slice(),compare,referenceId,wipe}),
    setVisible(value){visible=value;if(visible)sync();else{targets.close();image.removeAttribute('src');reference.removeAttribute('src');}},
    dispose(){sending?.abort();targets.dispose();lifecycle.abort();observer.disconnect();unsubscribe();image.removeAttribute('src');reference.removeAttribute('src');}};
}
