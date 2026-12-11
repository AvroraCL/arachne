import {deliverySizes} from './paint-delivery-options.mjs';
import {renderLimits} from './render-limits.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {chromeMenuTop,fitMenuAxis} from './uv-selection-geometry.mjs';

export function createCameraPicker(select,activate,onError){
  select.setAttribute('aria-label','切换摄像机');
  enhanceSelectMenu(select,{reselect:true,menuClass:'camera-picker-menu'});
  let listKey='',activeId='';
  select.onchange=async()=>{
    try{await activate(select.value);}
    catch(error){onError(error);}
    finally{
      // Switching may be declined by a busy viewport. Keep the actual camera.
      select.value=activeId;
      syncSelectMenu(select);
    }
  };
  return (entries,fallback)=>{
    const key=JSON.stringify(entries.length?entries.map(({id,name})=>[id,name]):fallback);
    const id=entries.find(item=>item.active)?.id??entries[0]?.id??'';
    if(key===listKey&&activeId===id)return;
    if(key!==listKey){
      listKey=key;
      const options=entries.map(({id,name},index)=>{
        const option=new Option(name,id);
        if(entries.length>1)option.dataset.triggerLabel=name+' ('+(index+1)+'/'+entries.length+')';
        return option;
      });
      select.replaceChildren(...(options.length?options:[new Option(fallback,'')]));
      select.disabled=!entries.length;
    }
    select.value=activeId=id;
    syncSelectMenu(select);
  };
}

const {minDimension:min,maxDimension:max}=renderLimits;
const sizeText=(width,height)=>width+' × '+height;
export function validCameraSize(width,height){
  return [width,height].every(n=>Number.isInteger(n)&&n>=min&&n<=max);
}

// Edit both dimensions as one draft. Only Apply changes the shared render settings.
export function createResolutionPicker(button,settings,signal){
  const panel=document.createElement('form');
  panel.className='camera-size-panel';
  panel.popover='auto';
  panel.noValidate=true;
  panel.setAttribute('role','dialog');
  panel.setAttribute('aria-label','输出分辨率');
  panel.innerHTML=`
    <strong>输出分辨率 <small>px</small></strong>
    <div class="camera-size-fields">
      <label>宽度<input type="number" name="width" required autofocus></label>
      <button type="button" class="size-swap" title="交换宽高" aria-label="交换宽高">⇄</button>
      <label>高度<input type="number" name="height" required></label>
    </div>
    <div class="camera-size-presets"></div>
    <p role="alert" hidden></p>
    <div class="camera-size-actions"><button type="button">取消</button><button type="submit">应用</button></div>`;
  // Keep the numeric fields directly editable, outside the viewport's scrub controls.
  document.body.append(panel);
  signal.addEventListener('abort',()=>panel.remove(),{once:true});
  button.popoverTargetElement=panel;
  button.setAttribute('aria-haspopup','dialog');
  button.title='调整输出分辨率';
  button.disabled=!settings;
  const [width,height]=panel.querySelectorAll('input');
  const message=panel.querySelector('p'),presets=panel.querySelector('.camera-size-presets');
  for(const field of [width,height])Object.assign(field,{min,max,step:1});
  function update(){
    message.hidden=true;
    for(const option of presets.children){
      option.setAttribute('aria-pressed',String(option.textContent===sizeText(width.value,height.value)));
    }
  }
  function fill(w,h){
    width.value=w;height.value=h;update();
  }
  for(const [w,h] of Object.values(deliverySizes)){
    const option=document.createElement('button');
    option.type='button';option.textContent=sizeText(w,h);
    option.onclick=()=>fill(w,h);
    presets.append(option);
  }
  const position=()=>{
    if(!panel.matches(':popover-open'))return;
    const rect=button.getBoundingClientRect();
    panel.style.left=fitMenuAxis(rect.right-panel.offsetWidth,innerWidth,panel.offsetWidth)+'px';
    panel.style.top=chromeMenuTop(rect.top,rect.bottom,panel.offsetHeight,innerHeight)+'px';
  };
  panel.addEventListener('beforetoggle',event=>{
    if(event.target!==panel)return;
    const opening=event.newState==='open';
    button.setAttribute('aria-expanded',String(opening));
    if(opening){
      const size=settings.read();
      fill(size.width,size.height);
      requestAnimationFrame(position);
    }
  });
  panel.addEventListener('keydown',event=>{
    event.stopPropagation();
    if(event.key==='Escape'){event.preventDefault();panel.hidePopover();}
  });
  panel.oninput=update;
  panel.querySelector('.size-swap').onclick=()=>fill(height.value,width.value);
  panel.querySelector('.camera-size-actions button').onclick=()=>panel.hidePopover();
  panel.onsubmit=event=>{
    event.preventDefault();
    const w=width.valueAsNumber,h=height.valueAsNumber;
    try{
      if(!validCameraSize(w,h)){
        (width.validity.valid?height:width).focus();
        throw Error('宽高须为 '+min+'–'+max+' 之间的整数');
      }
      const current=settings.read();
      if(w!==current.width||h!==current.height)settings.set({width:w,height:h});
      panel.hidePopover();
    }catch(error){
      message.textContent=error.message;message.hidden=false;position();
    }
  };
  window.addEventListener('resize',position,{signal});
  return (size)=>{
    if(!size){
      if(panel.matches(':popover-open'))panel.hidePopover();
      return;
    }
    const text=sizeText(size.width,size.height);
    if(button.textContent!==text){
      button.textContent=text;
      button.setAttribute('aria-label','输出分辨率 '+text);
    }
    position();
  };
}
