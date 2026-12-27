import {createSearchPicker,filterSearch,searchTerms} from './search-picker.mjs';
import {compositionKey,editingField} from './text-input.mjs';
import {currentEditorCommands} from './editor-commands.mjs';
import {projectTemplates} from './project-templates.mjs';

const commands=[
  ...Object.entries(projectTemplates).map(([key,{label}])=>({
    target:'file-new-'+key,name:'新建工程（'+label+'）',group:'文件',keys:'create project '+key
  })),
  {target:'new',name:'新建工程（自定义）',group:'文件',keys:'create project custom'},
  ...[['glb','GLB'],['gltf','glTF'],['obj','OBJ'],['svg','SVG 轮廓']].map(([id,label])=>({
    target:'import-model-'+id,name:'导入 '+label+' 模型',group:'文件',keys:'导入模型 import model'
  })),
  {target:'open-image-file',name:'导入图像',group:'文件',keys:'导入图片 打开图像 文档 ICC open image'},
  {target:'open-projects',name:'打开工程',group:'文件',keys:'切换项目 open project'},
  {target:'open-paint-import',name:'打开工程文件',group:'文件',keys:'导入 arcd zip archive import'},
  {target:'open-project-copy',name:'另存为工程',group:'文件',keys:'独立副本 save as copy'},
  {target:'open-project-details',name:'工程详情',group:'文件',keys:'修订号 details'},
  {target:'open-delivery',name:'导出',group:'文件',keys:'贴图模型交付 export glb zip'},
  {target:'create-paint-backup',name:'导出工程文件 (.arcd)',group:'文件',keys:'备份 duplicate backup'},
  {target:'undo',name:'撤销',group:'编辑',keys:'undo'},
  {target:'redo',name:'重做',group:'编辑',keys:'redo'},
  {target:'open-history',name:'历史记录',group:'编辑',keys:'history'},
  {target:'open-paint-render',name:'路径追踪出图',group:'渲染',keys:'render path tracing png exr'},
  {target:'open-view-layers',name:'渲染视图层',group:'渲染',keys:'分层 材质覆盖 灯光组 view layers'},
  {target:'open-render-batch',name:'相机批量出图',group:'渲染',keys:'镜头书签 batch render cameras'},
  {target:'open-texture-sets',name:'纹理集',group:'窗口',keys:'texture sets material slots'},
  {target:'open-render-results',name:'渲染结果',group:'渲染',keys:'render results'},
  {target:'open-task-monitor',name:'后台任务',group:'渲染',keys:'进度 日志 jobs tasks'},
  {target:'preview',name:'生成 4K 预览',group:'渲染',keys:'烘焙贴图 bake preview'},
  {target:'open-normal-bake',name:'烘焙高模法线',group:'渲染',keys:'bake high low normal tangent'},
  {target:'open-render-settings',name:'渲染设置',group:'渲染',keys:'render settings'},
  {area:'modeling',name:'切换到建模',group:'工作区',keys:'modeling'},
  {area:'material',name:'切换到材质',group:'工作区',keys:'涂装 material'},
  {area:'drawing',name:'切换到绘制',group:'工作区',keys:'绘图画布 drawing paint'},
  {area:'animation',name:'切换到动画',group:'工作区',keys:'animation timeline'},
  {target:'open-workspace-layouts',name:'工作区布局',group:'窗口',keys:'布局导入导出 workspace layout'},
  {target:'open-settings',name:'设置',group:'应用',keys:'偏好 preferences settings'},
];

export function setupCommandPicker({canOpen,guideCommands=()=>[]}){
  const dialog=document.getElementById('command-picker');
  const input=document.getElementById('command-search');
  const trigger=document.getElementById('open-command-picker');
  const list=document.getElementById('command-results');
  const general=commands.map((command,index)=>({
    ...command,
    id:command.target||'workspace/'+command.area,
    index,
    control:command.area?document.querySelector('[data-area-mode="'+command.area+'"]'):document.getElementById(command.target),
    search:[command.name,command.group,command.keys].join(' ')
  }));
  const title=dialog.querySelector('strong'),hint=document.getElementById('command-hint');
  const storageKey='arachne-command-favorites-v1';
  let entries=general,quick=false;
  const favorites=new Set();
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey));
    // Editor favorites store [menu path, label]. Keep existing pins and their
    // order when opening workspaces saved before command suffixes were removed.
    if(Array.isArray(saved))for(const key of saved)if(typeof key==='string'){
      favorites.add(key.startsWith('["')?key.replace(/…(?= › |"\]$)/g,''):key);
    }
  }catch{}
  function persist(){
    try{localStorage.setItem(storageKey,JSON.stringify([...favorites]));}
    catch{hint.textContent='偏好存储不可用，收藏仅在当前页面生效';}
  }
  function toggleFavorite(row){
    const entry=entries[Number(row.dataset.value)];
    if(!entry)return;
    const add=!favorites.has(entry.id);
    if(add)favorites.add(entry.id);else favorites.delete(entry.id);
    persist();
    if(quick)render();
    else{
      mark(row.querySelector('.command-star'),entry);
      row.setAttribute('aria-label',entry.name+(add?'，已收藏':''));
    }
  }
  function mark(star,entry){
    const pinned=favorites.has(entry.id);
    star.textContent=pinned?'★':'☆';star.classList.toggle('pinned',pinned);
    star.title=pinned?'取消收藏':'加入快速收藏';
  }
  for(const type of ['contextmenu','click'])list.addEventListener(type,event=>{
    const row=event.target.closest('.picker-row');
    if(!row||type==='click'&&!event.target.closest('.command-star'))return;
    event.preventDefault();event.stopImmediatePropagation();toggleFavorite(row);
  },true);
  input.addEventListener('keydown',event=>{
    if(quick&&event.altKey&&!event.ctrlKey&&!event.metaKey&&!compositionKey(event)&&['ArrowUp','ArrowDown'].includes(event.key)){
      event.preventDefault();
      const row=list.querySelector('[aria-selected=true]');
      const other=event.key==='ArrowUp'?row?.previousElementSibling:row?.nextElementSibling;
      if(!other)return;
      const order=[...favorites],a=order.indexOf(entries[row.dataset.value].id),b=order.indexOf(entries[other.dataset.value].id);
      if(a<0||b<0)return;
      [order[a],order[b]]=[order[b],order[a]];
      favorites.clear();for(const id of order)favorites.add(id);
      persist();render();picker.selectValue(row.dataset.value);return;
    }
    if(event.key!=='Enter'||!event.altKey||compositionKey(event)||event.repeat)return;
    const row=list.querySelector('[aria-selected=true]');
    if(row){event.preventDefault();toggleFavorite(row);}
  });
  const pickerHint='右键或 Alt+Enter 收藏命令，按 Q 打开收藏';
  const picker=createSearchPicker({
    input,list,message:document.getElementById('command-results-message'),onSelect:invoke
  });
  const enabled=entry=>entry?.invoke?true:entry?.control&&!entry.control.disabled&&!entry.control.hidden;

  function invoke(value){
    const entry=entries[Number(value)];
    if(!enabled(entry))return;
    dialog.close();
    if(entry.invoke)entry.invoke();else entry.control.click();
  }

  function render(){
    const terms=searchTerms(input.value);
    const matches=filterSearch(entries.filter(entry=>enabled(entry)&&(!entry.reason||terms.length||quick)&&(!quick||favorites.has(entry.id))),terms,entry=>entry.search);
    if(quick){
      const order=new Map([...favorites].map((id,i)=>[id,i]));
      matches.sort((a,b)=>order.get(a.id)-order.get(b.id));
    }else if(terms.length){
      const rank=entry=>{
        const name=entry.name.replace(/…$/,'').toLocaleLowerCase();
        if(terms.length===1&&name===terms[0])return 0;
        if(terms.every(word=>name.includes(word)))return name.startsWith(terms[0])?1:2;
        return 3;
      };
      matches.sort((a,b)=>rank(a)-rank(b)||Number(!!a.reason)-Number(!!b.reason));
    }
    picker.setItems(matches.map(entry=>{
      const name=document.createElement('span'),group=document.createElement('span');
      const star=document.createElement('span');star.className='command-star';
      star.setAttribute('aria-hidden','true');mark(star,entry);
      name.className='picker-row-name';name.textContent=entry.name;
      group.className='picker-row-detail';group.textContent=entry.reason||[entry.group,entry.shortcut].filter(Boolean).join('　');
      return {value:String(entry.index),content:[star,name,group],label:entry.name+(entry.reason?'，'+entry.reason:'')+(favorites.has(entry.id)?'，已收藏':'')};
    }),quick&&!terms.length?'当前没有可用的收藏。按 F3 搜索命令，右键即可收藏。':'没有匹配的命令');
  }

  function show(favoritesOnly=false){
    if(!canOpen())return false;
    quick=favoritesOnly;
    title.textContent=quick?'快速收藏':'搜索命令';
    hint.textContent=quick?'Alt+↑↓ 调整顺序，右键或 Alt+Enter 取消收藏':pickerHint;
    dialog.toggleAttribute('data-quick',quick);
    const menu=document.querySelector('.paint-menu[open]');
    if(menu){menu.open=false;menu.querySelector('summary')?.focus();}
    const local=currentEditorCommands();
    const guides=guideCommands().filter(item=>!local.some(command=>command.name.replace(/…$/,'')===item.name));
    entries=general.concat([...local,...guides].map((item,i)=>({...item,index:general.length+i})));
    input.value='';render();dialog.showModal();input.focus();
    return true;
  }

  trigger.onclick=()=>show();
  document.getElementById('open-command-favorites').onclick=()=>show(true);
  dialog.addEventListener('close',()=>{if(!dialog.open)entries=general;});
  input.oninput=render;
  document.getElementById('close-command-picker').onclick=()=>dialog.close();
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||compositionKey(event)||event.repeat||event.altKey||event.shiftKey)return;
    const primary=event.metaKey||event.ctrlKey;
    const typing=editingField(event);
    const quickKey=!primary&&event.key.toLowerCase()==='q';
    if(quickKey&&event.target.closest?.('.document-editor[data-mask-shortcut]'))return;
    const cycle=event.ctrlKey&&!event.metaKey&&['PageUp','PageDown'].includes(event.key);
    if((quickKey||cycle)&&(typing||document.querySelector('dialog[open],.custom-select-menu,:popover-open:not(.paint-tooltip)')))return;
    if(cycle&&canOpen()){
      const tabs=[...document.querySelectorAll('[data-area-mode]:enabled')];
      const i=tabs.findIndex(tab=>tab.getAttribute('aria-pressed')==='true');
      if(i<0)return;
      event.preventDefault();event.stopPropagation();
      tabs[(i+(event.key==='PageUp'?-1:1)+tabs.length)%tabs.length].click();
      return;
    }
    if(((primary&&event.key.toLowerCase()==='k')||(!primary&&event.key==='F3')||quickKey)&&show(quickKey)){
      event.preventDefault();event.stopPropagation();
    }
  },true);
}
