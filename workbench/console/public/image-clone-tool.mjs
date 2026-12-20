import {clonePreview} from './image-clone-preview.mjs';
import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {imageCloneMarker,planImageClone} from './uv-selection-geometry.mjs';

const modes=[['current','当前层'],['below','当前及以下'],['visible','所有可见层']];
async function captureRepairSource({project,body},signal){
  const response=await fetch('/api/projects/'+project+'/paint/image-clone-source',{
    method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify(body)
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error);
  return result.asset;
}

export function createImageCloneTool({stage,canvas,parameters,brushPopup,settings={},context,onChange,onError}){
  const options=document.createElement('div');
  options.className='editor-toolbar document-clone-options';
  const label=document.createElement('label'),aligned=document.createElement('input');
  label.textContent='对齐';
  label.title='沿用首次仿制的相对位置，跨笔保持连续';
  aligned.type='checkbox';
  aligned.checked=settings.aligned!==false;
  aligned.setAttribute('aria-label','对齐仿制源');
  label.append(aligned);
  const hint=document.createElement('span');
  hint.className='document-sample-status';
  hint.setAttribute('role','status');
  const mode=document.createElement('select');
  mode.setAttribute('aria-label','仿制取样范围');
  mode.append(...modes.map(([value,name])=>new Option(name,value)));
  mode.value=modes.some(([value])=>value===settings.mode)?settings.mode:'current';
  options.append(mode,label,hint);
  parameters.append(options);
  enhanceSelectMenu(mode);

  const marker=document.createElement('span');
  marker.className='document-clone-source';
  marker.setAttribute('aria-hidden','true');
  marker.hidden=true;
  stage.append(marker);
  let active='',hover=null;
  const sources={clone:null,heal:null},modesByTool={clone:mode.value,heal:settings.healMode??'below',spot:settings.spotMode??'below'};
  let picked=null,backdrop=null,backgroundTask=null;
  const alignedByTool={clone:aligned.checked,heal:settings.healAligned!==false};
  const preview=clonePreview(stage,canvas,layout);
  const bank=document.createElement('div');
  bank.className='clone-bank';bank.setAttribute('role','group');bank.setAttribute('aria-label','仿制源');
  options.prepend(bank);
  bank.title='仿制源，缩放和旋转在笔尖参数中';
  const slots=Array.from({length:5},(_,i)=>{
    const button=document.createElement('button');
    button.textContent=String(i+1);button.type='button';
    button.setAttribute('aria-label','仿制源 '+(i+1));button.onclick=()=>switchTo(i);
    bank.append(button);
    return {button,source:null,mode:mode.value,scale:1,angle:0,aligned:aligned.checked};
  });
  let index=0;
  function number(title,min,max,value,change){
    const field=document.createElement('label'),input=document.createElement('input');
    field.textContent=title;field.append(input);brushPopup.append(field);
    Object.assign(input,{type:'number',min,max,value});
    input.setAttribute('aria-label',title);
    input.onchange=()=>{
      const n=Math.round(input.valueAsNumber);
      input.value=Number.isFinite(n)?Math.max(min,Math.min(max,n)):value;
      change(Number(input.value));layout();onChange();
    };
    return input;
  }
  const size=number('源缩放 %',10,1000,100,n=>slots[index].scale=n/100);
  const rotation=number('源旋转 °',-180,180,0,n=>slots[index].angle=n);
  const opacity=number('预览 %',0,100,settings.opacity??50,()=>{});
  brushPopup.prepend(size.parentElement,rotation.parentElement,opacity.parentElement);
  opacity.title='设为 0 关闭仿制源预览';
  function switchTo(i){
    if(i===index)return;
    picked?.controller.abort();picked=null;
    Object.assign(slots[index],{source:sources.clone,mode:mode.value,aligned:aligned.checked});
    const next=slots[index=i];
    sources.clone=next.source;
    mode.value=modesByTool.clone=next.mode;syncSelectMenu(mode);
    aligned.checked=alignedByTool.clone=next.aligned;
    size.value=Math.round(next.scale*100);rotation.value=next.angle;
    hover=null;layout();onChange();
  }
  let lastScope,lastRequest;
  function scopeFor(state){
    const fields={tool:active||null,projectId:state.id,documentId:state.imageDocumentId,layerId:state.layer?.id,
      revision:state.revision,mode:mode.value,enabled:!!state.uvEnabled,pixelLayer:state.layer?.kind==='paint',
      locked:!!state.layer?.locked,maskTarget:!!state.maskTarget};
    if(!lastRequest||Object.keys(fields).some(key=>lastRequest[key]!==fields[key])){
      lastRequest=fields;
      lastScope=planImageClone({action:'scope',...fields});
    }
    return lastScope;
  }
  function layout(){
    const state=context(),scope=scopeFor(state),source=sources[active];
    const cloning=active==='clone';
    bank.hidden=!cloning;
    for(const input of [size,rotation,opacity])input.closest('label').hidden=!cloning;
    if(cloning)for(const [i,slot] of slots.entries()){
      const src=i===index?source:slot.source;
      const sampled=!!src&&(i===index?src.key===scope.key:src.owner===JSON.stringify([state.id,state.imageDocumentId,state.layer?.id]));
      if(slot.button.dataset.sampled!==String(sampled)){
        slot.button.dataset.sampled=String(sampled);
        slot.button.title=sampled?'已取样，Alt 单击替换':'Alt 单击画布取样';
      }
      if(slot.button.getAttribute('aria-pressed')!==String(i===index))slot.button.setAttribute('aria-pressed',String(i===index));
    }
    const sample=source?.key===scope.key?source:null;
    const sampling=!!backgroundTask||!!picked&&picked.key===scope.key;
    const repair=active==='heal'||active==='spot';
    hint.hidden=!active||!repair&&!!sample&&!sampling;
    options.dataset.repairReady=String(!!backdrop?.asset&&backdrop.owner===scope.owner&&(active==='spot'||!!sample));
    const message=backdrop?.error?'取样失败 · 点击画布重试':sampling?'正在准备 4K 取样…':active==='spot'?(backdrop?.asset?'点击或涂抹小污点':'选择可编辑像素层'):
      sample?'沿接缝绘制 · Alt / Option 重新取样':'Alt / Option 单击取样';
    if(hint.textContent!==message)hint.textContent=message;
    options.hidden=!active;label.hidden=active==='spot';
    mode.setAttribute('aria-label',active==='clone'?'仿制取样范围':'修复取样范围');
    mode.closest('.custom-select')?.querySelector('button')?.setAttribute('aria-label',mode.getAttribute('aria-label'));
    if(!cloning||!sample||!opacity.valueAsNumber)preview.clear();
    else preview.hide();
    if(!active||!sample){marker.hidden=true;return;}
    const target=hover?.point;
    const offset=hover?.strokeOffset||(target&&aligned.checked?sample.offset:null);
    const {scale,angle}=slots[index];
    if(cloning&&target&&!hover.sampling&&opacity.valueAsNumber&&!hover.strokeOffset){
      if(!preview.draw(state,sample,target,offset,{scale,angle,opacity:opacity.valueAsNumber})){
        hint.hidden=false;hint.textContent='仿制源预览暂不可用';
      }
    }
    const follow=!!(target&&offset&&!hover.sampling);
    const position=imageCloneMarker(sample.point,target,offset,follow,cloning?scale:1,cloning?angle:0);
    if(!position){marker.hidden=true;return;}
    const host=stage.getBoundingClientRect();
    const [x,y]=canvasCoordinates(canvas).toLocal(host)(position);
    marker.hidden=x<0||x>host.width||y<0||y>host.height;
    marker.style.left=x+'px';
    marker.style.top=y+'px';
  }
  aligned.onchange=()=>{
    const source=sources[active];
    if(source)source.offset=null;
    alignedByTool[active]=aligned.checked;
    onChange();layout();
  };
  function clearBackdrop(){
    backgroundTask?.controller.abort();backgroundTask=null;backdrop=null;
  }
  function prepareBackdrop(state=context(),retry=false){
    const {owner,repair,capture}=scopeFor(state);
    if(!repair||!capture)return;
    if(!retry&&backdrop?.owner===owner)return Promise.resolve(backdrop.asset);
    if(!retry&&backgroundTask?.owner===owner)return backgroundTask.promise;
    clearBackdrop();
    const controller=new AbortController(),task={owner,controller};
    backgroundTask=task;
    task.promise=captureRepairSource(capture,controller.signal).then(asset=>{
      if(backgroundTask===task)backdrop={owner,asset};
      return asset;
    }).catch(error=>{
      if(!controller.signal.aborted){backdrop={owner,error:error.message};onError(error);}
    }).finally(()=>{
      if(backgroundTask===task)backgroundTask=null;
      layout();
    });
    return task.promise;
  }
  mode.onchange=()=>{
    modesByTool[active]=mode.value;
    picked?.controller.abort();picked=null;
    if(active!=='spot')sources[active]=null;
    clearBackdrop();prepareBackdrop();
    onChange();layout();
  };
  async function pick(point,state){
    const scope=scopeFor(state),plan=planImageClone({action:'pick',tool:active||null,mode:mode.value,key:scope.key,point});
    if(!plan||!plan.instant&&!scope.capture)return;
    picked?.controller.abort();picked=null;
    const tool=active,target=plan.source;
    if(tool==='clone')target.owner=JSON.stringify([state.id,state.imageDocumentId,state.layer?.id]);
    sources[tool]=null;hover=null;
    if(plan.instant){sources[tool]=target;layout();return;}
    const controller=new AbortController(),request={controller,key:target.key};
    picked=request;
    layout();
    try{
      const asset=tool==='heal'?await prepareBackdrop(state,!!backdrop?.error):await captureRepairSource(scope.capture,controller.signal);
      if(picked===request&&asset)sources[tool]={...target,asset};
    }catch(error){
      if(!controller.signal.aborted)onError(error);
    }finally{
      if(picked===request)picked=null;
      layout();
    }
  }
  function prepare(point,state){
    const {key,owner}=scopeFor(state),source=sources[active];
    const result=planImageClone({action:'stroke',tool:active||null,key,owner,point,aligned:aligned.checked,
      maskTarget:!!state.maskTarget,source,backdrop});
    if(result?.capture){prepareBackdrop(state,!!backdrop?.error);layout();}
    if(!result?.stroke)return null;
    if(aligned.checked&&source)source.offset=result.stroke.offset;
    const {scale,angle}=slots[index];
    if(active==='clone'&&(scale!==1||angle!==0))result.stroke.transform=[...source.point,scale,angle];
    return result.stroke;
  }
  function track(point,strokeOffset,sampling){
    hover=point?{point,strokeOffset,sampling}:null;
    layout();
  }
  layout();
  return {
    layout,pick,prepare,track,refresh(){prepareBackdrop();layout();},
    setActive(next){
      if(active!==next){
        active=next;hover=null;clearBackdrop();
        if(active){mode.value=modesByTool[active];aligned.checked=alignedByTool[active]??true;syncSelectMenu(mode);}
        prepareBackdrop();
      }
      layout();
    },
    getState:()=>({opacity:opacity.valueAsNumber,aligned:alignedByTool.clone,mode:modesByTool.clone,healAligned:alignedByTool.heal,healMode:modesByTool.heal,spotMode:modesByTool.spot}),
    dispose(){preview.clear();picked?.controller.abort();picked=null;clearBackdrop();}
  };
}
