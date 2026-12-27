import {adjustmentKeys,relativeMotion} from './adjustment-gesture.mjs';
import {loadHistogram} from './image-input-histogram.mjs';

const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const inputs=['inputBlack','gamma','inputWhite'];

// The midtone handle marks output halfway between the two output levels.
// It moves left as gamma increases, matching the native 1/gamma exponent.
export function levelPosition(key,values){
  return key==='gamma'?values.inputBlack+(values.inputWhite-values.inputBlack)*.5**values.gamma:values[key];
}
export function levelAt(key,position,values){
  if(key==='inputBlack')return clamp(Math.round(position),0,values.inputWhite-1);
  if(key==='inputWhite')return clamp(Math.round(position),values.inputBlack+1,255);
  const value=(position-values.inputBlack)/(values.inputWhite-values.inputBlack);
  return Math.round(-Math.log2(clamp(value,.5**5,.5**.1))*100)/100;
}

export function createLevelsControl({heading,fields,origin,layer,disabled,apply}){
  const {channel}=layer.adjustment;
  const panel=document.createElement('div'),auto=document.createElement('button');
  panel.className='document-levels';panel.dataset.channel=channel;
  panel.innerHTML='<svg viewBox="0 0 255 255" preserveAspectRatio="none" role="img" aria-label="色阶输入直方图"><path d="M64 0V255 M128 0V255 M192 0V255" class="document-curves-grid"/><path class="document-levels-counts"/></svg><div class="document-levels-strip"></div>';
  fields.inputBlack.closest('label').before(panel);
  auto.type='button';auto.textContent='自动色阶';auto.disabled=true;
  auto.title='正在读取调整前的画面';
  heading.lastElementChild.before(auto);
  const strip=panel.querySelector('.document-levels-strip');
  const values={...layer.adjustment};
  const handles=inputs.map(key=>{
    const handle=document.createElement('button'),field=fields[key];
    handle.type='button';handle.className='document-levels-handle';handle.disabled=disabled;
    handle.setAttribute('role','slider');
    handle.setAttribute('aria-label',field.getAttribute('aria-label')+'手柄');
    field.addEventListener('input',()=>{if(field.validity.valid)show(key,field.valueAsNumber);});
    field.addEventListener('workspace-range-cancel',()=>show(key,layer.adjustment[key]));
    strip.append(handle);return handle;
  });
  function show(key,value){
    values[key]=value;
    inputs.forEach((key,i)=>{
      const button=handles[i],control=fields[key];
      button.style.left=levelPosition(key,values)/2.55+'%';
      button.setAttribute('aria-valuemin',key==='inputWhite'?values.inputBlack+1:control.min);
      button.setAttribute('aria-valuemax',key==='inputBlack'?values.inputWhite-1:control.max);
      button.setAttribute('aria-valuenow',values[key]);
      button.title=control.getAttribute('aria-label')+' '+values[key];
    });
  }
  show('gamma',values.gamma);
  let gesture;
  // Use the same validated field lifecycle as scrubbing the number so
  // dragging previews live, Esc restores the initial value, and committing
  // a whole gesture produces one (undoable) adjustment.
  function end(commit){
    if(!gesture)return;
    const {button,key,stop,pointer}=gesture;
    gesture=null;
    stop();
    if(pointer!=null&&button.hasPointerCapture(pointer))button.releasePointerCapture(pointer);
    const field=fields[key],start=layer.adjustment[key];
    if(!commit)field.value=start;
    field.dispatchEvent(new Event(commit&&values[key]!==start?'change':'workspace-range-cancel'));
  }
  function update(value){
    const {key}=gesture;
    if(value===values[key])return;
    fields[key].value=value;
    fields[key].dispatchEvent(new Event('input'));
  }
  for(const [i,button] of handles.entries()){
    const key=inputs[i];
    button.onpointerdown=e=>{
      if(disabled||gesture||e.button!==0)return;
      e.preventDefault();button.focus({preventScroll:true});
      const step=255/Math.max(1,strip.getBoundingClientRect().width);
      gesture={button,key,pointer:e.pointerId,step,at:levelPosition(key,values),motion:relativeMotion(e),
        stop:adjustmentKeys(button,end,{rightCancel:true})};
      button.setPointerCapture(e.pointerId);
    };
    button.onpointermove=e=>{
      if(gesture?.pointer!==e.pointerId)return;
      const {motion,at,step}=gesture;
      update(levelAt(key,at+motion(e).dx*step,values));
    };
    button.onpointerup=e=>{
      if(gesture?.pointer!==e.pointerId)return;
      button.onpointermove(e);end(true);
    };
    button.onlostpointercapture=button.onpointercancel=e=>{if(gesture?.pointer===e.pointerId)end(false);};
    button.onkeydown=e=>{
      if(disabled||e.ctrlKey||e.metaKey||gesture?.pointer!=null||
        !['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      gesture??={button,key,stop:adjustmentKeys(button,end)};
      const delta=e.key==='Home'?-255:e.key==='End'?255:(e.key==='ArrowRight'?1:-1)*(e.shiftKey?10:1);
      const value=key==='gamma'&&Math.abs(delta)<255
        ?clamp((Math.round(100*values.gamma)-delta)/100,.1,5)
        :levelAt(key,levelPosition(key,values)+delta,values);
      update(value);
    };
    button.onkeyup=e=>{
      if(gesture?.button===button&&gesture.pointer==null&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key))end(true);
    };
    button.onblur=()=>{if(gesture?.button===button)end(false);};
  }
  void loadHistogram(origin,layer.id,true).then(data=>{
    if(!panel.isConnected)return;
    if(!data?.hasInputs){
      panel.querySelector('svg').setAttribute('hidden','');
      auto.title='输入直方图不可用，请手动调整';
      return;
    }
    panel.querySelector('.document-levels-counts').setAttribute('d',data.paths[channel]);
    panel.dataset.ready='';
    const pair=data.inputs[channel];
    auto.title=pair?'根据输入预览设置黑白场，各端忽略 0.1% 的像素，保留中间调与输出范围':'图像为空或通道色阶过于集中';
    auto.disabled=disabled||!pair||pair.inputBlack===values.inputBlack&&pair.inputWhite===values.inputWhite;
    auto.onclick=()=>{if(!disabled&&pair&&!gesture)apply(pair);};
  });
  return {cancel:()=>end(false)};
}
