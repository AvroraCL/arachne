import {capacityPanel} from './capacity-panel.mjs';
import {categories,studio,penPressure,activity} from './studio-runtime.mjs';
import {keymapEditor} from './studio-keymap.mjs';

const hints={
  interface:'同时关闭开始界面和恢复上次工程后，直接使用首选模板新建工程。',
  animation:'用于新开动画编辑器。已有关键帧保持原来的插值。',
  editing:'作为新视口的初始选项。已有布局中单独设置的吸附优先。',
  paths:'桌面版在文件对话框中优先使用指定文件夹。网页版的文件位置由浏览器管理。缓存和临时子目录位于工作台数据目录下，重启生效，留空使用默认位置。',
  preview:'缓存上限只影响材质预览，不限制最终成品。内存、磁盘和线程设置在重启服务后生效。',
  plugins:'请在「窗口 → 插件管理」中管理扩展。工具路径仅用于生成本机配置，不自动启动程序。',
  automation:'仅控制通过工作台连接的 UI 操作。独立运行的本机命令行由操作系统管理。操作记录仅保留在本次会话中。',
  language:'英文覆盖设置、主菜单和工作区入口，未翻译的工具保留中文。',
  saving:'备份保留正式保存前的工程描述，引用本工程素材，不替代独立工程包。历史容量为软上限，至少保留最近 5 步。'
};
const get=id=>document.getElementById(id);
function button(panel,label,fn){
  const el=document.createElement('button');el.type='button';el.textContent=label;
  el.onclick=fn;panel.append(el);return el;
}
function note(panel,text){
  const p=document.createElement('p');p.className='settings-hint';p.textContent=text;panel.append(p);return p;
}
function addField(panel,f){
  const label=document.createElement('label'),name=document.createElement('span');
  name.textContent=f.zh;name.dataset.en=f.en;
  const c=document.createElement(f.choices?'select':'input');
  c.dataset.group='studio';c.dataset.setting=f.id;c.setAttribute('aria-label',f.zh);
  if(f.choices){
    for(const [value,zh,en] of f.choices){
      const o=new Option(zh,value);o.dataset.en=en;c.add(o);
    }
  }else if(typeof f.value==='boolean'){
    c.type='checkbox';label.className='settings-check';
  }else if(f.range){
    c.type='number';c.required=true;[c.min,c.max,c.step=1]=f.range;
  }else if(f.kind==='color')c.type='color';
  else{
    c.type='text';c.maxLength=f.kind==='folder'?64:1024;
    c.placeholder=f.kind==='folder'?'默认（字母、数字、- 或 _）':'本机绝对路径';
    c.spellcheck=false;
    if(f.kind==='folder')c.pattern='[\\p{L}\\p{N}_\\-]*';
  }
  const picker=window.webkit?.messageHandlers?.arachneChoosePath;
  if(f.kind==='path'&&(picker||window.arachneDesktop?.choosePath)){
    const row=document.createElement('span');row.className='studio-path';row.append(c);
    const browse=button(row,'浏览',async()=>{
      browse.disabled=true;
      try{
        const value=await (picker?picker.postMessage(f.id):window.arachneDesktop.choosePath(f.id));
        if(value&&get('settings-dialog').open){c.value=value;c.dispatchEvent(new Event('change',{bubbles:true}));}
      }catch(error){get('settings-error').textContent=error.message;}
      finally{browse.disabled=false;}
    });
    label.append(name,row);
  }else if(c.type==='checkbox')label.append(c,name);else label.append(name,c);
  panel.append(label);
  return c;
}
export function studioSettings(form,changed,recovery){
  const nav=get('settings-dialog').querySelector('nav'),footer=nav.querySelector('.settings-transfer');
  for(const {id,zh,en,fields} of categories){
    const tab=get('settings-tab-'+id)??document.createElement('button');
    tab.type='button';tab.id='settings-tab-'+id;tab.dataset.settingsTab=id;
    tab.setAttribute('role','tab');tab.setAttribute('aria-controls','settings-'+id);
    tab.dataset.en=en;tab.textContent=zh;nav.insertBefore(tab,footer);
    let section=get('settings-'+id);
    if(!section){
      section=document.createElement('section');section.id='settings-'+id;
      section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',tab.id);
      section.dataset.settingsSection=id;section.hidden=true;
      section.append(document.createElement('h2'));form.append(section);
    }
    const title=section.querySelector('h2');title.textContent=zh;title.dataset.en=en;
    if(hints[id])note(section,hints[id]);
    for(const field of fields)if(!field.capacity)addField(section,field);
  }
  const limits=capacityPanel(get('settings-preview'),addField,changed);
  const hint=get('settings-shortcuts').querySelector('p');
  hint.textContent='点击按键后输入组合键，Esc 取消。预设替换当前自定义键位，保存后生效。';
  const keys=keymapEditor(get('settings-shortcuts'),changed);
  const field=k=>form.querySelector('[data-setting="'+k+'"]');
  const pad=document.createElement('div');pad.className='pressure-test';
  pad.innerHTML='<div></div><span>在这里试笔</span>';get('settings-tablet').append(pad);
  function test(e){
    if(!e.buttons)return;
    const p=penPressure(e.pressure,{pressure:field('pressure').value,threshold:+field('threshold').value});
    pad.firstChild.style.width=p*100+'%';pad.lastChild.textContent=Math.round(p*100)+'%';
  }
  pad.onpointerdown=e=>{pad.setPointerCapture(e.pointerId);test(e);};pad.onpointermove=test;
  const cache=note(get('settings-preview'),'');
  async function stats(clear=false){
    try{
      const res=await fetch('/api/texture-cache',clear?{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}:{});
      if(!res.ok)throw Error();
      const {ram,disk}=await res.json(),mb=x=>Math.ceil(x/1048576);
      cache.textContent='预览缓存　内存 '+mb(ram)+' MiB　磁盘 '+mb(disk)+' MiB';
      if(clear)window.dispatchEvent(new Event('texture-cache-change'));
    }catch{cache.textContent='缓存暂不可用';}
  }
  button(get('settings-preview'),'清理贴图缓存',()=>stats(true));
  const logs=note(get('settings-automation'),'');logs.classList.add('studio-log');
  button(get('settings-automation'),'清空操作记录',()=>{activity.length=0;logs.textContent='';});
  const savePanel=get('settings-saving'),recoveryNote=note(savePanel,'');
  const recoveryBar=document.createElement('div'),choices=document.createElement('select');
  recoveryBar.className='studio-row';choices.setAttribute('aria-label','当前工程的可恢复版本');
  recoveryBar.append(choices);savePanel.append(recoveryBar);
  const restore=button(recoveryBar,'恢复为副本',async()=>{
    if(!choices.value)return;
    restore.disabled=true;
    try{
      const result=await recovery(choices.value);
      recoveryNote.textContent='已创建 '+result.name+'，可从文件菜单打开，当前工程保持不变';
    }catch(e){recoveryNote.textContent=e.message;}
    finally{restore.disabled=false;}
  });
  let generation=0;
  async function showRecovery(){
    const check=++generation;
    recoveryBar.hidden=true;choices.replaceChildren();recoveryNote.textContent='';
    try{
      const info=await recovery?.();
      if(check!==generation||!info)return;
      if(info.draft)choices.add(new Option('恢复草稿 '+new Date(info.draft).toLocaleString(),'draft'));
      for(const version of info.versions)choices.add(new Option('保存前 '+new Date(+version.slice(0,13)).toLocaleString(),version));
      recoveryBar.hidden=!choices.length;
      recoveryNote.textContent=choices.length?'可恢复版本（只创建副本）':'当前工程没有额外的恢复版本';
    }catch(e){recoveryNote.textContent=e.message;}
  }
  const config=note(get('settings-plugins'),'');
  button(get('settings-plugins'),'复制外部工具路径配置',async()=>{
    const obj={blender:field('blender').value,cli:field('translator').value,image_editor:field('imageEditor').value};
    try{await navigator.clipboard.writeText(JSON.stringify(obj,null,2));config.textContent='已复制路径，可合并到本机工具配置';}
    catch{config.textContent=JSON.stringify(obj);}
  });
  const profiles=document.createElement('div');profiles.className='studio-row';
  profiles.innerHTML='<select aria-label="工作环境方案"><option value="">套用工作环境…</option><option value="modeling">建模</option><option value="drawing">插画</option><option value="material">涂装</option></select>';
  get('settings-interface').querySelector('h2').after(profiles);
  const profile=profiles.firstChild;
  profile.onchange=()=>{
    if(!profile.value)return;
    const mode=profile.value;
    for(const [id,v] of Object.entries({startupArea:mode,orbitSelection:mode!=='drawing',cursorZoom:true,
      stabilizer:mode==='drawing'?35:0,detailDelay:mode==='material'?500:900,autoDetail:true})){
      const c=field(id);if(c.type==='checkbox')c.checked=v;else c.value=v;
      c.dispatchEvent(new Event('change',{bubbles:true}));
    }
    profile.selectedIndex=0;changed();
  };
  return {keys,limits,show(id){
    if(id==='plugins')void import('./extension-center.mjs').then(m=>m.showExtensionCenter());
    if(id==='saving')void showRecovery();
    if(id==='preview')void stats();
    if(id==='automation')logs.textContent=activity.join('\n')||'暂无操作记录';
  }};
}
