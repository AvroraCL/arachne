import {chromeButton} from './area-chrome.mjs';
import {grayColor,normalizePaintHex,paintHsv,paintHex} from './paint-colors.mjs';
import {displayColorCss,imageDisplaySpace,preferredDisplaySpace,writePickerWheel} from './image-display-rgb.mjs';
import {drawingPanelPlan} from './uv-selection-geometry.mjs';

export function drawingDock({host,toolbar,el,button,state,changed}){
  const dock=el('div','drawing-dock'),panels={};
  host.append(dock);
  function add(id,name,icon,refresh){
    const panel=el('section','drawing-panel'),header=el('header','',name);
    const toggle=chromeButton(button(name,()=>show(panel.hidden)),icon);
    panel.setAttribute('aria-label',name);
    toggle.classList.add('drawing-panel-toggle');
    header.append(button('×',()=>show(false),'关闭'+name));
    panel.append(header);dock.append(panel);toolbar.append(toggle);
    function show(open,notify=true){
      panel.hidden=!open;
      toggle.setAttribute('aria-pressed',String(open));
      panels[id]=open;
      if(notify){refresh();changed();}
    }
    show(state?.[id]===true,false);
    return panel;
  }
  return {add,state:()=>({...panels})};
}

const personalKey='arachne-drawing-swatches-v1';
function personalColors(){
  try{return drawingPanelPlan({action:'palette',colors:JSON.parse(localStorage.getItem(personalKey))}).colors;}
  catch{return [];}
}

export function drawingColors({dock,el,button,project,read,apply,run,signal}){
  const panel=dock.add('colors','颜色面板','colorRange',sync);
  const wheel=el('div','drawing-wheel'),surface=el('canvas'),marker=el('i');
  wheel.tabIndex=0;wheel.setAttribute('role','group');
  wheel.title='色轮，左右调整色相，上下调整饱和度';wheel.setAttribute('aria-label',wheel.title);
  surface.width=surface.height=165;
  wheel.append(surface,marker);
  const ctx=surface.getContext('2d',{colorSpace:preferredDisplaySpace()});
  const display=ctx.getContextAttributes?.().colorSpace??'srgb';
  const value=el('input'),sample=el('span'),hex=el('input');
  value.dataset.nativeRange='';
  Object.assign(value,{type:'range',min:0,max:1000});value.setAttribute('aria-label','颜色明度');
  hex.setAttribute('aria-label','前景色十六进制');hex.maxLength=7;hex.spellcheck=false;
  const bar=el('div','drawing-color-values');bar.append(sample,hex,value);
  const controls=el('div','drawing-swatch-controls'),chips=el('div','drawing-swatches');
  let personal=personalColors(),shared=false,busy=false,colors=[],hsv,painted,chipKey,active;
  const local=button('个人色板',()=>{shared=false;sync();});
  const saved=button('工程配色',()=>{shared=true;sync();});
  saved.title='随工程保存，可撤销。含工程配色的文件需用支持此功能的版本打开';local.title='保存在本机，跨工程使用';
  const plus=button('＋',()=>edit(true),'收藏前景色'),minus=button('−',()=>edit(false),'移除当前配色');
  controls.append(local,saved,plus,minus);panel.append(wheel,bar,controls,chips);
  function edit(add){
    if(busy)return;
    const {color}=read(),next=add?[...colors,color]:colors.filter(c=>c!==color);
    const origin=project.origin(),inProject=shared;
    busy=true;sync();
    void run(async()=>{
      try{
        if(inProject)await project.commands([{op:'drawingPalette',colors:next}],origin);
        else{
          localStorage.setItem(personalKey,JSON.stringify(next));
          personal=next;
        }
      }finally{busy=false;if(!signal.aborted)sync();}
    });
  }
  function choose(color){
    const {gray,space}=read();
    apply(gray?grayColor(color,space==='gray-g22'):color);
  }
  hex.onchange=()=>{const color=normalizePaintHex(hex.value);if(color)choose(color);hex.value=read().color;};
  hex.onkeydown=e=>{
    if(e.key==='Escape'){hex.value=read().color;hex.blur();}
    if(e.key==='Enter')hex.blur();
  };
  value.oninput=()=>{hsv.v=value.valueAsNumber/1000;choose(paintHex(hsv));};
  function pick(e){
    const r=wheel.getBoundingClientRect(),x=2*(e.clientX-r.left)/r.width-1,y=2*(e.clientY-r.top)/r.height-1;
    hsv.h=(Math.atan2(y,x)*180/Math.PI+360)%360;
    hsv.s=Math.min(1,Math.hypot(x,y));
    hsv.v||=1;choose(paintHex(hsv));
  }
  wheel.onpointerdown=e=>{
    if(e.button!==0||active!=null)return;
    active=e.pointerId;wheel.setPointerCapture(active);pick(e);
  };
  wheel.onpointermove=e=>{if(active===e.pointerId)pick(e);};
  wheel.onlostpointercapture=()=>{active=null;};
  wheel.onkeydown=e=>{
    const d={ArrowRight:[1,0],ArrowLeft:[-1,0],ArrowUp:[0,.01],ArrowDown:[0,-.01]}[e.key];
    if(!d)return;
    e.preventDefault();e.stopPropagation();
    const step=e.shiftKey?10:1;
    hsv.h=(hsv.h+step*d[0]+360)%360;hsv.s=Math.max(0,Math.min(1,hsv.s+step*d[1]));
    hsv.v||=1;choose(paintHex(hsv));
  };
  function sync(){
    if(panel.hidden)return;
    const {color,gray,space}=read();
    if(!hsv||paintHex(hsv)!==color){
      const next=paintHsv(color);
      if(!next.s&&hsv)next.h=hsv.h;
      hsv=next;
    }
    wheel.hidden=gray;
    const key=space+'/'+hsv.v;
    if(!gray&&key!==painted){
      const image=ctx.createImageData(surface.width,surface.height,{colorSpace:imageDisplaySpace(space,display)});
      writePickerWheel(image.data,surface.width,hsv.v,space,image.colorSpace);
      ctx.putImageData(image,0,0);painted=key;
    }
    const angle=hsv.h*Math.PI/180;
    marker.style.left=50+50*hsv.s*Math.cos(angle)+'%';marker.style.top=50+50*hsv.s*Math.sin(angle)+'%';
    if(document.activeElement!==hex)hex.value=color;
    sample.style.background=displayColorCss(color,space);
    value.style.background='linear-gradient(to right,#000,'+displayColorCss(paintHex({...hsv,v:1}),space)+')';
    value.value=Math.round(hsv.v*1000);value.title='明度 '+Math.round(hsv.v*100)+'%';
    local.setAttribute('aria-pressed',String(!shared));saved.setAttribute('aria-pressed',String(shared));
    colors=shared?project.document?.paint.drawingPalette??[]:personal;
    const selected=colors.indexOf(color);
    plus.disabled=busy||selected!==-1;minus.disabled=busy||selected===-1;
    const fingerprint=space+'/'+colors.join('');
    if(chipKey!==fingerprint){
      chipKey=fingerprint;
      chips.replaceChildren(...colors.map(hex=>{
        const chip=button('',()=>choose(hex),hex);
        chip.style.background=displayColorCss(hex,space);return chip;
      }));
      if(!colors.length)chips.append('点 ＋ 收藏前景色');
    }
    for(const chip of chips.children)chip.setAttribute('aria-pressed',String(chip.title===color));
  }
  window.addEventListener('storage',event=>{if(event.key===personalKey){personal=personalColors();sync();}},{signal});
  return {sync};
}
