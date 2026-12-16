const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text??''});

export function createSidebarHandle(panel,label,title='侧栏  N'){
  const handle=element('button','‹');
  handle.className='model-sidebar-handle';handle.type='button';handle.title=title;
  handle.setAttribute('aria-keyshortcuts','N');
  handle.setAttribute('aria-controls',panel.id);handle.setAttribute('aria-label','展开'+label);
  return handle;
}

// The 3D and UV editors share the handle, tabs and draggable edge.
// Each area owns its own width, selected page and compact state.
export function createEditorSidebar({stage,id,label,tabLabel,entries,settings,toggle,refresh,onChange}){
  const keys=entries.map(([key])=>key);
  if(!keys.includes(settings.tab))settings.tab=keys[0];
  settings.width=Number.isFinite(settings.width)?Math.max(90,settings.width):280;
  settings.compact=settings.compact===true;
  stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');
  const panel=element('aside'),tabs=element('div'),pages=new Map();
  panel.className='model-sidebar';panel.id=id;panel.setAttribute('aria-label',label);
  const handle=createSidebarHandle(panel,label);
  handle.onclick=toggle;tabs.className='model-sidebar-tabs';tabs.setAttribute('role','tablist');
  tabs.setAttribute('aria-label',tabLabel);tabs.setAttribute('aria-orientation','vertical');
  panel.append(tabs);
  for(const [key,label] of entries){
    const button=element('button',label),body=element('section');
    button.type='button';button.id=panel.id+'-tab-'+key;body.id=panel.id+'-'+key;
    button.setAttribute('role','tab');button.setAttribute('aria-controls',body.id);
    body.setAttribute('role','tabpanel');body.setAttribute('aria-labelledby',button.id);
    button.onclick=()=>{
      settings.compact=!settings.compact&&key===settings.tab;
      select(key);
      body.scrollTop=0;
    };
    button.onkeydown=event=>{
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const index=keys.indexOf(key);
      settings.compact=false;
      select(keys[event.key==='Home'?0:event.key==='End'?keys.length-1:(index+(event.key==='ArrowDown'?1:keys.length-1))%keys.length]);
      pages.get(settings.tab).button.focus();
    };
    tabs.append(button);panel.append(body);pages.set(key,{button,body});
  }
  const grip=element('div');grip.className='model-sidebar-resize';grip.title='拖动调整侧栏宽度';panel.append(grip);
  let resize=null;
  grip.onpointerdown=e=>{
    if(e.button!==0)return;
    resize={x:e.clientX,width:panel.offsetWidth,initial:settings.width,initialCompact:settings.compact,collapse:false};grip.setPointerCapture(e.pointerId);e.preventDefault();
  };
  grip.onpointermove=e=>{
    if(!resize)return;
    const requested=resize.width+resize.x-e.clientX;
    resize.collapse=requested<20;
    settings.compact=requested<90;
    if(!settings.compact)settings.width=Math.max(90,Math.min(stage.clientWidth-26,requested));
    stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');refresh();
  };
  grip.onpointercancel=()=>{if(resize){settings.width=resize.initial;settings.compact=resize.initialCompact;resize=null;stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');refresh();}};
  grip.onlostpointercapture=()=>{
    if(!resize)return;
    const {collapse,initial}=resize;resize=null;
    if(collapse){settings.compact=false;settings.width=initial;stage.style.setProperty('--model-sidebar-preferred',settings.width+'px');toggle();}
    else onChange();
  };
  stage.append(handle,panel);
  function select(key){settings.tab=key;refresh();onChange();}
  panel.addEventListener('keydown',event=>{
    if(event.key!=='Tab'||!event.ctrlKey||event.metaKey||event.altKey)return;
    event.preventDefault();event.stopPropagation();
    settings.compact=false;
    select(keys[(keys.indexOf(settings.tab)+(event.shiftKey?keys.length-1:1))%keys.length]);
    focus();
  });
  function focus(){pages.get(settings.tab).button.focus({preventScroll:true});}
  function sync(show,enabled=true,empty=false){
    const {tab,compact}=settings;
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
    panel.remove();handle.remove();
    for(const key of ['data-model-sidebar','data-sidebar-compact','data-sidebar-empty'])stage.removeAttribute(key);
    stage.style.removeProperty('--model-sidebar-preferred');
  }
  return {panel,tabs,pages,sync,focus,dispose};
}
