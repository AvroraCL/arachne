import {editorNames,workspacePreset,validateLayout,leaves,findNode,replaceNode,area,split,splitArea,changeEditor,closeArea,joinAreas,areaRelations,swapAreas,migrateLayerEditors,workspaceNames,workspaceLayoutFile,parseWorkspaceLayoutFile,adoptWorkspaceLayouts} from './workspace-state.mjs';
import {dragWorkspaceCorner,dragWorkspaceDivider,stepWorkspaceDivider,workspaceDividerBorder} from './uv-selection-geometry.mjs';
import {areaIcons,areaCaptions,panelSummary,createContextActions,chromeMenu,openChromeMenu} from './area-chrome.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {drawingSidebar,resetDrawingSidebar} from './drawing-sidebar.mjs';
import {compositionKey} from './text-input.mjs';
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
const directions={left:'左侧',right:'右侧',top:'上方',bottom:'下方'};
const splitExtent=(element,axis)=>axis==='x'?element.clientWidth:element.clientHeight;
const showDividerRatio=(element,handle,ratio)=>{
  element.style.setProperty('--area-ratio',ratio);
  handle.setAttribute('aria-valuenow',String(Math.round(ratio*100)));
};
function panelPeers(panel){
  return [...panel.parentElement.children].filter(item=>
    item.matches('details')&&item.firstElementChild?.matches(panelSummary)&&item.getClientRects().length);
}

// Record the title positions before opening a disclosure moves its neighbours.
// A normal press/release remains a native summary click, including keyboard use.
function enablePanelSweep(host,signal){
  let sweep=null;
  host.addEventListener('pointerdown',event=>{
    if(sweep||event.button!==0||event.altKey||event.metaKey||event.ctrlKey||event.shiftKey||
       event.target.closest('button,input,select,a,label'))return;
    const title=event.target.closest(panelSummary);
    if(!title)return;
    const panel=title.parentElement,open=!panel.open;
    const rows=panelPeers(panel).map(item=>({
      item,initial:item.open,rect:item.firstElementChild.getBoundingClientRect()
    }));
    if(rows.length<2)return;
    const events=new AbortController(),options={capture:true,signal:events.signal};
    const start=event.clientY;
    let dragging=false;
    sweep=events;
    function end(cancel){
      events.abort();sweep=null;
      if(cancel&&dragging)for(const row of rows)row.item.open=row.initial;
      if(title.hasPointerCapture(event.pointerId))title.releasePointerCapture(event.pointerId);
    }
    title.addEventListener('pointermove',move=>{
      if(move.pointerId!==event.pointerId||Math.abs(move.clientY-start)<5)return;
      const low=Math.min(start,move.clientY),high=Math.max(start,move.clientY);
      if(!dragging&&!rows.some(r=>r.item!==panel&&r.rect.top<=high&&r.rect.bottom>=low))return;
      dragging=true;
      for(const {item,rect} of rows)if(rect.top<=high&&rect.bottom>=low)item.open=open;
    },options);
    title.addEventListener('pointerup',up=>{
      if(up.pointerId!==event.pointerId)return;
      if(dragging){
        const suppress=click=>click.preventDefault();
        title.addEventListener('click',suppress,{once:true});
        setTimeout(()=>title.removeEventListener('click',suppress),0);
      }
      end(false);
    },options);
    title.addEventListener('pointercancel',()=>end(true),options);
    title.addEventListener('lostpointercapture',()=>end(true),options);
    window.addEventListener('blur',()=>end(true),options);
    window.addEventListener('keydown',key=>{
      if(key.key==='Escape'){key.preventDefault();key.stopPropagation();end(true);}
    },options);
    title.setPointerCapture(event.pointerId);
  },{signal});
  signal.addEventListener('abort',()=>sweep?.abort(),{once:true});
}

function enableHeaderScrolling(tools){
  const pageButton=(direction,label)=>{
    const button=el('button','area-header-page',direction<0?'‹':'›');
    button.type='button';button.hidden=true;
    button.setAttribute('aria-label',label);
    button.title=label+' · 滚轮或中键拖动';
    button.onclick=()=>{tools.scrollLeft+=direction*Math.max(40,tools.clientWidth-36);};
    return button;
  };
  const left=pageButton(-1,'向左滚动工具栏'),right=pageButton(1,'向右滚动工具栏');
  tools.before(left);tools.after(right);
  const overflow=()=>tools.scrollWidth>tools.clientWidth;
  let pending=0,measure=true;
  const resized=()=>{measure=true;indicate();};
  function indicate(){
    if(pending)return;
    pending=requestAnimationFrame(refresh);
  }
  function refresh(){
    pending=0;
    if(!tools.isConnected)return;
    // Keep both buttons in the layout while scrolling so tools never jump.
    let range=tools.scrollWidth-tools.clientWidth;
    // Near the breakpoint the arrows themselves can be the only reason
    // for overflow. Measure once without them, including container styles.
    if(measure&&!left.hidden&&range>1&&range<=left.offsetWidth+right.offsetWidth+1){
      const scroll=tools.scrollLeft;
      left.hidden=right.hidden=true;
      if(tools.scrollWidth<=tools.clientWidth+1)range=0;
      else{
        left.hidden=right.hidden=false;
        tools.scrollLeft=scroll;
      }
    }
    measure=false;
    const position=tools.scrollLeft;
    const hidden=range<=1;
    if(left.hidden!==hidden)left.hidden=right.hidden=hidden;
    if(left.disabled!==(position<=1))left.disabled=position<=1;
    if(right.disabled!==(range-position<=1))right.disabled=range-position<=1;
    tools.toggleAttribute('data-more-left',!left.disabled);
    tools.toggleAttribute('data-more-right',!right.disabled);
  };
  const resize=new ResizeObserver(resized);resize.observe(tools);
  const changes=new MutationObserver(resized);
  changes.observe(tools,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden']});
  tools.addEventListener('scroll',indicate,{passive:true});
  tools.addEventListener('focusin',event=>{
    if(!overflow())return;
    const item=event.target.getBoundingClientRect(),port=tools.getBoundingClientRect();
    if(item.left<port.left)tools.scrollLeft+=item.left-port.left-2;
    else if(item.right>port.right)tools.scrollLeft+=item.right-port.right+2;
    indicate();
  });
  tools.addEventListener('wheel',event=>{
    if(event.ctrlKey||Math.abs(event.deltaX)>=Math.abs(event.deltaY)||!overflow())return;
    const left=tools.scrollLeft;
    const unit=event.deltaMode===1?16:event.deltaMode===2?tools.clientWidth:1;
    tools.scrollLeft+=event.deltaY*unit;
    if(tools.scrollLeft!==left)event.preventDefault();
  },{passive:false});
  let pan=null;
  tools.addEventListener('pointerdown',event=>{
    if(pan||event.button!==1||!overflow())return;
    pan={pointer:event.pointerId,x:event.clientX,left:tools.scrollLeft};
    tools.setPointerCapture(event.pointerId);tools.dataset.headerPanning='';event.preventDefault();
  });
  tools.addEventListener('pointermove',event=>{
    if(pan?.pointer===event.pointerId)tools.scrollLeft=pan.left+pan.x-event.clientX;
  });
  function end(event){
    if(pan?.pointer!==event.pointerId)return;
    pan=null;delete tools.dataset.headerPanning;
    if(tools.hasPointerCapture(event.pointerId))tools.releasePointerCapture(event.pointerId);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])tools.addEventListener(type,end);
  return ()=>{resize.disconnect();changes.disconnect();cancelAnimationFrame(pending);};
}
export function createAreaWorkspace({host,registry,project,initial='material',restoreActive=true,desktopWorkspace=null,canChange=()=>true,onActivate=()=>{},onWorkspace=()=>{},onVisibleEditors=()=>{},onSaveState=()=>{}}){
  const key='arachne-area-workspaces-v1',views=new Map(),layouts={};let name=initial,active=null,gesture=null,maximized=null,timer=null,disposed=false,hoverPoint=null,localSaveError=null;
  try{const saved=desktopWorkspace?.initial||JSON.parse(localStorage.getItem(key));if(restoreActive&&['modeling','material','drawing','animation'].includes(saved?.activeWorkspace))name=saved.activeWorkspace;for(const mode of Object.keys(workspaceNames))if(saved?.[mode])layouts[mode]=saved.layerEditorVersion===2?validateLayout(saved[mode]):migrateLayerEditors(saved[mode],mode);}catch{}
  for(const mode of Object.keys(workspaceNames))layouts[mode]??=workspacePreset(mode);
  // A film owns a separate animation layout. Never overwrite the user's
  // ordinary viewport/timeline arrangement when opening a composition.
  let sidebar;
  let film=false,ordinaryAnimation,filmAnimation;
  const filmKey='arachne-composition-layout-v1';
  try{
    const tree=JSON.parse(localStorage.getItem(filmKey));
    if(tree)filmAnimation=validateLayout(tree);
  }catch{}
  const root=el('div','area-layout'),notice=el('output','area-notice');notice.setAttribute('role','status');host.append(root,notice);host.classList.add('modular-workspace');
  const recovery=el('div','area-layout-save'),saveMessage=el('output'),retry=el('button','','重试保存布局'),
    useSaved=el('button','','使用已保存布局'),replace=el('button','','覆盖保存布局');
  recovery.hidden=true;retry.type=useSaved.type=replace.type='button';saveMessage.setAttribute('role','alert');
  retry.onclick=()=>desktopWorkspace?desktopWorkspace.retry():flushLocal();
  replace.onclick=()=>{if(window.confirm('用当前窗口的布局替换另一个窗口已保存的布局？'))void desktopWorkspace?.retry({replace:true});};
  useSaved.onclick=()=>{
    if(canAdjust()&&window.confirm('使用另一窗口已保存的布局？本窗口未保存的布局调整会放弃。'))
      void desktopWorkspace?.useSaved(adoptSavedLayout);
  };
  recovery.append(saveMessage,retry,useSaved,replace);host.append(recovery);
  function capture(){for(const [id,v] of views){const area=findNode(layouts[name],id);if(area?.kind==='area')area.states[area.editor]=v.instance.getState?.()||area.states[area.editor]||{};}}
  function showSaveState(message,conflict=false){
    if(disposed)return;
    recovery.hidden=!message;
    if(message)saveMessage.textContent='布局未保存。 '+message;
    replace.hidden=useSaved.hidden=!conflict;
    onSaveState();
  }
  function writeLayouts(next){
    const serialized=JSON.stringify({...next,activeWorkspace:name,layerEditorVersion:2});
    desktopWorkspace?.save(serialized,showSaveState);
    try{
      localStorage.setItem(key,serialized);
      if(localSaveError){localSaveError=null;showSaveState('');}
    }catch(error){
      if(desktopWorkspace)return true;
      localSaveError=Error(error?.name==='QuotaExceededError'?'浏览器存储空间不足，请腾出空间后重试。':'浏览器暂时无法写入本机存储，请检查站点存储权限后重试。');
      showSaveState(localSaveError.message);
      return false;
    }
    return true;
  }
  function persist(){
    if(disposed)return false;
    capture();
    if(film){
      try{localStorage.setItem(filmKey,JSON.stringify(layouts.animation));}
      catch{showSaveState('无法保存动画合成布局');return false;}
    }
    return writeLayouts(film?{...layouts,animation:ordinaryAnimation}:layouts);
  }
  function flushLocal(){clearTimeout(timer);timer=null;return persist();}
  function replaceLayouts(file){
    if(!canAdjust())throw Error('请完成当前编辑或保存，再更换工作区布局');
    const incoming=parseWorkspaceLayoutFile(file);
    takeViewport();
    capture();
    const next=adoptWorkspaceLayouts(incoming,layouts);
    writeLayouts(film?{...next,animation:ordinaryAnimation}:next);
    Object.assign(layouts,next);
    maximized=null;
    render();
    save();
  }
  function adoptSavedLayout(saved){
    if(!canAdjust())throw Error('请完成当前编辑或保存，再更换工作区布局');
    const next=Object.fromEntries(Object.keys(workspaceNames).map(mode=>[mode,validateLayout(saved[mode]??workspacePreset(mode))]));
    const before=name;
    takeViewport();clearTimeout(timer);
    for(const id of [...views.keys()])disposeView(id);
    if(film){ordinaryAnimation=next.animation;next.animation=layouts.animation;}
    Object.assign(layouts,next);
    name=saved.activeWorkspace;maximized=null;active=null;
    render({preserveFocus:false});
    if(before!==name)onWorkspace(name);
  }
  function save(){clearTimeout(timer);timer=setTimeout(persist,160);}
  function stateChanged(){save();}
  function activate(id,event){
    const view=views.get(id);if(!view||sidebar?.hidden(id))return;
    active=id;for(const [key,v] of views)v.section.toggleAttribute('data-active-area',key===id);
    view.instance.activate?.(event);onActivate(view.instance,id);save();
  }
  function showError(error){notice.textContent=error?.message||String(error);}
  const canAdjust=()=>canChange()&&!gesture&&![...views.values()].some(v=>v.instance.isEditing?.());
  function mutate(fn){
    if(!canAdjust()){showError('请完成当前编辑或保存，再调整区域');return false;}
    try{capture();layouts[name]=fn(layouts[name]);maximized=null;render();save();return true;}catch(error){showError(error);return false;}
  }
  function moveEditor(id,target){
    if(mutate(tree=>swapAreas(tree,id,target)))activate(id);
  }
  function destroyView(view){view.jump?.dispose();view.stopHeader();view.instance.dispose();view.section.remove();}
  function disposeView(id){const view=views.get(id);if(view){views.delete(id);destroyView(view);}}

  // Retain at most one inactive context during quick modeling/material round trips.
  // Area IDs can repeat across workspaces, so detach its controller before reuse.
  let parked=null;
  function takeViewport(next){
    if(!parked)return;
    const {id,workspace,view,documentId,revision,expiry,unsubscribe}=parked;
    parked=null;clearTimeout(expiry);unsubscribe();
    if(next===workspace&&project.document?.id===documentId&&project.document?.revision===revision&&
       findNode(layouts[next],id)?.editor==='viewport'&&view.instance.viewport.canRetain())return [id,view];
    destroyView(view);
  }
  function leaveWorkspace(next,loading){
    const pair=!loading&&!maximized&&!film&&['modeling','material'].includes(name)&&
      ['modeling','material'].includes(next)&&project.document&&(navigator.deviceMemory??8)>=8&&
      leaves(layouts[next]).filter(a=>a.editor==='viewport').length===1;
    const resume=takeViewport(pair?next:null);
    const candidates=[...views].filter(([,v])=>v.type==='viewport');
    if(pair&&candidates.length===1&&candidates[0][1].instance.canPark?.(!!resume)){
      const [id,view]=candidates[0];
      views.delete(id);view.instance.park();view.section.remove();
      parked={id,view,workspace:name,documentId:project.document.id,revision:project.document.revision,
        expiry:setTimeout(()=>takeViewport(),15000),
        unsubscribe:project.subscribe(({kind})=>{if(kind==='project')takeViewport();})};
    }
    for(const id of [...views.keys()])disposeView(id);
    if(resume)views.set(...resume);
  }
  // Presentation is local to an editor slot, independent of project data and portable layouts.
  const presentKey='arachne-area-display-v1',display=new Map();
  try{
    const saved=JSON.parse(localStorage.getItem(presentKey));
    if(Array.isArray(saved))for(const pair of saved){
      if(Array.isArray(pair)&&typeof pair[0]==='string'&&Number.isInteger(pair[1])&&pair[1]>0&&pair[1]<8)
        display.set(pair[0],pair[1]);
    }
  }catch{}
  const displayId=view=>JSON.stringify([name,view.section.dataset.areaId,view.type]);
  function present(view){
    const flags=display.get(displayId(view))||0;
    view.section.toggleAttribute('data-header-bottom',!!(flags&1));
    view.section.toggleAttribute('data-rail-hidden',!!(flags&2));
    view.section.toggleAttribute('data-tools-hidden',!!(flags&4));
  }
  function menuFor(id){
    const menu=el('details','area-menu'),summary=el('summary');summary.innerHTML=areaIcons.more;summary.title='区域操作';summary.setAttribute('aria-label','区域操作');
    const content=el('div','area-menu-content');
    function item(label,action,icon,group=content){const b=el('button');if(icon)b.innerHTML=areaIcons[icon];b.append(el('span','',label));b.type='button';b.onclick=()=>{menu.open=false;action();};group.append(b);return b;}
    item('左右分割',()=>mutate(tree=>splitArea(tree,id,'x')),'splitX');item('上下分割',()=>mutate(tree=>splitArea(tree,id,'y')),'splitY');
    const joins=el('div','area-neighbor-options'),swaps=el('div','area-neighbor-options');content.append(joins,swaps);
    let previewed=null;
    function previewTarget(section){
      if(previewed)delete previewed.dataset.areaMenuTarget;
      previewed=section;
      if(previewed)previewed.dataset.areaMenuTarget='';
    }
    function neighborItem(label,neighbor,action,icon,group){
      const view=views.get(neighbor.id),b=item(label,action,icon,group);
      b.title=editorNames[view?.type]||'';
      b.onpointerenter=b.onfocus=()=>previewTarget(view?.section);
      b.onpointerleave=b.onblur=()=>previewTarget(null);
    }
    menu.addEventListener('toggle',()=>{
      previewTarget(null);
      if(!menu.open)return;
      const layout=layouts[name];
      joins.replaceChildren();swaps.replaceChildren();
      if(maximized)return;
      const {adjacent:neighbors,fullEdge}=areaRelations(layout,id);
      for(const neighbor of fullEdge){
        neighborItem(`与${directions[neighbor.direction]}合并`,neighbor,()=>mutate(tree=>joinAreas(tree,id,neighbor.id)),'join',joins);
      }
      for(const neighbor of neighbors){
        const direction=directions[neighbor.direction],type=editorNames[views.get(neighbor.id)?.type];
        const multiple=neighbors.some(other=>other!==neighbor&&other.direction===neighbor.direction);
        neighborItem(`与${direction}交换编辑器${multiple?'　'+type:''}`,neighbor,()=>moveEditor(id,neighbor.id),'swap',swaps);
      }
    });
    const adjust=flag=>{
      const view=views.get(id),key=displayId(view);
      const next=flag?(display.get(key)||0)^flag:0;
      if(next)display.set(key,next);else display.delete(key);
      present(view);
      try{localStorage.setItem(presentKey,JSON.stringify([...display]));}
      catch{showError(Error('无法保存显示偏好，仅在本次使用时生效'));}
    };
    const position=item('标题栏移到底部',()=>adjust(1),'swap');
    const rail=item('隐藏左侧工具栏',()=>adjust(2),'hidden');
    const tools=item('收起标题栏工具',()=>adjust(4),'hidden');
    const reset=item('恢复区域显示',()=>adjust(0),'restore');
    menu.addEventListener('toggle',()=>{
      if(!menu.open)return;
      const view=views.get(id),flags=display.get(displayId(view))||0;
      position.lastElementChild.textContent=flags&1?'标题栏移到顶部':'标题栏移到底部';
      rail.hidden=!view.section.querySelector('.document-tools,.model-tool-rail:not([hidden]),.uv-tool-rail');
      tools.hidden=!view.section.querySelector('.area-header-tools>*');
      for(const [b,flag,label] of [[rail,2,'左侧工具栏'],[tools,4,'标题栏工具']]){
        const hidden=!!(flags&flag);
        b.replaceChildren(el('span','',(hidden?'显示':flag===2?'隐藏':'收起')+label));
        b.insertAdjacentHTML('afterbegin',areaIcons[hidden?'eye':'hidden']);
      }
      reset.hidden=!flags;
    });
    const maximizeItem=item('最大化区域',()=>maximize(id),'maximize'),shortcut=el('kbd','','Ctrl Space');shortcut.setAttribute('aria-hidden','true');maximizeItem.append(shortcut);
    const closeItem=item('关闭区域',()=>mutate(tree=>closeArea(tree,id)),'close');
    menu.addEventListener('toggle',()=>{
      maximizeItem.hidden=maximized===id;
      closeItem.disabled=layouts[name].kind==='area';
      closeItem.title=closeItem.disabled?'至少保留一个区域':'关闭当前区域，由相邻区域补位';
    });
    menu.append(summary,content);chromeMenu(menu,content);return menu;
  }
  function maximize(id){
    const view=views.get(id);
    if(!view||!canAdjust())return;
    const restoreFocused=document.activeElement===view.restore;
    active=id;maximized=maximized===id?null:id;render();
    if(maximized&&!view.section.contains(document.activeElement))view.restore.focus({preventScroll:true});
    if(!maximized&&restoreFocused)view.summary.focus({preventScroll:true});
  }
  const agentEnabled=()=>document.documentElement.dataset.aep?.split(' ').includes('agent');
  function sectionJump(view){
    const trigger=el('button','area-section-jump');
    trigger.type='button';trigger.title='定位属性分组';trigger.setAttribute('aria-label',trigger.title);
    trigger.innerHTML=areaIcons.scene;
    const menu=createContextActions(trigger.title,showError);
    menu.bindTrigger(trigger);
    view.summary.parentElement.before(trigger);
    trigger.onclick=()=>{
      const summaries=[...view.body.querySelectorAll(panelSummary)].filter(s=>s.getClientRects().length);
      const items=summaries.map(summary=>({
        label:summary.parentElement.dataset.searchTitle||summary.querySelector(':scope > span')?.textContent||summary.textContent,
        icon:summary.parentElement.open?'snapCheck':null,
        run(){
          if(!summary.isConnected)return;
          summary.parentElement.open=true;
          summary.focus({preventScroll:true});summary.scrollIntoView({block:'start',inline:'nearest'});
        }
      }));
      if(items.length>1)items.push(null,{label:'全部折叠',run(){
        for(const summary of summaries)summary.parentElement.open=false;
        trigger.focus({preventScroll:true});
      }});
      if(!items.length)items.push({label:'当前没有可定位的分组',enabled:false});
      const rect=trigger.getBoundingClientRect();
      menu.open({clientX:rect.left,clientY:rect.bottom},null,items,items.length>6?{search:'搜索分组'}:{});
    };
    return menu;
  }
  function createView(area){
    const section=el('section','editor-area');section.dataset.areaId=area.id;section.dataset.editor=area.editor;section.setAttribute('aria-label',editorNames[area.editor]);
    const header=el('header','area-header'),select=el('select'),body=el('div','area-content');
    select.setAttribute('aria-label','编辑器类型');select.dataset.searchable='false';
    for(const [label,ids] of [
      ['常规',['viewport','image','uv','texturePaint','renderResult']],
      ['动画',['timeline','motion','composite','sequence']],
      ['材质与图层',['shader','textureSets','layers','properties','imageLayers','imageProperties']],
      ['数据',['scene','renderSettings','library','console']],
      ['协作',['agent']]
    ]){
      const group=el('optgroup');group.label=label;
      for(const id of ids)group.append(new Option(editorNames[id],id));
      select.append(group);
    }
    select.querySelector('option[value="agent"]').hidden=!agentEnabled();
    select.value=area.editor;
    const actions=menuFor(area.id),title=el('span','area-local-title'),caption=el('span','area-caption',areaCaptions[area.editor]),tools=el('div','area-header-tools');
    const restore=el('button','area-restore');restore.type='button';restore.title='返回布局 · Ctrl Space';restore.hidden=true;
    restore.innerHTML=areaIcons.restore;restore.append(el('span','','返回布局'));restore.onclick=()=>maximize(area.id);
    header.append(select,caption,tools,title,restore,actions);section.append(header,body);
    const corner=el('button','area-corner');corner.type='button';corner.title='拖动分割 · Ctrl 拖动交换编辑器 · Esc 取消';corner.setAttribute('aria-label','拖动分割区域');section.append(corner);
    select.title=editorNames[area.editor]+' · 切换编辑器';
    enhanceSelectMenu(select,{menuClass:'editor-type-menu',optionIcon:option=>areaIcons[option.value],iconOnly:true});
    select.closest('.custom-select').classList.add('area-editor-picker');
    const context={host:body,root:section,header,tools,title,maximize:()=>maximize(area.id),areaId:area.id,workspaceName:name,state:structuredClone(area.states[area.editor]||{}),project,onChange:stateChanged,
      activate:()=>activate(area.id),error:showError};
    const instance=registry.create(area.editor,context),stopHeader=enableHeaderScrolling(tools),view={section,select,body,instance,restore,stopHeader,summary:actions.querySelector('summary'),type:area.editor};views.set(area.id,view);
    if(['renderSettings','properties'].includes(area.editor))view.jump=sectionJump(view);
    select.onchange=()=>{
      const pickerFocused=select.parentElement.contains(document.activeElement);
      if(!mutate(tree=>changeEditor(tree,area.id,select.value))){
        select.value=area.editor;syncSelectMenu(select);return;
      }
      if(pickerFocused)views.get(area.id).section.querySelector('.area-editor-picker>.custom-select-button').focus({preventScroll:true});
    };
    section.addEventListener('pointerdown',event=>{if(!event.target.closest('.area-menu,.area-corner'))activate(area.id,event);},true);
    section.addEventListener('focusin',()=>{if(active!==area.id)activate(area.id);});
    const ownsCorner=event=>gesture?.owner===corner&&gesture.pointer===event.pointerId;
    corner.onpointerdown=event=>{
      if(event.button||!canAdjust()||event.ctrlKey&&maximized)return;
      const common={id:area.id,pointer:event.pointerId,owner:corner};
      if(event.ctrlKey){
        gesture={...common,kind:'swap',target:null};
        section.dataset.areaSwap='source';
      }else{
        const rect=body.getBoundingClientRect(),preview=el('div','area-split-preview');body.append(preview);
        gesture={...common,kind:'split',start:{x:event.clientX,y:event.clientY},rect,preview,axis:null,ratio:.5};
      }
      corner.setPointerCapture(event.pointerId);event.preventDefault();
    };
    corner.onpointermove=event=>{
      if(!ownsCorner(event))return;
      const g=gesture;
      if(g.kind==='swap'){
        const hit=document.elementFromPoint(event.clientX,event.clientY)?.closest('.editor-area'),id=hit?.dataset.areaId;
        const target=id!==g.id&&views.get(id)?.section===hit?id:null;
        if(target===g.target)return;
        clearSwapTarget(g.target);g.target=target;
        if(target)hit.dataset.areaSwap='target';
        return;
      }
      const split=dragWorkspaceCorner(g.start,event.clientX,event.clientY,g.rect);
      if(!split)return;
      g.axis=split.axis;g.ratio=split.ratio;
      g.preview.dataset.axis=g.axis;g.preview.style.setProperty('--split-position',g.ratio*100+'%');
    };
    corner.onpointerup=event=>{
      if(!ownsCorner(event))return;
      const g=gesture;cancelGesture();
      if(g.kind==='swap'&&g.target)moveEditor(g.id,g.target);
      if(g.kind==='split'&&g.axis)mutate(tree=>splitArea(tree,area.id,g.axis,g.ratio));
    };
    corner.onpointercancel=corner.onlostpointercapture=event=>{if(ownsCorner(event))cancelGesture();};
    corner.oncontextmenu=event=>{
      if(gesture?.owner!==corner)return;
      event.preventDefault();event.stopPropagation();
      if(gesture.kind==='split')cancelGesture();
    };
    return view;
  }
  // Only adapt the stock inspector column. Never persist a ratio on window resize.
  function displayRatio(node){
    const width=root.clientWidth;
    if(!width||node!==layouts[name]||node.axis!=='x'||node.ratio!==0.79||
       node.first.first?.id!=='main'||!leaves(node.second).some(area=>area.id==='side-bottom'))return node.ratio;
    return Math.min(node.ratio,Math.max(0.68,1-312/width));
  }
  function fitColumns(){
    const node=layouts[name],element=root.firstElementChild;
    if(element&&!maximized&&node.axis==='x'&&gesture?.kind!=='resize'){
      showDividerRatio(element,element.children[1],displayRatio(node));
    }
  }
  const resizeColumns=new ResizeObserver(fitColumns);
  resizeColumns.observe(root);
  function divider(node,element){
    const handle=el('div','area-divider'),horizontal=node.axis==='x';
    handle.dataset.splitId=node.id;handle.dataset.axis=node.axis;handle.tabIndex=0;
    handle.setAttribute('role','separator');handle.setAttribute('aria-label',horizontal?'调整区域宽度':'调整区域高度');handle.setAttribute('aria-orientation',horizontal?'vertical':'horizontal');
    handle.setAttribute('aria-valuemin','5');handle.setAttribute('aria-valuemax','95');
    handle.title='拖动调整 · Ctrl 吸附 · Esc 取消';
    showDividerRatio(element,handle,displayRatio(node));
    const position=event=>horizontal?event.clientX:event.clientY;
    const owns=event=>gesture?.owner===handle&&gesture.pointer===event.pointerId;
    handle.onpointerdown=event=>{
      if(event.button||!canAdjust())return;
      const extent=splitExtent(element,node.axis);
      if(!extent)return;
      const ratio=displayRatio(node);
      gesture={kind:'resize',pointer:event.pointerId,ratio,previewRatio:ratio,start:position(event),extent,owner:handle,element};
      handle.setPointerCapture(event.pointerId);handle.dataset.resizing='';document.body.dataset.areaResizing=node.axis;event.preventDefault();
    };
    handle.onpointermove=event=>{
      if(!owns(event))return;
      const g=gesture,offset=position(event)-g.start;
      if(!offset&&g.previewRatio===g.ratio)return;
      g.previewRatio=dragWorkspaceDivider(g.ratio,offset,g.extent,event.ctrlKey);
      showDividerRatio(element,handle,g.previewRatio);
    };
    handle.onpointerup=event=>{
      if(!owns(event))return;
      if(gesture.previewRatio!==gesture.ratio)node.ratio=gesture.previewRatio;
      gesture=null;delete handle.dataset.resizing;delete document.body.dataset.areaResizing;
      if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);
      fitColumns();save();
    };
    handle.onpointercancel=handle.onlostpointercapture=event=>{if(owns(event))cancelGesture();};
    handle.onkeydown=event=>{
      const back=horizontal?'ArrowLeft':'ArrowUp',forward=horizontal?'ArrowRight':'ArrowDown',key=event.key;
      if(![back,forward,'Home'].includes(key)||event.metaKey||event.altKey)return;
      event.preventDefault();event.stopPropagation();
      if(!canAdjust()){showError('请完成当前编辑或保存，再调整区域');return;}
      node.ratio=stepWorkspaceDivider(displayRatio(node),splitExtent(element,node.axis),key==='Home'?0:key===back?-1:1,event.shiftKey);
      showDividerRatio(element,handle,displayRatio(node));save();
    };
    handle.oncontextmenu=event=>{
      event.preventDefault();
      const edge=handle.getBoundingClientRect(),cross=horizontal?event.clientY:event.clientX;
      const bordering=leaves(node.first).map(({id})=>views.get(id)?.section).filter(Boolean).find(section=>{
        const r=section.getBoundingClientRect();
        return horizontal?workspaceDividerBorder(r.right,edge.left,cross,r.top,r.bottom):
          workspaceDividerBorder(r.bottom,edge.top,cross,r.left,r.right);
      });
      const menu=bordering?.querySelector('.area-menu');
      if(menu)openChromeMenu(menu,{x:event.clientX,y:event.clientY});
    };
    return handle;
  }
  function build(node){
    if(node.kind==='area')return views.get(node.id).section;
    const element=el('div','area-split');element.dataset.axis=node.axis;element.style.setProperty('--area-ratio',node.ratio);element.append(build(node.first),divider(node,element),build(node.second));return element;
  }
  function updateVisibility(){
    const visibleEditors=[];
    for(const [id,v] of views){
      const visible=(!maximized||id===maximized)&&!sidebar?.hidden(id);
      v.restore.hidden=id!==maximized;
      v.instance.setVisible?.(visible);
      if(visible)visibleEditors.push(v.instance);
    }
    onVisibleEditors(visibleEditors);
  }
  function render({preserveFocus=true}={}){
    sidebar?.dispose();sidebar=null;
    const focus=preserveFocus&&root.contains(document.activeElement)?document.activeElement:null;
    const wanted=leaves(layouts[name]);for(const [id,v] of [...views])if(!wanted.some(a=>a.id===id&&a.editor===v.type))disposeView(id);
    for(const area of wanted)if(!views.has(area.id))createView(area);
    for(const view of views.values())present(view);
    // Move existing area elements; editor DOM and view instances survive tree edits.
    const newRoot=maximized?views.get(maximized)?.section:build(layouts[name]);
    if(maximized){
      // Keep suspended editors connected: shared controls still address their DOM.
      const suspended=el('div');suspended.hidden=true;suspended.inert=true;
      for(const [id,v] of views)if(id!==maximized)suspended.append(v.section);
      root.replaceChildren(newRoot,suspended);
    }else root.replaceChildren(newRoot);
    host.dataset.workspace=name;root.toggleAttribute('data-maximized',!!maximized);
    if(!maximized&&name==='drawing'){
      sidebar=drawingSidebar({tree:layouts[name],split:newRoot,views,allowed:canAdjust,
        changed(id){updateVisibility();activate(id);}});
    }
    updateVisibility();
    if(!active||!views.has(active)||sidebar?.hidden(active))active=wanted[0]?.id;
    for(const [id,v] of views)v.section.toggleAttribute('data-active-area',id===active);
    if(focus?.isConnected&&!focus.closest('[hidden],[inert],[popover]:not(:popover-open)'))focus.focus({preventScroll:true});
    queueMicrotask(()=>{if(!disposed&&views.has(active))activate(active);});
  }
  function clearSwapTarget(id){
    const section=views.get(id)?.section;
    if(section)delete section.dataset.areaSwap;
  }
  function cancelGesture(){
    const g=gesture;if(!g)return;gesture=null;delete document.body.dataset.areaResizing;
    if(g.kind==='resize'){delete g.owner.dataset.resizing;showDividerRatio(g.element,g.owner,g.ratio);fitColumns();}
    else if(g.kind==='swap'){clearSwapTarget(g.id);clearSwapTarget(g.target);}
    else g.preview.remove();
    if(g.owner.hasPointerCapture(g.pointer))g.owner.releasePointerCapture(g.pointer);
  }
  const abort=new AbortController(),signal=abort.signal;
  window.addEventListener('arachne-extensions',()=>{
    takeViewport();
    for(const {select} of views.values())select.querySelector('option[value="agent"]').hidden=!agentEnabled();
  },{signal:abort.signal});

  enablePanelSweep(host,signal);
  host.addEventListener('click',event=>{
    if(event.defaultPrevented||event.altKey||!(event.ctrlKey||event.metaKey||event.shiftKey))return;
    const summary=event.target.closest(panelSummary);
    if(!summary||event.target.closest('button,input,select,a,label'))return;
    const panel=summary.parentElement;
    const peers=panelPeers(panel);
    const solo=event.ctrlKey||event.metaKey,open=!panel.open;
    event.preventDefault();
    for(const item of peers)item.open=solo?item===panel:open;
    summary.scrollIntoView({block:'nearest',inline:'nearest'});
  },{signal});
  host.addEventListener('pointermove',event=>{hoverPoint=[event.clientX,event.clientY];},{capture:true,signal});
  host.addEventListener('pointerleave',()=>{hoverPoint=null;},{signal});
  window.addEventListener('keydown',event=>{
    if(compositionKey(event))return;
    if(event.key==='Escape'&&gesture){event.preventDefault();event.stopPropagation();cancelGesture();return;}
    if((event.key==='Escape'||event.key==='Tab')&&sidebar?.handleKey(event)){
      event.preventDefault();event.stopPropagation();return;
    }
    if(event.code!=='Space'||!event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    if(event.target.closest?.('input,textarea,select,[contenteditable]')||document.querySelector('dialog[open],.custom-select-menu,:popover-open:not(.paint-tooltip)'))return;
    const hovered=hoverPoint&&document.elementFromPoint(...hoverPoint)?.closest('.editor-area')?.dataset.areaId;
    const focused=event.target.closest?.('.editor-area')?.dataset.areaId;
    const target=maximized||hovered||focused||active;
    if(!views.has(target)||!canAdjust())return;
    event.preventDefault();event.stopPropagation();if(!event.repeat)maximize(target);
  },{capture:true,signal});
  window.addEventListener('blur',cancelGesture,{signal});window.addEventListener('pagehide',persist,{signal});
  host.addEventListener('contextmenu',event=>{if(event.target.closest('.area-header')){event.preventDefault();openChromeMenu(event.target.closest('.editor-area').querySelector('.area-menu'),{x:event.clientX,y:event.clientY});}},{signal});
  render();
  return {
    sync(){for(const view of views.values())view.instance.sync?.();},
    useComposition(enabled){
      if(film===enabled)return;
      takeViewport();
      cancelGesture();capture();
      if(enabled){ordinaryAnimation=layouts.animation;layouts.animation=filmAnimation??workspacePreset('composition');}
      else{persist();filmAnimation=layouts.animation;layouts.animation=ordinaryAnimation;}
      film=enabled;
      if(name==='animation'){
        for(const id of [...views.keys()])disposeView(id);
        active=null;maximized=null;render();
      }
    },
    switchWorkspace(next,{loading=false}={}){
      if(!Object.hasOwn(layouts,next)||next===name)return true;
      if((!loading&&!canChange())||[...views.values()].some(v=>v.instance.isEditing?.()))return false;
      cancelGesture();persist();
      leaveWorkspace(next,loading);
      name=next;active=null;maximized=null;render();onWorkspace(next);save();return true;
    },
    openEditor(type,{placement}={}){
      const existing=[...views].find(([,view])=>view.type===type);
      if(existing){
        const [id,view]=existing;
        if(maximized&&maximized!==id){
          if(!canAdjust())return;
          maximized=null;active=id;render({preserveFocus:false});
        }
        if(sidebar?.hidden(id)){
          sidebar.reveal(id);
          if(sidebar.hidden(id))return;
        }else activate(id);
        view.summary.focus({preventScroll:true});
        return;
      }
      const target=leaves(layouts[name]).find(a=>['viewport','image','uv'].includes(a.editor))||leaves(layouts[name])[0],id=crypto.randomUUID();
      const changed=mutate(tree=>{
        if(placement==='sidebar'&&tree.kind==='split'&&tree.axis==='x'){
          const side=tree.second,pane=area(type,id);
          const column=type==='textureSets'?split('y',pane,side,.28):split('y',side,pane,.62);
          return validateLayout(replaceNode(tree,side.id,column));
        }
        return changeEditor(splitArea(tree,target.id,placement==='beside'?'x':'y',placement==='beside'?.55:.62,id),id,type);
      });
      if(changed)activate(id);
    },
    reset(){takeViewport();mutate(()=>{
      if(name==='drawing')resetDrawingSidebar();
      return workspacePreset(film&&name==='animation'?'composition':name);
    });},
    exportLayouts:()=>workspaceLayoutFile(layouts),replaceLayouts,
    save:flushLocal,get layoutSaveError(){return localSaveError;},getState(){capture();return {workspace:name,tree:structuredClone(layouts[name]),active};},
    editors:()=>[...views.values()].map(v=>v.instance),
    editorFor(element){
      const section=element?.closest?.('.editor-area'),view=views.get(section?.dataset.areaId);
      return view&&view.section===section&&!section.closest('[inert]')?view.instance:undefined;
    },
    get active(){return views.get(active)?.instance;},get name(){return name;},
    dispose(){if(disposed)return;persist();disposed=true;sidebar?.dispose();takeViewport();resizeColumns.disconnect();abort.abort();cancelGesture();clearTimeout(timer);for(const id of [...views.keys()])disposeView(id);root.remove();notice.remove();recovery.remove();}
  };
}
