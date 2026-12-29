import {actionHints} from './action-hints.mjs';
import {monitorTextures} from './texture-resources.mjs';
import {keyCommands} from './studio-runtime.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {editorNames} from './workspace-state.mjs';
import {APP_VERSION} from './app-version.mjs';
import {createContextActions,panelSummary} from './area-chrome.mjs';
import {activeRenderBookmark} from './paint-delivery-options.mjs';

const fields={hints:'操作提示',project:'工程名称',selection:'选择统计',triangles:'三角面数',resources:'贴图资源占用',version:'版本号'};
const storageKey='arachne-status-hidden-v1';
const mouse={左键:'left',中键:'middle',右键:'right',滚轮:'wheel'};
const navigation=[['中键','旋转'],['Shift+中键','平移'],['滚轮','缩放']];
const pan=[['中键','平移'],['滚轮','缩放']];
const layerHints=[['左键','选择图层'],['拖动','调整顺序'],['右键','图层菜单']];
const hints={
  composite:[['空格','播放 / 暂停'],['← →','逐帧'],['Home','回到开头']],
  sequence:[['左键','定位帧'],['滚轮','缩放'],['I','插入关键帧'],['空格','播放 / 暂停']],
  timeline:[['左键','选择'],['拖动','框选 / 移帧'],['Shift','加选'],['Ctrl/Cmd','减选'],...pan],
  motion:[['I','插入关键帧'],['空格','播放 / 暂停']],
  uv:[['左键','选择'],['Shift+左键','加选'],['右键','UV 菜单'],...pan],
  shader:[['左键','选择节点'],['拖动','移动 / 连线'],['右键','节点菜单'],...pan],
  scene:[['左键','选择'],['Shift+左键','连续选择'],['右键','上下文菜单'],['F2','重命名']],
  renderResult:pan,
  layers:layerHints,imageLayers:layerHints,
  textureSets:[['左键','切换纹理集']],
  library:[['左键','选择资源'],['滚轮','浏览']],
  console:[['左键','编辑命令'],['滚轮','浏览日志']],
};
export function contextHints(editor,tool,action){
  if(action==='numeric')return [['拖动','调节'],['Shift','精调'],['Ctrl','吸附'],['双击','输入算式'],['右键','参数菜单'],['Esc','取消']];
  if(editor==='uv'&&['uvTransform','uvInputError','uvOutOfBounds'].includes(action))return actionHints(action);
  if(['adjust','transform','transformError','modal','knife','sample','box','sculpt'].includes(action))return actionHints(action);
  if(editor==='image'&&tool==='读取边界…')return [['Esc','取消等待']];
  if(editor==='image'&&['临时抓手','抓手'].includes(tool))return [['拖动','平移'],['滚轮','缩放']];
  if(editor==='image'&&['自由变换','变换选区边界'].includes(tool))return [['拖动','移动'],['Enter','应用'],['Esc','取消']];
  if(editor==='image'&&tool==='移动图层')return [['左键','选层'],['右键','选择重叠图层'],['Alt+拖动','复制'],['Ctrl+T','自由变换'],...pan];
  if(editor==='texturePaint'||editor==='image'&&['画笔','橡皮擦','蒙版画笔','蒙版橡皮擦'].includes(tool)){
    if(editor==='texturePaint'&&!['paint','mask'].includes(tool))return [...actionHints(tool),...pan];
    return [['左键',tool==='mask'?'绘制蒙版':'绘制'],['右键','快捷笔刷'],['Ctrl+右键','调节笔刷'],...pan];
  }
  if(editor==='viewport'){
    if(action?.startsWith('mesh'))return actionHints(action);
    if(tool==='paint'||tool==='mask')return [['左键',tool==='mask'?'绘制蒙版':'绘制'],['右键','快捷笔刷'],['中键','旋转'],['Shift+右键','旋转环境光'],['Ctrl+右键','调节笔刷']];
    const label={object:'选择物体',edit:'选择元素',cursor:'放置游标',measure:'测量',annotate:'标注',
      translate:'移动',rotate:'旋转',scale:'缩放',fill:'填充',place:'放置贴花'};
    if(tool==='view')return [...navigation,['Shift+右键','旋转环境光']];
    return [['左键',label[tool]||'选择'],...navigation,['右键','上下文菜单']];
  }
  if(editor==='image')return [['左键',tool||'当前工具'],['空格+左键','平移'],['滚轮','缩放']];
  return hints[editor]||[['左键','编辑'],['滚轮','滚动']];
}

function hint(key,label){
  const row=document.createElement('span'),keys=key.split('+'),button=mouse[keys.at(-1)];
  if(button)keys.pop();
  if(keys.length){
    const k=document.createElement('kbd');k.textContent=keys.join('+');row.append(k);
  }
  if(button){
    const icon=document.createElement('i');
    icon.className='status-mouse '+button;icon.setAttribute('aria-hidden','true');row.append(icon);
  }
  row.append(label);row.setAttribute('aria-label',key+' '+label);
  return row;
}

export function extraObjectCount(paint){
  if(!paint)return 0;
  const shots=paint.renderBookmarks||[],camera=paint.renderCamera;
  const separate=camera&&!activeRenderBookmark(paint);
  const lights=paint.renderLighting?.preset==='custom'?paint.renderLighting.lights:[];
  return shots.length+Number(!!separate)+lights.length;
}

export function selectionText(scene,extraCount,extra){
  if(!scene)return '';
  if(scene.mode==='edit'&&!extra){
    const label=scene.elements?.length>1
      ?['vertex','edge','face'].filter(kind=>scene.elements.includes(kind)).map(kind=>({vertex:'点',edge:'边',face:'面'})[kind]).join('/')
      :({vertex:'顶点',edge:'边',face:'面'}[scene.element]||'元素');
    return label+' 已选 '+scene.elementCount;
  }
  const count=scene.sceneItems.length+extraCount;
  const selected=scene.selectedIds.length+Number(!!extra);
  return '物体 '+selected+' / '+count;
}

export function setupWorkbenchStatus(workspace,project,preferences){
  const bar=document.querySelector('.workbench-status');
  const nodes=Object.fromEntries(Object.keys(fields).map(key=>[key,bar.querySelector('[data-stat="'+key+'"]')]));
  const menu=createContextActions('状态栏',error=>bar.querySelector('#status').textContent=error.message);
  const hidden=new Set();
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey));
    if(Array.isArray(saved))for(const k of saved)if(Object.hasOwn(fields,k))hidden.add(k);
  }catch{}
  function visibility(){
    for(const [key,node] of Object.entries(nodes))node.hidden=hidden.has(key);
  }
  visibility();
  bar.addEventListener('contextmenu',event=>{
    if(event.target.closest('#status,#cli-material-notice'))return;
    event.preventDefault();
    menu.open(event,'状态栏显示',Object.entries(fields).map(([key,label])=>({
      label,icon:hidden.has(key)?null:'snapCheck',
      run(){
        if(hidden.has(key))hidden.delete(key);else hidden.add(key);
        visibility();
        try{localStorage.setItem(storageKey,JSON.stringify([...hidden]));}catch{}
      }
    })));
  });
  const set=(key,text)=>{if(nodes[key].textContent!==text)nodes[key].textContent=text;};
  set('version','v'+APP_VERSION);
  monitorTextures(nodes.resources);
  let extras=0,triangles;
  function stats({kind}){
    if(kind!=='scene'&&kind!=='sceneElement'&&kind!=='project')return;
    const doc=project.document,scene=doc&&project.scene?.projectId===doc.id?project.scene:null;
    if(kind==='project'){
      set('project',doc?.name||'');
      extras=extraObjectCount(doc?.paint);
    }
    set('selection',selectionText(scene,extras,project.sceneElement));
    if(triangles!==scene?.triangleCount){
      triangles=scene?.triangleCount;
      set('triangles',triangles?'三角面 '+triangles.toLocaleString('zh-CN'):'');
    }
  }
  project.subscribe(stats);
  stats({kind:'project'});

  let current,last,onPanel=false,onNumber=false;
  const help=document.createElement('button'),sheet=document.createElement('div');
  help.type='button';help.className='status-help';help.textContent='?';help.title='当前操作帮助 (F1)';
  help.setAttribute('aria-label','当前操作帮助');help.setAttribute('aria-expanded','false');
  sheet.className='shortcut-sheet';sheet.popover='auto';sheet.setAttribute('role','region');
  sheet.setAttribute('aria-label','当前操作帮助');
  bar.prepend(help);document.body.append(sheet);
  sheet.ontoggle=()=>help.setAttribute('aria-expanded',String(sheet.matches(':popover-open')));
  function toggleHelp(){
    if(sheet.matches(':popover-open')){sheet.hidePopover();return;}
    const area=document.querySelector('[data-area-mode][aria-pressed=true]'),p=preferences();
    const editor=current?.dataset.editor,tool=current?.dataset.statusTool;
    const title=document.createElement('strong');
    title.textContent=[editorNames[editor]||area?.textContent,tool==='mask'?'蒙版':tool==='paint'?'画笔':''].filter(Boolean).join(' / ');
    sheet.replaceChildren(title);
    const add=(key,label)=>sheet.append(hint(key,label));
    const keys=keyCommands.filter(([group])=>group===area?.dataset.areaMode||group==='global');
    const binding=([group,id,,,key])=>menuShortcut(p.keymap?.[group+'.'+id]??p.bindings[id]??key);
    const remap=key=>key.split('/').map(part=>{
      const action=keys.find(entry=>entry[4]===part.trim());
      return action?binding(action):part;
    }).join(' / ');
    const shown=new Set();
    for(const [key,label] of activeHints()){
      add(remap(key),label);shown.add(key);
    }
    for(const group of [area?.dataset.areaMode,'global']){
      const section=document.createElement('strong');
      section.textContent=group==='global'?'全局快捷键':area.textContent+'快捷键';sheet.append(section);
      for(const entry of keys)if(entry[0]===group&&!shown.has(entry[4]))add(binding(entry),entry[2]);
    }
    sheet.showPopover();sheet.scrollTop=0;
  }
  help.popoverTargetElement=sheet;
  help.onclick=e=>{e.preventDefault();toggleHelp();};
  document.addEventListener('keydown',event=>{
    if(event.key!=='F1'||event.defaultPrevented||event.isComposing||event.repeat||event.altKey||event.ctrlKey||event.shiftKey||event.metaKey||
      event.target.closest?.('input,textarea,select,[contenteditable=true],[role=textbox]')||document.querySelector('dialog[open],:popover-open:not(.shortcut-sheet,.paint-tooltip)'))return;
    event.preventDefault();toggleHelp();
  });
  const panelHints=()=>[['左键','展开 / 折叠'],['拖动','连续开合'],[/Mac/.test(navigator.platform)?'⌘+左键':'Ctrl+左键','单独展开'],['Shift+左键','同组展开 / 折叠']];
  function activeHints(){
    const editor=current?.dataset.editor,tool=current?.dataset.statusTool;
    const action=onNumber?'numeric':current?.dataset.statusAction;
    return onPanel?panelHints():editor?contextHints(editor,tool,action):[];
  }
  function refresh(){
    const editor=current?.dataset.editor,tool=current?.dataset.statusTool;
    const large=!!current?.closest('[data-maximized]');
    const action=onNumber?'numeric':current?.dataset.statusAction;
    const key=[editor,tool,action,large,onPanel].join('/');
    if(key===last)return;
    last=key;
    const items=activeHints();
    const labels=items.map(([k,v])=>hint(k,v));
    if(!action?.startsWith('mesh'))labels.push(hint('Ctrl+空格',large?'还原区域':'最大化区域'));
    nodes.hints.replaceChildren(...labels);
  }
  const observer=new MutationObserver(refresh);
  function show(area,panel=false,numeric=false){
    onPanel=panel;onNumber=numeric;
    if(area!==current){
      observer.disconnect();current=area;
      if(area)observer.observe(area,{attributes:true,attributeFilter:['data-status-tool','data-status-action']});
    }
    refresh();
  }
  function follow(event){
    const area=event.target.closest('.editor-area');
    const panel=!!event.target.closest(panelSummary);
    const numeric=!!event.target.closest('.workspace-range-field,.studio-scrub-label');
    if(area&&(area!==current||panel!==onPanel||numeric!==onNumber))show(area,panel,numeric);
  }
  workspace.addEventListener('pointerover',follow,true);
  workspace.addEventListener('focusin',follow,true);
  return ()=>show(workspace.querySelector('.editor-area[data-active-area]'));
}
