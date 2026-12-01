import {enhanceSelectMenu} from './paint-select.mjs';
import {curveChannels} from './image-adjustments.mjs';
import {imageLayersBeforeAdjustment,visibleImageLayers} from './image-documents.mjs';
import {createCurveSession,imageHistogramPaths} from './uv-selection-geometry.mjs';

const svgNS='http://www.w3.org/2000/svg';
const el=(tag,className)=>{const node=document.createElement(tag);if(className)node.className=className;return node;};
const svg=(tag,attrs)=>{const node=document.createElementNS(svgNS,tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);return node;};
const completedHistograms=new Map(),pendingHistograms=new Map();

const emptyHistogram=Object.fromEntries(curveChannels.map(([id])=>[id,'M0 255L255 255Z']));

function loadHistogram({id,revision,documentId},image,layerId){
  const input=visibleImageLayers(imageLayersBeforeAdjustment(image.layers,layerId)||[]);
  const key=JSON.stringify([id,documentId,image.colorSpace,input]);
  if(completedHistograms.has(key))return Promise.resolve(completedHistograms.get(key));
  if(!input.length)return Promise.resolve(emptyHistogram);
  const pendingKey=key+'@'+revision,existing=pendingHistograms.get(pendingKey);
  if(existing)return existing;
  const request=(async()=>{
    const response=await fetch('/api/projects/'+id+'/paint/image-live',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,documentId,beforeImageLayer:layerId,histogram:true})});
    if(response.status!==200)return null;
    const generated=imageHistogramPaths(await response.arrayBuffer());
    if(!generated)return null;
    const paths=Object.fromEntries(curveChannels.map(([id],index)=>[id,generated[index]]));
    completedHistograms.set(key,paths);
    if(completedHistograms.size>8)completedHistograms.delete(completedHistograms.keys().next().value);
    return paths;
  })().catch(()=>null).finally(()=>pendingHistograms.delete(pendingKey));
  pendingHistograms.set(pendingKey,request);
  return request;
}

export function createCurveEditor(parent,{layer,image,origin,channel:initialChannel,point:initialPoint,disabled,onChannel,onPoint,onPreview,onCommit}){
  const session=createCurveSession({points:layer.adjustment.points,channel:initialChannel,selected:initialPoint});
  let paths=null,gesture=null,editing=null,pending=false,disposed=false,frame=0;
  const channelSelect=el('select');
  channelSelect.setAttribute('aria-label','曲线通道');
  channelSelect.append(...curveChannels.map(([value,label])=>new Option(label,value)));
  channelSelect.value=session.view().channel;
  parent.append(channelSelect);
  enhanceSelectMenu(channelSelect);
  const graph=svg('svg',{viewBox:'-8 -8 271 271',tabindex:'0',role:'group','aria-label':'曲线控制点'});
  graph.classList.add('document-curves-graph');
  graph.append(svg('rect',{class:'document-curves-background',width:255,height:255}));
  const histogram=svg('path',{class:'document-curves-histogram'});
  graph.append(histogram,svg('path',{class:'document-curves-grid',d:'M63.75 0V255 M127.5 0V255 M191.25 0V255 M0 63.75H255 M0 127.5H255 M0 191.25H255'}),
    svg('path',{class:'document-curves-diagonal',d:'M0 255L255 0'}));
  const line=svg('path',{class:'document-curves-line'}),nodes=svg('g',{});
  graph.append(line,nodes);
  parent.append(graph);
  const values=el('div','document-curves-values');
  const fields=['输入','输出'].map(label=>{
    const row=el('label'),input=el('input');
    row.textContent=label;
    Object.assign(input,{type:'number',step:1,min:0,max:255});
    input.setAttribute('aria-label','曲线'+label);
    input.dataset.scrubNumber='';input.dataset.scrubSpeed='1';
    row.append(input);values.append(row);
    return input;
  });
  parent.append(values);

  function sync(){
    const {channel,points:current,selected,path,limits}=session.view(),value=current[selected];
    graph.dataset.channel=channel;
    graph.toggleAttribute('data-disabled',disabled||pending);
    line.setAttribute('d',path);
    const histogramPath=paths?.[channel]??'';
    if(histogram.getAttribute('d')!==histogramPath)histogram.setAttribute('d',histogramPath);
    graph.toggleAttribute('data-histogram-ready',!!paths);
    nodes.replaceChildren(...current.map(([x,y],index)=>svg('circle',{
      class:index===selected?'document-curve-point is-selected':'document-curve-point',
      'data-point':index,cx:x,cy:255-y,r:index===selected?5.8:5
    })));
    fields.forEach((field,index)=>{
      const unavailable=disabled||pending||!value||index===0&&(selected===0||selected===current.length-1);
      field.disabled=unavailable;
      if(index===0&&limits){
        [field.min,field.max]=limits;
      }
      if(!field.hasAttribute('data-document-dirty'))field.value=value?.[index]??'';
    });
  }
  function position(event){
    const transform=graph.getScreenCTM();
    if(!transform)return [0,0];
    const point=new DOMPoint(event.clientX,event.clientY).matrixTransform(transform.inverse());
    return [point.x,255-point.y];
  }
  function begin(element){
    if(editing)return;
    editing=element;
    element.dataset.documentDirty='';
  }
  function preview(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      if(editing&&!disposed)onPreview(session.preview());
    });
  }
  function finish(commit){
    if(!editing)return;
    delete editing.dataset.documentDirty;
    editing=null;
    if(frame)cancelAnimationFrame(frame);
    frame=0;
    const points=session.finish(commit);
    onPoint(session.view().selected);
    if(!points){onPreview(null);sync();return;}
    pending=true;sync();
    void Promise.resolve(onCommit(points)).finally(()=>{
      pending=false;
      onPreview(null);
      if(!disposed)sync();
    });
  }
  function update(request,element){
    const outcome=session.edit(request);
    if(outcome===2){begin(element);sync();preview();}
    return outcome;
  }
  function removePoint(hit){
    if(disabled||pending||!session.edit({action:'remove',hit}))return false;
    begin(graph);
    finish(true);
    return true;
  }
  function endPointer(commit){
    if(gesture===null)return;
    const pointer=gesture;gesture=null;
    if(graph.hasPointerCapture(pointer))graph.releasePointerCapture(pointer);
    finish(commit);
  }
  graph.onpointerdown=event=>{
    if(event.button!==0||gesture!==null||disabled||pending)return;
    const hit=event.target.getAttribute('data-point');
    const outcome=session.edit({action:'press',hit:hit===null?null:Number(hit),point:position(event)});
    if(!outcome)return;
    begin(graph);
    if(outcome===2)preview();
    gesture=event.pointerId;
    graph.focus({preventScroll:true});graph.setPointerCapture(event.pointerId);
    sync();event.preventDefault();
  };
  graph.onpointermove=event=>{if(gesture===event.pointerId)update({action:'move',point:position(event)},graph);};
  graph.onpointerup=event=>{if(gesture===event.pointerId)endPointer(true);};
  graph.onpointercancel=graph.onlostpointercapture=event=>{if(gesture===event.pointerId)endPointer(false);};
  graph.ondblclick=event=>{
    const point=event.target.getAttribute('data-point');
    if(point!==null)removePoint(Number(point));
  };
  graph.onkeydown=event=>{
    if(event.key==='Escape'&&gesture!==null){endPointer(false);event.preventDefault();event.stopPropagation();return;}
    if(disabled||pending||gesture!==null)return;
    if((event.key==='Delete'||event.key==='Backspace')&&removePoint()){
      event.preventDefault();event.stopPropagation();return;
    }
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,-1],ArrowUp:[0,1]}[event.key];
    if(!delta||!update({action:'nudge',delta,coarse:event.shiftKey},graph))return;
    finish(true);
    event.preventDefault();event.stopPropagation();
  };
  fields.forEach((field,index)=>{
    field.oninput=()=>{
      if(!field.validity.valid||!Number.isFinite(field.valueAsNumber))return;
      update({action:'coordinate',axis:index,value:field.valueAsNumber},field);
    };
    field.onchange=()=>finish(true);
    field.addEventListener('workspace-range-cancel',()=>finish(false));
    field.onkeydown=event=>{
      if(event.key==='Enter'){event.preventDefault();field.blur();}
      else if(event.key==='Escape'){finish(false);field.blur();event.stopPropagation();}
    };
  });
  channelSelect.onchange=()=>{
    endPointer(false);finish(false);
    session.edit({action:'channel',channel:channelSelect.value});
    onPoint(-1);sync();onChannel(channelSelect.value);
  };
  void loadHistogram(origin,image,layer.id).then(data=>{if(!disposed){paths=data;sync();}});
  sync();
  return {dispose(){
    if(disposed)return;
    disposed=true;
    endPointer(false);finish(false);
    if(frame)cancelAnimationFrame(frame);
    session.close();
  }};
}
