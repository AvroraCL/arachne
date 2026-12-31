import {positionPopup,popupScale} from './popup-position.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {chromeMenuTop,fitMenuAxis,menuFocusIndex,selectMenuPosition} from './uv-selection-geometry.mjs';

const svg=content=>`<svg class="chrome-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
export const panelSummary='details:is(.property-section,.render-settings-section,.motion-section)>summary';
export const areaIcons={
  foldRight:svg('<path d="m4.5 5 5 5-5 5m6-10 5 5-5 5"/>'),
  expandRight:svg('<path d="m15.5 5-5 5 5 5m-6-10-5 5 5 5"/>'),
  viewport:svg('<path d="m10 2.7 7.2 4.1-7.2 4.1-7.2-4.1Z" fill="currentColor"/><path d="M2.8 7v6.2l7.2 4.1 7.2-4.1V7M10 11v6.3"/>'),
  image:svg('<rect x="2.5" y="3.5" width="15" height="13" rx="1.6"/><path d="m3 14 4.4-4.8 3.2 3.1 2.4-1.9 4 3.6"/><circle cx="13.1" cy="7.3" r="1.35" fill="currentColor" stroke="none"/>'),
  texturePaint:workspaceIcons.brush,
  uv:svg('<path d="m4.2 4.6 10.4-1 1.6 11.8-11.4 1-0.6-11.8Zm.6 11.8 9.8-12.8"/><path d="M4.2 4.6h.01m10.4-1h.01m1.6 11.8h.01m-11.4 1h.01" stroke-width="3"/>'),
  renderResult:svg('<path d="M10.7 4H4a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4 16h12a1.5 1.5 0 0 0 1.5-1.5V9M6 12.5h8"/><path d="M14.4 2.3 15.7 5l2.7 1.3-2.7 1.3-1.3 2.7-1.3-2.7-2.7-1.3L13.1 5Z" fill="currentColor" stroke="none"/>'),
  composite:workspaceIcons.composite,
  sequence:svg('<rect x="2" y="3" width="16" height="14" rx="1"/><path d="M2 7h16M2 13h16M6 3v4m4-4v4m4-4v4M6 13v4m4-4v4m4-4v4"/>'),
  timeline:svg('<circle cx="10" cy="10" r="7.5"/><path d="M10 5v5l3.5 2"/>'),
  motion:svg('<path d="M2 12h4l5-8 5 8h2M5 15h10"/><circle cx="11" cy="4" r="2"/>'),
  shader:svg('<rect x="2.5" y="3.3" width="6.2" height="5.2" rx="1" fill="currentColor"/><rect x="11.3" y="11.5" width="6.2" height="5.2" rx="1"/><path d="M8.7 6h3.8a2 2 0 0 1 2 2v3.5"/>'),
  textureSets:workspaceIcons.material,
  layers:svg('<path d="m2.8 6.6 7.2-3.4 7.2 3.4-7.2 3.6Z" fill="currentColor"/><path d="m3 10.2 7 3.6 7-3.6m-14 3.7 7 3.6 7-3.6"/>'),
  properties:svg('<circle cx="6.5" cy="10" r="4"/><path d="M6.5 6a4 4 0 0 1 0 8Z" fill="currentColor" stroke="none"/><path d="M12.8 7h4.7m-4.7 6h4.7"/>'),
  imageLayers:svg('<rect x="2.5" y="3" width="11.6" height="10.4" rx="1.4"/><path d="M6 16.8h9.9a1.6 1.6 0 0 0 1.6-1.6V6.4M3 11l3.2-3 2.2 2.1 1.4-1.2 3.8 2.1"/>'),
  imageProperties:svg('<path d="M7.5 3.5H4A1.5 1.5 0 0 0 2.5 5v10A1.5 1.5 0 0 0 4 16.5h3.5m5-13H16A1.5 1.5 0 0 1 17.5 5v10a1.5 1.5 0 0 1-1.5 1.5h-3.5M5.5 10h9m-4 3h4"/><circle cx="7.2" cy="7" r="1.1" fill="currentColor" stroke="none"/>'),
  scene:svg('<path d="M4 5.3V15h4.5M4 10h4.5m2-5h6.8m-5.5 5h5.5m-5.5 5h5.5"/><path d="M2.7 3.3h2.6v2.6H2.7zM8 8.8h2.4v2.4H8zM8 13.8h2.4v2.4H8z" fill="currentColor" stroke="none"/>'),
  renderSettings:svg('<path d="M3 5.3h14M3 10h14M3 14.7h14"/><path d="M7 3.6V7m6 1.3v3.4m-4 1.3v3.4" stroke-width="2.7"/>'),
  library:svg('<rect x="2.8" y="3.2" width="6" height="6" rx="1.2" fill="currentColor"/><rect x="11.2" y="3.2" width="6" height="6" rx="1.2"/><rect x="2.8" y="11.6" width="6" height="5.2" rx="1.2"/><rect x="11.2" y="11.6" width="6" height="5.2" rx="1.2"/>'),
  console:svg('<rect x="2.5" y="4.1" width="15" height="11.8" rx="1.7"/><path d="m5.7 7.6 2.5 2.3-2.5 2.3M10.5 12.2h3.7"/>'),
  eye:workspaceIcons.eye,hidden:workspaceIcons.hidden,
  agent:workspaceIcons.agent,
  maximize:workspaceIcons.orthographic,
  close:svg('<path d="M4.5 4.5l11 11m0-11-11 11"/>'),
  restore:svg('<path d="M3 8h5V3m9 9h-5v5M8 8 3 3m9 9 5 5"/>'),
  collection:svg('<path d="M3 7h14v9H3ZM6 7V4h8v3M3 10h14M8 12h4"/>'),
  pause:svg('<path d="M7 5v10m6-10v10" stroke-width="2.5"/>'),
  play:svg('<path d="m7 4 9 6-9 6Z" fill="currentColor" stroke="none"/>'),
  splitX:svg('<rect x="2.5" y="3" width="15" height="14" rx="1"/><path d="M10 3v14"/>'),
  splitY:svg('<rect x="2.5" y="3" width="15" height="14" rx="1"/><path d="M2.5 10h15"/>'),
  join:svg('<path d="M8 3H3v14h5M12 3h5v14h-5M7 10h6m-3-3 3 3-3 3"/>'),
  swap:svg('<path d="M3 6h14m-4-4 4 4-4 4M17 14H3m4-4-4 4 4 4"/>'),
  more:svg('<circle cx="4" cy="10" r=".8" fill="currentColor"/><circle cx="10" cy="10" r=".8" fill="currentColor"/><circle cx="16" cy="10" r=".8" fill="currentColor"/>')
};
export const areaCaptions={viewport:'三维视图',image:'图像',uv:'UV',texturePaint:'二维材质绘制',renderResult:'渲染结果',composite:'合成预览',sequence:'视频序列',timeline:'时间轴',motion:'动画属性',shader:'节点',scene:'大纲',properties:'材质属性',layers:'材质图层',textureSets:'纹理集',imageProperties:'图像属性',imageLayers:'图像图层',library:'资源',renderSettings:'属性',console:'控制台',agent:'智能体'};

export function headerControls(ctx,...nodes){
  for(const node of nodes){if(!node)continue;node.classList.add('area-header-controls');ctx.tools.append(node);}
}
export function chromeButton(button,icon,label){
  label??=button.getAttribute('aria-label')||button.textContent.trim();
  button.setAttribute('aria-label',label);button.title||=label;button.classList.add('area-icon-button');button.innerHTML=areaIcons[icon]||workspaceIcons[icon];return button;
}
// Keep the original nodes and handlers when adapting the existing complete editors.
export function leaseHeader(ctx,node){
  if(!node)return ()=>{};const parent=node.parentNode,next=node.nextSibling;headerControls(ctx,node);
  return ()=>{node.classList.remove('area-header-controls');parent.insertBefore(node,next?.parentNode===parent?next:null);};
}
const menuPositions=new WeakMap();
function closeOnRepeat(trigger,isOpen,close){
  // Native light-dismiss can close the popover between pointerdown and click.
  let closingPointer=null;
  trigger.addEventListener('pointerdown',event=>{
    closingPointer=event.button===0&&isOpen()?event.pointerId:null;
  });
  trigger.addEventListener('pointercancel',()=>{closingPointer=null;});
  trigger.addEventListener('click',event=>{
    const samePress=closingPointer!==null&&(event.pointerId===closingPointer||event.pointerId==null&&event.detail>0);
    const closing=isOpen()||samePress;
    closingPointer=null;
    if(!closing)return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  },true);
}
export function openChromeMenu(menu,point){
  const state=menuPositions.get(menu);if(!state)return;
  state.point=point;menu.open=true;state.focusOnOpen='first';
  if(state.content.matches(':popover-open'))state.position();
}
export function chromeMenu(menu,content){
  const summary=menu.querySelector('summary');
  content.popover='auto';
  if(summary)closeOnRepeat(summary,()=>menu.open,()=>{menu.open=false;});
  const items=()=>[...content.querySelectorAll('button:enabled,a[href],input:enabled,select:enabled')].filter(item=>item.tabIndex>=0&&item.getClientRects().length);
  const focusEnd=last=>{const visible=items();visible.at(last?-1:0)?.focus();};
  const state={content,point:null,focusOnOpen:null,position(){
    const r=menu.getBoundingClientRect(),{width,height}=content.getBoundingClientRect();
    const x=state.point?.x??r.right-width,y=state.point?.y;
    positionPopup(content,fitMenuAxis(x,innerWidth,width),
      y===undefined?chromeMenuTop(r.top,r.bottom,height,innerHeight):fitMenuAxis(y,innerHeight,height));
    if(state.focusOnOpen){focusEnd(state.focusOnOpen==='last');state.focusOnOpen=null;}
  }};menuPositions.set(menu,state);
  summary?.addEventListener('pointerdown',()=>{state.point=null;});
  summary?.addEventListener('keydown',event=>{
    if(!['ArrowDown','ArrowUp'].includes(event.key)||event.altKey||event.metaKey||event.ctrlKey)return;
    event.preventDefault();event.stopPropagation();
    if(content.matches(':popover-open'))focusEnd(event.key==='ArrowUp');
    else{state.focusOnOpen=event.key==='ArrowUp'?'last':'first';menu.open=true;}
  });
  content.addEventListener('keydown',event=>{
    if(event.defaultPrevented)return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();menu.open=false;
      if(content.matches(':popover-open'))content.hidePopover();
      summary?.focus({preventScroll:true});return;
    }
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)||event.target.matches('input:not([type=checkbox]),select'))return;
    const visible=items();
    if(!visible.length)return;
    event.preventDefault();event.stopPropagation();
    const index=visible.indexOf(document.activeElement);
    visible[menuFocusIndex(visible.length,index,event.key,true)].focus();
  });
  menu.addEventListener('toggle',()=>{
    if(!menu.open){if(content.matches(':popover-open'))content.hidePopover();return;}
    if(!content.matches(':popover-open'))content.showPopover();
    state.position();
  });
  content.addEventListener('beforetoggle',event=>{if(event.newState==='closed'){menu.open=false;state.point=null;state.focusOnOpen=null;}});
}
// Keep the keyboard cursor on the hovered command when switching input methods.
export function followMenuPointer(menu){
  menu.addEventListener('pointermove',event=>{
    const row=event.target.closest('button[role=menuitem]:enabled');
    if(row&&row!==document.activeElement)row.focus({preventScroll:true});
  });
}
// Some platforms fire contextmenu before the secondary button is released.
// Opening an auto popover during that press lets the same pointerup dismiss it.
export function contextPopover(menu){
  let pending;
  function cancel(){pending?.abort();pending=null;}
  function close(){cancel();if(menu.matches(':popover-open'))menu.hidePopover();}
  function show(event,position){
    cancel();
    const open=()=>{cancel();if(menu.isConnected){menu.showPopover();position();}};
    if(event.type!=='contextmenu'||!(event.buttons&2)){open();return;}
    pending=new AbortController();
    const options={capture:true,signal:pending.signal};
    window.addEventListener('pointerup',up=>{if(up.button===2)open();},options);
    for(const name of ['pointercancel','pointerdown','keydown'])window.addEventListener(name,cancel,options);
    window.addEventListener('blur',cancel,{signal:pending.signal});
  }
  return {show,close};
}
export function createContextActions(label,onError,menuClass,parent){
  const menu=document.createElement('div');menu.className='scene-context-menu';if(menuClass)menu.classList.add(menuClass);menu.popover='auto';menu.setAttribute('role','menu');menu.setAttribute('aria-label',label);(parent?.menu||document.body).append(menu);
  menu.tabIndex=-1;followMenuPointer(menu);
  const isOpen=()=>menu.matches(':popover-open');
  const {show,close}=contextPopover(menu);
  const closeTree=parent?.closeTree||close;
  let child=null,branch=null,filter=null,releasePreview;
  function clearPreview(){releasePreview?.();releasePreview=undefined;}
  function closeChild(){
    child?.dispose();child=null;branch?.setAttribute('aria-expanded','false');branch=null;
  }
  menu.addEventListener('beforetoggle',e=>{
    if(e.target!==menu||e.newState!=='closed')return;
    clearPreview();closeChild();parent?.button.setAttribute('aria-expanded','false');
  });
  menu.onkeydown=event=>{
    if(event.target.closest('[role=menu]')!==menu||event.isComposing)return;
    const buttons=[...menu.querySelectorAll(':scope > button:enabled')],index=buttons.indexOf(document.activeElement);
    if(event.key==='ArrowRight'&&buttons[index]?.hasAttribute('aria-haspopup')){event.preventDefault();event.stopPropagation();buttons[index].click();return;}
    if(event.key==='Enter'&&event.target===filter){event.preventDefault();buttons[0]?.click();return;}
    if(filter&&event.target!==filter&&event.key.length===1&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&event.key!==' '){
      event.preventDefault();event.stopPropagation();filter.focus();filter.value+=event.key;filter.oninput();return;
    }
    if(!['Escape','ArrowDown','ArrowUp','Home','End',...(parent?['ArrowLeft']:[])].includes(event.key))return;
    if(event.target===filter&&['Home','End','ArrowLeft'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Escape'||event.key==='ArrowLeft'){close();parent?.button.focus();return;}
    closeChild();buttons[menuFocusIndex(buttons.length,index,event.key,true)]?.focus();
  };
  return {bindTrigger(button){
    closeOnRepeat(button,isOpen,close);
    button.classList.add('context-menu-trigger');
    button.setAttribute('aria-haspopup','menu');
    button.setAttribute('aria-expanded','false');
    menu.addEventListener('beforetoggle',event=>button.setAttribute('aria-expanded',String(event.newState==='open')));
  },open(event,title,actions,{search,focusSearch=false,anchor,host,trigger}={}){
    close();closeChild();menu.replaceChildren();filter=null;
    menu.style.removeProperty('max-height');
    // A popover inside a modal must belong to that dialog to accept input.
    if(host&&menu.parentElement!==host)host.append(menu);
    if(title){const heading=document.createElement('div');heading.className='scene-context-title';heading.textContent=title;menu.append(heading);}
    if(search){
      filter=document.createElement('input');filter.type='search';filter.className='node-menu-search';filter.placeholder=search;filter.setAttribute('aria-label',search);menu.append(filter);
      const leaves=items=>items.flatMap(item=>!item?[]:item.children?leaves(item.children):[item]);
      filter.oninput=()=>{
        closeChild();
        for(const row of menu.querySelectorAll(':scope > button,:scope > hr,:scope > .node-menu-empty'))row.remove();
        const query=filter.value.trim().toLocaleLowerCase();
        const found=query?leaves(actions).filter(item=>(item.label+' '+(item.keywords||'')).toLocaleLowerCase().includes(query)):actions;
        rows(found);
        if(!found.length){const empty=document.createElement('div');empty.className='scene-context-title node-menu-empty';empty.textContent='没有匹配的节点';menu.append(empty);}
        position();
      };
    }
    function rows(items){for(const item of items){
      if(!item){menu.append(document.createElement('hr'));continue;}
      const button=document.createElement('button'),icon=document.createElement('span'),text=document.createElement('span'),shortcut=document.createElement('kbd');
      button.type='button';button.setAttribute('role','menuitem');button.setAttribute('aria-label',item.label);button.disabled=item.enabled===false;
      if(item.title)button.title=item.title;
      if(item.onFocusPreview){
        button.onfocus=()=>{
          clearPreview();
          try{releasePreview=item.onFocusPreview();}catch(error){onError(error);}
        };
        button.onblur=clearPreview;
      }
      icon.className='scene-menu-icon';icon.innerHTML=workspaceIcons[item.icon]||areaIcons[item.icon]||'';text.className='scene-menu-label';text.textContent=item.label;shortcut.textContent=item.shortcut||'';shortcut.setAttribute('aria-hidden','true');button.append(icon,text,shortcut);
      if(item.children){
        button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');shortcut.insertAdjacentHTML('beforeend',workspaceIcons.chevron);
        const expand=(trigger,focus)=>{
          if(branch!==button||!child?.isOpen()){
            closeChild();branch=button;button.setAttribute('aria-expanded','true');
            child=createContextActions(item.label,onError,menuClass,{menu,button,closeTree});
            child.open(trigger,null,item.children,{anchor:button,search:item.search});
          }
          if(focus)child.focusFirst();
        };
        button.onpointerenter=e=>{if(e.pointerType==='mouse')expand(e,false);};
        button.onclick=e=>expand(e,true);
      }else{
        button.onpointerenter=closeChild;
        button.onclick=()=>{closeTree();Promise.resolve().then(item.run).catch(onError);};
      }
      menu.append(button);
    }}
    function position(){
      const {width,height}=menu.getBoundingClientRect(),rect=anchor?.getBoundingClientRect();
      if(trigger){
        // Keep the button accessible even when the menu needs to scroll.
        const scale=popupScale(menu);
        const {left,top,maxHeight}=selectMenuPosition(trigger.getBoundingClientRect(),width,
          menu.scrollHeight*scale,innerHeight,innerWidth,innerHeight,4,false);
        menu.style.maxHeight=maxHeight/scale+'px';
        positionPopup(menu,left,top);
        return;
      }
      const x=rect?(rect.right+width<=innerWidth?rect.right:rect.left-width):event.clientX;
      positionPopup(menu,fitMenuAxis(x,innerWidth,width),fitMenuAxis(rect?rect.top-4:event.clientY,innerHeight,height));
    }
    rows(actions);
    show(event,()=>{
      position();
      if(!parent)(focusSearch?filter:menu.querySelector('button:enabled')||filter)?.focus();
    });
  },isOpen,focusFirst(){(menu.querySelector(':scope > button:enabled')||filter||menu).focus();},close,dispose(){closeChild();close();menu.remove();}};
}
export function libraryBrowseControls(ctx,...controls){
  const bar=document.createElement('div');
  bar.className='editor-toolbar library-browse-controls';
  bar.append(...controls);
  ctx.tools.after(bar);
  return bar;
}
export function leaseLibraryHeader(ctx,panel){
  const bar=panel.querySelector('.library-bar'),actions=bar.querySelector('.library-actions'),original=[...actions.children];
  const menu=document.createElement('details');menu.className='area-toolbar-menu';
  const summary=document.createElement('summary');summary.setAttribute('aria-label','更多资源操作');summary.title='更多资源操作';summary.innerHTML=workspaceIcons.settings;
  const content=document.createElement('div');content.className='area-toolbar-menu-content';
  const actionIcons={'保存当前':'save','复制':'copy','重命名':'pen','删除':'trash','工程输出':'exportFile'};
  for(const b of original){
    const icon=actionIcons[b.textContent.trim()];
    if(icon){
      if(!b.querySelector('.chrome-icon'))b.insertAdjacentHTML('afterbegin',workspaceIcons[icon]);
      content.append(b);
    }
    else if(b.getAttribute('aria-label')==='显示资源节点')chromeButton(b,'shader');
  }
  menu.append(summary,content);actions.append(menu);chromeMenu(menu,content);content.addEventListener('click',event=>{if(event.target.closest('button'))menu.open=false;});
  const search=bar.querySelector('input[type=search]'),fill=actions.querySelector('[data-library-fill]');
  const shelf=panel.querySelector('#image-library > .shelf-header'),shelfParent=shelf?.parentNode,shelfNext=shelf?.nextSibling;
  if(shelf&&shelfParent){
    shelfParent._leasedShelf=shelf;
    shelf.hidden=!!shelfParent.hidden;
  }
  const browse=libraryBrowseControls(ctx,search,fill,shelf);
  const restore=leaseHeader(ctx,bar);
  return ()=>{
    restore();
    bar.insertBefore(search,actions);
    actions.replaceChildren(...original);
    if(shelf&&shelfParent){
      if(shelfParent._leasedShelf===shelf)delete shelfParent._leasedShelf;
      shelf.hidden=false;
      shelfParent.insertBefore(shelf,shelfNext?.parentNode===shelfParent?shelfNext:null);
    }
    browse.remove();
  };
}
export function setShortcutHints(host,items){
  const key=items.map(([k,label])=>k+'\t'+label).join('\n');
  if(host.dataset.shortcutKey===key)return;
  host.dataset.shortcutKey=key;
  host.replaceChildren(...items.map(([k,label])=>{
    const item=document.createElement('span');
    item.className='editor-shortcut-item';
    const keyEl=document.createElement('kbd');
    keyEl.textContent=k;
    const textEl=document.createElement('span');
    textEl.textContent=label;
    item.append(keyEl,textEl);
    return item;
  }));
}
