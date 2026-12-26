import {contextPopover} from './area-chrome.mjs';
import {positionPopup} from './popup-position.mjs';
import {drawingBrushPicker} from './drawing-brush-picker.mjs';
import {brushPresets} from './area-paint-controls.mjs';

const recentKey='arachne-recent-brush-colors-v1';
function recentColors(){
  try{
    const list=JSON.parse(localStorage.getItem(recentKey));
    if(Array.isArray(list))return list.filter(value=>typeof value==='string'&&/^#[a-f0-9]{6}$/i.test(value)).slice(0,8);
  }catch{}
  return [];
}
function remember(value){
  try{localStorage.setItem(recentKey,JSON.stringify([value,...recentColors().filter(c=>c!==value)].slice(0,8)));}catch{}
}

// Bind only in brush modes. The model context menu and modifier gestures
// retain ownership of all other right clicks.
export function brushPalette(host,{signal,painter,bridge,project,mode,world=false,tools,changed}){
  let popup;
  // A toolbar button can still own focus after switching to paint. Prefer
  // the brush under the pointer unless text or a dialog owns the key.
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey||
      !['[',']'].includes(event.key)||!host.matches(':hover')||!['paint','mask'].includes(mode())||
      event.target.closest?.('input,textarea,select,[contenteditable],[role=textbox]')||
      document.querySelector('dialog[open],:popover-open'))return;
    if(painter.adjustRadius(event.key==='['?-1:1,!world)){
      event.preventDefault();event.stopImmediatePropagation();
    }
  },{capture:true,signal});
  signal.addEventListener('abort',()=>popup?.remove(),{once:true});
  host.addEventListener('contextmenu',event=>{
    const target=mode();
    if(!['paint','mask'].includes(target)||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||
      event.target.closest('button,input,select,details,[role=dialog]'))return;
    event.preventDefault();event.stopPropagation();
    if(painter.isEditing())return;
    popup?.remove();
    const panel=popup=document.createElement('div');
    panel.className='brush-palette';panel.popover='auto';panel.tabIndex=-1;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-label','快捷笔刷');
    const mask=target==='mask';
    const add=(parent,tag,text='')=>{
      const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
    };
    const button=(parent,text,click)=>{
      const b=add(parent,'button',text);b.type='button';b.onclick=click;return b;
    };
    const controls=[],presets=add(panel,'div');
    function setBrush(patch,persist=true){
      painter.setSettings({...painter.getSettings(),...patch},{persist});
      if(persist)for(const refresh of controls)refresh();
    }
    if(project?.document)drawingBrushPicker({project,host:presets,button,add,setBrush,signal});
    else for(const [key,name] of [['hard','硬笔'],['soft','柔笔'],['scuff','磨损']]){
      const [worldRadius,uvRadius,hardness,opacity]=brushPresets[key];
      button(presets,name,()=>setBrush({worldRadius,uvRadius,hardness,opacity}));
    }
    function slider(key,name,min,max,step,factor=1){
      const label=add(panel,'label',name),input=add(label,'input');
      Object.assign(input,{type:'range',min,max,step});
      input.setAttribute('aria-label',name);
      input.dataset.scrubSuffix=factor===100||key==='smoothing'?'%':key==='uvRadius'?' px':'';
      const refresh=()=>{input.value=String(painter.getSettings()[key]*factor);};
      controls.push(refresh);refresh();
      input.oninput=()=>setBrush({[key]:input.valueAsNumber/factor},false);
      input.onchange=()=>setBrush({[key]:input.valueAsNumber/factor});
    }
    if(world)slider('worldRadius','半径',.02,.65,.001);
    else slider('uvRadius','像素半径',project?.5:2,project?2048:256,project?.5:1);
    slider('hardness','硬度',0,100,1,100);slider('opacity',project?'不透明度':'强度',0,100,1,100);
    if(project){
      slider('flow','流量',1,100,1,100);
      slider('spacing','间距',5,200,1,100);
      slider('smoothing','平滑',0,100,1);
    }
    const colors=add(panel,'div'),color=add(colors,'input');
    color.type='color';color.value=bridge.colorPair(target).foreground;
    color.setAttribute('aria-label',mask?'蒙版灰度':'前景色');
    color.toggleAttribute('data-color-gray',mask);
    const apply=value=>{
      bridge.setColor(target,'foreground',value);
      color.value=bridge.colorPair(target).foreground;
      changed();painter.render();
    };
    color.oninput=()=>apply(color.value);
    color.onchange=()=>{if(!mask)remember(color.value);};
    const values=mask?['#000000','#404040','#808080','#bfbfbf','#ffffff']:
      [...new Set([...recentColors(),bridge.colorPair(target).background,'#ffffff','#000000','#e55b3a','#f0ad35','#51ac83','#568fd5','#ad81d5'])].slice(0,8);
    for(const hex of values){
      const b=button(colors,'',()=>{apply(hex);if(!mask)remember(hex);});
      b.className='palette-ink';b.style.backgroundColor=hex;b.title=hex;b.setAttribute('aria-label',hex);
    }
    const actions=add(panel,'div');
    for(const [name,run] of tools()){
      button(actions,name,()=>{panel.hidePopover();run();});
    }
    panel.addEventListener('keydown',e=>{if(e.key!=='Escape')e.stopPropagation();});
    panel.addEventListener('toggle',e=>{if(e.newState==='closed')panel.remove();});
    document.body.append(panel);
    contextPopover(panel).show(event,()=>{
      const rect=panel.getBoundingClientRect();
      positionPopup(panel,Math.max(4,Math.min(event.clientX-32,innerWidth-rect.width-4)),
        Math.max(4,Math.min(event.clientY-18,innerHeight-rect.height-4)));
      panel.focus({preventScroll:true});
    });
  },{signal});
}
