const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text??''});

function createSidebarHandle(panel,label){
  const handle=element('button','‹');
  handle.className='model-sidebar-handle';handle.type='button';handle.title='拖出或点击展开侧栏  N';
  handle.setAttribute('aria-keyshortcuts','N');
  handle.setAttribute('aria-controls',panel.id);handle.setAttribute('aria-label','展开'+label);
  return handle;
}

// The 3D and UV editors share the handle, tabs and draggable edge.
// Each area owns its own width, selected page and compact state.
export function createEditorSidebar({stage,id,label,tabLabel,entries,settings,toggle,refresh,onChange,
  panelClass='model-sidebar',minWidth=90}){
  const keys=entries.map(([key])=>key);
  if(!keys.includes(settings.tab))settings.tab=keys[0];
  settings.width=Number.isFinite(settings.width)?Math.max(minWidth,settings.width):280;
  settings.compact=settings.compact===true;
  stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');
  const panel=element('aside'),tabs=element('div'),pages=new Map();
  const available=()=>keys.filter(key=>!pages.get(key).button.hidden);
  panel.className='editor-sidebar '+panelClass;panel.id=id;panel.setAttribute('aria-label',label);
  const handle=createSidebarHandle(panel,label);
  let pull=null;
  handle.onclick=()=>{if(!handle.hidden)toggle();};
  handle.onpointerdown=e=>{
    if(e.button!==0||pull)return;
    e.stopPropagation();
    pull={id:e.pointerId,x:e.clientX,width:settings.width,compact:settings.compact,opened:false};
    handle.setPointerCapture(e.pointerId);
  };
  handle.onpointermove=e=>{
    if(e.pointerId!==pull?.id)return;
    const delta=pull.x-e.clientX;
    if(!pull.opened&&delta<=18)return;
    settings.compact=false;
    setWidth(delta+36);
    if(!pull.opened){pull.opened=true;toggle();}
  };
  handle.onpointercancel=e=>{
    if(e.pointerId!==pull?.id)return;
    if(pull.opened){
      settings.compact=pull.compact;applyWidth(pull.width);
      if(handle.hidden)toggle();
    }
    pull=null;
  };
  handle.onlostpointercapture=()=>{
    if(pull?.opened)onChange();
    pull=null;
  };
  function applyWidth(width){
    settings.width=width;
    stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');
  }
  function setWidth(width){
    applyWidth(Math.max(minWidth,Math.min(stage.clientWidth-26,Math.round(width))));
  }
  tabs.className='model-sidebar-tabs';tabs.setAttribute('role','tablist');
  tabs.setAttribute('aria-label',tabLabel);tabs.setAttribute('aria-orientation','vertical');
  panel.append(tabs);
  for(const [key,label] of entries){
    const button=element('button',label),body=element('section');
    button.type='button';button.id=panel.id+'-tab-'+key;body.id=panel.id+'-'+key;
    button.dataset.tab=key;button.title=label;
    button.setAttribute('role','tab');button.setAttribute('aria-controls',body.id);
    body.setAttribute('role','tabpanel');body.setAttribute('aria-labelledby',button.id);
    button.onclick=()=>{
      settings.compact=!settings.compact&&key===currentTab();
      select(key);
      body.scrollTop=0;
    };
    button.onkeydown=event=>{
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const keys=available(),index=keys.indexOf(key);
      settings.compact=false;
      select(keys[event.key==='Home'?0:event.key==='End'?keys.length-1:(index+(event.key==='ArrowDown'?1:keys.length-1))%keys.length]);
      pages.get(settings.tab).button.focus();
    };
    tabs.append(button);panel.append(body);pages.set(key,{button,body});
  }
  const grip=element('div');grip.className='model-sidebar-resize';grip.title='拖动调整侧栏宽度，向右拖到底收起';panel.append(grip);
  grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','vertical');
  grip.setAttribute('aria-label',grip.title);
  let resize=null;
  grip.onpointerdown=e=>{
    if(e.button!==0)return;
    resize={x:e.clientX,width:panel.offsetWidth,initial:settings.width,initialCompact:settings.compact,collapse:false};grip.setPointerCapture(e.pointerId);e.preventDefault();
  };
  grip.onpointermove=e=>{
    if(!resize)return;
    const requested=resize.width+resize.x-e.clientX;
    resize.collapse=requested<20;
    settings.compact=requested<Math.min(minWidth,stage.clientWidth-26);
    if(!settings.compact)setWidth(requested);
    refresh();
  };
  grip.onpointercancel=()=>{
    if(!resize)return;
    applyWidth(resize.initial);settings.compact=resize.initialCompact;resize=null;
    refresh();
  };
  grip.onlostpointercapture=()=>{
    if(!resize)return;
    const {collapse,initial}=resize;resize=null;
    if(collapse){settings.compact=false;applyWidth(initial);toggle();}
    else onChange();
  };
  stage.append(handle,panel);
  // Extension pages are transient. Never serialize a plugin ID as a workspace tab.
  let extra;
  function clearExtra(){
    if(!extra)return;
    const {button,body,controller}=extra;
    extra=null;
    controller.abort();
    body.remove();
    button.removeAttribute('aria-controls');
    button.setAttribute('aria-selected','false');
    stage.removeAttribute('data-sidebar-extension');
  }
  function toggleExtra(button,parent){
    const close=extra?.button===button;
    clearExtra();
    if(close){settings.compact=true;refresh();onChange();return;}
    const body=element('section'),controller=new AbortController();
    const {signal}=controller;
    body.id=button.id+'-page';
    body.setAttribute('role','tabpanel');body.setAttribute('aria-labelledby',button.id);
    button.setAttribute('aria-controls',body.id);button.setAttribute('aria-selected','true');
    panel.insertBefore(body,grip);
    extra={button,body,controller};
    stage.setAttribute('data-sidebar-extension','');
    const compact=settings.compact;
    settings.compact=false;refresh();
    if(compact)onChange();
    parent.addEventListener('abort',()=>{clearExtra();refresh();},{once:true,signal});
    return {body,signal};
  }
  function currentTab(){return extra?null:pages.get(settings.tab).button.hidden?available()[0]:settings.tab;}
  function select(key){clearExtra();settings.tab=key;refresh();onChange();}
  panel.addEventListener('keydown',event=>{
    if(event.key!=='Tab'||!event.ctrlKey||event.metaKey||event.altKey)return;
    event.preventDefault();event.stopPropagation();
    settings.compact=false;
    const keys=available();
    const index=extra&&event.shiftKey?0:keys.indexOf(currentTab());
    select(keys[(index+(event.shiftKey?keys.length-1:1))%keys.length]);
    focus();
  });
  function focus(){(extra??pages.get(currentTab())).button.focus({preventScroll:true});}
  function sync(show,enabled=true,empty=false){
    if(!show||settings.compact)clearExtra();
    if(extra)empty=false;
    const tab=currentTab(),compact=settings.compact;
    panel.inert=!show;panel.setAttribute('aria-hidden',String(!show));
    handle.hidden=!enabled||show;handle.setAttribute('aria-expanded',String(show));
    stage.toggleAttribute('data-model-sidebar',show);
    stage.toggleAttribute('data-sidebar-compact',compact);
    stage.toggleAttribute('data-sidebar-empty',show&&!compact&&empty);
    if(!show)return;
    for(const [key,{button,body}] of pages){
      body.hidden=compact||empty||key!==tab;
      button.setAttribute('aria-selected',String(key===tab));button.tabIndex=key===tab?0:-1;
    }
  }
  function dispose(){
    clearExtra();
    panel.remove();handle.remove();
    for(const key of ['data-model-sidebar','data-sidebar-compact','data-sidebar-empty'])stage.removeAttribute(key);
    stage.style.removeProperty('--model-sidebar-preferred');
  }
  return {panel,tabs,pages,sync,focus,toggleExtra,dispose};
}
