import {compareDrawingComps} from './drawing-comp-compare.mjs';
import {drawingCompStatus} from './image-documents.mjs';
import {chromeButton} from './area-chrome.mjs';
import {grayColor,normalizePaintHex,paintHsv,paintHex} from './paint-colors.mjs';
import {displayColorCss,imageDisplaySpace,preferredDisplaySpace,writePickerWheel} from './image-display-rgb.mjs';
import {drawingPanelPlan} from './uv-selection-geometry.mjs';

export function drawingDock({host,toolbar,el,button,state,changed,signal}){
  const dock=el('div','drawing-dock'),panels={},entries=new Map();
  const fold=chromeButton(button('收起画布面板',()=>minimize(true)),'foldRight');
  const expand=chromeButton(button('展开画布面板',()=>minimize(false)),'expandRight');
  fold.classList.add('drawing-dock-fold');
  expand.classList.add('drawing-dock-expand');
  host.append(dock,expand);
  // Only remember pinned panels. Peeking from either set of icons is temporary.
  let minimized=state?.minimized===true,rail=null,beforePeek=null,preview=null;
  function paint(refresh=true){
    const compact=minimized||!!rail;
    expand.hidden=!minimized||!!rail||!!preview;
    let first;
    for(const [id,entry] of entries){
      const {panel,header,toggle,shortcut}=entry;
      const visible=compact?preview===id:panels[id];
      const opening=panel.hidden&&visible;
      panel.hidden=!visible;
      toggle.setAttribute('aria-pressed',String(visible));
      shortcut.setAttribute('aria-expanded',String(visible));
      if(visible)first??=header;
      if(opening&&refresh)entry.refresh();
    }
    if(first&&!compact){
      if(fold.parentNode!==first)first.lastElementChild.before(fold);
    }else fold.remove();
  }
  function minimize(value){
    minimized=value;preview=null;paint();changed();
    (value?expand:fold).focus({preventScroll:true});
  }
  function dismiss(){
    if(!preview)return false;
    preview=null;paint();return true;
  }
  function add(id,name,icon,refresh){
    const panel=el('section','drawing-panel'),header=el('header','',name);
    const toggle=chromeButton(button(name,()=>show(panel.hidden)),icon);
    const shortcut=chromeButton(button('临时显示'+name,()=>show(panel.hidden)),icon);
    panel.setAttribute('aria-label',name);
    toggle.classList.add('drawing-panel-toggle');
    header.append(button('×',()=>show(false),'关闭'+name));
    panel.append(header);dock.append(panel);toolbar.append(toggle);
    function show(open){
      if(minimized||rail){
        if(open&&beforePeek?.()===false)return;
        preview=open?id:null;paint();
      }else{
        panels[id]=open;paint();changed();
      }
    }
    entries.set(id,{panel,header,toggle,shortcut,refresh});
    panels[id]=state?.[id]===true;
    paint(false);
    return panel;
  }
  host.addEventListener('pointerdown',event=>{
    if(preview&&!dock.contains(event.target)&&!toolbar.contains(event.target))dismiss();
  },{capture:true,signal});
  return {
    add,dismiss,signal,state:()=>({...panels,minimized}),
    connectRail(next,closeInspector){
      if(rail===next)return;
      rail=next;beforePeek=closeInspector;preview=null;
      for(const {shortcut} of entries.values()){
        if(rail)rail.append(shortcut);
        else shortcut.remove();
      }
      paint();
    }
  };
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

export function drawingComps({dock,el,button,project,read,ready,run}){
  const panel=dock.add('comps','图层复合','copy',sync);
  const list=el('div','drawing-comp-list'),form=el('form','drawing-comp-form');
  const name=el('input'),flags=el('div'),actions=el('div');
  Object.assign(name,{type:'text',maxLength:100,placeholder:'方案名称'});
  name.setAttribute('aria-label','复合名称');
  const options={};
  for(const [key,text] of [['visibility','可见性'],['position','位置'],['appearance','外观']]){
    const label=el('label'),box=el('input');
    box.type='checkbox';box.checked=true;box.onchange=buttons;
    label.append(box,text);flags.append(label);options[key]=box;
  }
  let busy=false,owner=null,last='',checked='',status='';
  const save=button('新建',()=>edit('saveComp'),'新建图层复合');
  const update=button('更新',()=>edit('updateComp'),'更新图层复合');
  const remove=button('删除',()=>edit('removeComp'),'删除图层复合');
  const compare=button('对比',()=>run(()=>{
    if(!ready())throw Error('请先完成当前编辑');
    if(views().length)compareDrawingComps(project,read(),name.value.trim(),dock.signal);
  }),'对比图层复合');
  actions.append(save,update,remove);form.append(name,flags,actions,compare);
  form.onsubmit=e=>{e.preventDefault();if(!save.disabled)edit('saveComp');};
  name.oninput=buttons;
  panel.append(list,form);
  const views=()=>read()?.layerComps??[];
  function buttons(){
    const selected=views().some(v=>v.name===name.value.trim());
    const invalid=busy||!read()||!Object.values(options).some(b=>b.checked);
    save.disabled=invalid||selected||!name.value.trim();
    update.disabled=invalid||!selected;
    remove.disabled=busy||!selected;
    compare.disabled=busy||!views().length;
    const active=selected?name.value.trim():'';
    const check=JSON.stringify([owner,project.document?.revision,active]);
    if(check!==checked){
      checked=check;
      status=active?drawingCompStatus(read(),active):'';
    }
    for(const row of list.children){
      row.disabled=busy;
      const current=row.textContent===active;
      row.setAttribute('aria-pressed',String(current&&!status));
      if(current&&status){
        row.dataset.compStatus=status;
        row.setAttribute('aria-description',status+'，点击重新应用或选择更新以保存当前状态');
      }else{
        delete row.dataset.compStatus;
        row.removeAttribute('aria-description');
      }
    }
  }
  function sync(){
    if(panel.hidden)return;
    const id=JSON.stringify([project.document?.id,project.imageContext?.documentId]);
    if(id!==owner){owner=id;name.value='';last='';}
    const items=views(),key=JSON.stringify(items.map(v=>[v.name,v.position,v.visibility,v.appearance]));
    if(last!==key){
      last=key;
      list.replaceChildren(...items.map(view=>button(view.name,()=>{
        name.value=view.name;
        for(const [key,box] of Object.entries(options))box.checked=view[key];
        edit('applyComp');
      },'应用复合 '+view.name)));
    }
    buttons();
  }
  function edit(action){
    const origin=project.origin(),documentId=project.imageContext?.documentId;
    if(busy||!documentId||!origin)return;
    const patch={name:name.value.trim()};
    if(action==='saveComp'||action==='updateComp')
      for(const [key,box] of Object.entries(options))patch[key]=box.checked;
    busy=true;sync();
    void run(async()=>{
      try{
        if(!ready())throw Error('请先完成当前编辑');
        await project.commands([{op:'image',action,documentId,patch}],origin);
        if(action==='removeComp')name.value='';
      }finally{busy=false;sync();}
    });
  }
  return {sync};
}
