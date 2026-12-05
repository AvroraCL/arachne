import {APP_VERSION} from './app-version.mjs';
import {compositionKey} from './text-input.mjs';
import {shortcutGroups,preferenceDefaults,normalizeSettingsBundle,readSettingsBundle,saveSettingsBundle} from './paint-preferences.mjs';
import {createSearchPicker,searchTerms,filterSearch} from './search-picker.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {setSelectValue,enhanceSelectMenu} from './paint-select.mjs';
import {menuFocusIndex} from './uv-selection-geometry.mjs';

const $=id=>document.getElementById(id);
export function setupPaintSettings({snapshot,apply,canOpen,save=raw=>saveSettingsBundle(localStorage,raw),refresh,historyUsage,storageLabel='设置保存在此浏览器'}){
  document.querySelector('#settings-title+small').textContent='阿拉克涅 · '+APP_VERSION;
  const dialog=$('settings-dialog'),form=$('settings-form'),error=$('settings-error');
  for(const {label,keys,actions} of shortcutGroups){
    const section=$('settings-shortcuts'),title=document.createElement('h3');
    title.textContent=label;section.insertBefore(title,section.querySelector('dl'));
    for(const [id,name] of actions){
      const row=document.createElement('label'),select=document.createElement('select');
      select.dataset.group='bindings';select.dataset.setting=id;
      select.setAttribute('aria-label',label+' · '+name);
      select.replaceChildren(...keys.map(key=>new Option(menuShortcut(key),key)));
      row.append(name,select);section.insertBefore(row,section.querySelector('dl'));
    }
  }
  const controls=[...form.querySelectorAll('[data-setting]')];
  const tabs=[...dialog.querySelectorAll('[data-settings-tab]')];
  const sections=[...dialog.querySelectorAll('[data-settings-section]')];
  const status=$('settings-save-state');
  let draft=null,focusBefore=null,baseline=null,saving=false,opening=false;
  const message=text=>{error.textContent=text;};
  const defaults={...preferenceDefaults,autoSave:{enabled:true,minutes:5}};
  const importTools=$('settings-import-tools'),optIn=importTools.querySelector('input');
  let legacyTools=null,lastTab='interface';
  let usageRequest;
  function showUsage(){
    if(usageRequest)return;
    const output=$('settings-history-usage');
    const request=usageRequest=Promise.resolve().then(historyUsage);
    request.then(result=>{
      if(request!==usageRequest||!result)return;
      const bytes=result.bytes,unit=bytes<1024?'B':bytes<1048576?'KiB':'MiB';
      output.textContent='当前工程的历史快照占用 '+(unit==='B'?bytes:(bytes/(unit==='KiB'?1024:1048576)).toFixed(1))+' '+unit;
    }).catch(()=>{if(request===usageRequest)output.textContent='暂时无法读取历史快照大小';});
  }
  try{lastTab=localStorage.getItem('arachne-settings-category')||lastTab;}catch{}
  if(!tabs.some(tab=>tab.dataset.settingsTab===lastTab))lastTab='interface';
  const minutes=form.querySelector('[data-setting=minutes]');
  minutes.replaceChildren(...Array.from(document.querySelectorAll('[data-autosave-minutes]'),item=>
    new Option(item.textContent,item.dataset.autosaveMinutes)));
  const group=(prefs,control)=>control.dataset.group==='preferences'?prefs:prefs[control.dataset.group];
  function showTab(id){
    lastTab=id;try{localStorage.setItem('arachne-settings-category',id);}catch{}
    for(const tab of tabs){const active=tab.dataset.settingsTab===id;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;}
    for(const section of sections)section.hidden=section.dataset.settingsSection!==id;
    if(id==='saving')showUsage();
  }
  for(const tab of tabs){
    tab.onclick=()=>showTab(tab.dataset.settingsTab);
    tab.onkeydown=event=>{
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      const next=menuFocusIndex(tabs.length,tabs.indexOf(tab),event.key,true);
      event.preventDefault();showTab(tabs[next].dataset.settingsTab);tabs[next].focus();
    };
  }
  function updateReadouts(){
    for(const control of controls){
      const output=control.parentElement.querySelector('output');
      if(output)output.textContent=control.dataset.setting==='detailDelay'?(Number(control.value)/1000).toFixed(1)+' 秒':
        control.dataset.setting==='uvRadius'?control.value+' px':Number(control.value).toFixed(control.step==='1'?0:2);
    }
    $('settings-detail-delay').disabled=!$('settings-auto-detail').checked;
    minutes.disabled=!form.querySelector('[data-setting=enabled]').checked;
  }
  function writeControl(control,value){
    if(control.type==='checkbox')control.checked=value;
    else if(control.tagName==='SELECT')setSelectValue(control,String(value));
    else control.value=value;
  }
  function populate(bundle){
    draft=structuredClone({version:2,preferences:bundle.preferences});
    draft.preferences.autoSave??={...defaults.autoSave};
    for(const control of controls){
      writeControl(control,group(draft.preferences,control)[control.dataset.setting]);
    }
    updateReadouts();
  }
  function collect(){
    const next=structuredClone(draft);
    for(const control of controls)group(next.preferences,control)[control.dataset.setting]=
      control.type==='checkbox'?control.checked:(control===minutes||['range','number'].includes(control.type))?Number(control.value):control.value;
    return normalizeSettingsBundle(next);
  }
  function changed(){
    updateReadouts();
    if(form.matches(':invalid')){status.textContent='设置值超出范围或未填写';return;}
    try{
      status.textContent=JSON.stringify(collect())===JSON.stringify(baseline)?storageLabel:'有未保存的更改';message('');
    }catch(issue){status.textContent='请调整冲突的设置';message(issue.message);}
  }
  for(const control of controls)for(const type of ['input','change'])control.addEventListener(type,changed);
  form.addEventListener('invalid',event=>{
    const section=event.target.closest('[data-settings-section]');
    if(section)showTab(section.dataset.settingsSection);
  },true);
  async function open(){
    if(opening||!canOpen()||document.querySelector('dialog[open]'))return;
    opening=true;clearSearch();legacyTools=null;optIn.checked=false;importTools.hidden=true;
    usageRequest=null;$('settings-history-usage').textContent='';
    let issue='';
    try{
      if(refresh){
        const latest=await refresh();
        if(latest&&JSON.stringify(latest)!==JSON.stringify(snapshot()))apply(latest);
      }
    }catch(error){issue=error.message;}
    finally{opening=false;}
    if(!canOpen()||document.querySelector('dialog[open]'))return;
    focusBefore=document.activeElement;
    document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);
    baseline=snapshot();populate(baseline);status.textContent=storageLabel;message(issue);showTab(lastTab);
    dialog.showModal();tabs.find(tab=>tab.dataset.settingsTab===lastTab).focus();
  }
  const close=()=>{if(!saving)dialog.close();};
  $('open-settings').onclick=open;$('close-settings').onclick=close;$('cancel-settings').onclick=close;
  dialog.addEventListener('close',()=>{message('');if(focusBefore?.isConnected)focusBefore.focus({preventScroll:true});});
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();else message('');});
  document.addEventListener('keydown',event=>{
    if(!compositionKey(event)&&(event.metaKey||event.ctrlKey)&&event.key===','){
      event.preventDefault();event.stopImmediatePropagation();void open();
    }
  },true);
  form.onsubmit=async event=>{
    event.preventDefault();
    if(saving)return;
    const commit=$('save-settings'),cancel=$('cancel-settings'),closeButton=$('close-settings'),reset=$('reset-settings');
    const draftControls=dialog.querySelector('.settings-body');
    saving=commit.disabled=cancel.disabled=closeButton.disabled=reset.disabled=draftControls.inert=true;
    try{const bundle=await save(collect());apply(bundle,optIn.checked?legacyTools:null);dialog.close();}
    catch(error){message(error.message);}
    finally{saving=commit.disabled=cancel.disabled=closeButton.disabled=reset.disabled=draftControls.inert=false;}
  };
  $('reset-settings').onclick=()=>{
    populate({version:2,preferences:defaults});optIn.checked=false;
    status.textContent='默认值已载入，保存后生效';message('');
  };
  $('export-settings').onclick=()=>{
    try{
      const bundle=collect(),url=URL.createObjectURL(new Blob([JSON.stringify(bundle,null,2)+'\n'],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='arachne-settings.json';document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);message('');
    }catch(e){message(e.message);}
  };
  $('import-settings').onclick=()=>$('settings-file').click();
  $('settings-file').onchange=async()=>{
    const file=$('settings-file').files?.[0];$('settings-file').value='';if(!file)return;
    try{
      if(file.size>32768)throw Error('设置文件不能超过 32 KiB');
      const bundle=readSettingsBundle(JSON.parse(await file.text()));if(!dialog.open)return;
      legacyTools=bundle.version===1?bundle:null;importTools.hidden=!legacyTools;optIn.checked=false;
      populate({preferences:{...bundle.preferences,autoSave:bundle.preferences.autoSave??baseline.preferences.autoSave}});
      status.textContent='设置已导入，保存后生效';message('');
    }catch(e){if(dialog.open)message(e instanceof SyntaxError?'设置文件不是有效的 JSON':e.message);}
  };
  const shortcuts=[...form.querySelectorAll('.settings-shortcuts dt')];
  for(const name of shortcuts){
    const value=name.nextElementSibling;
    value.textContent=value.textContent.split(' / ').map(part=>part.startsWith('Mod+')?menuShortcut(part):part).join(' / ');
    name.tabIndex=-1;
  }
  const synonyms={historyLimit:'撤销 重做 undo history',enabled:'草稿 恢复 自动保存 autosave',minutes:'定时 分钟 自动保存',
    autoDetail:'4K 高清 预览',detailDelay:'停笔 延迟 4K',laptopViews:'数字键 视角 笔记本',invertZoom:'鼠标 滚轮'};
  const entries=[...controls.map(el=>({el,title:el.getAttribute('aria-label')||el.labels[0].textContent.trim(),
    aliases:synonyms[el.dataset.setting]||''})),...shortcuts.map(el=>({el,title:el.textContent,aliases:el.nextElementSibling.textContent}))];
  const search=$('settings-search'),results=$('settings-results'),notice=$('settings-search-message');
  function clearSearch(){search.value='';results.replaceChildren();results.hidden=true;notice.textContent='';search.setAttribute('aria-expanded','false');search.removeAttribute('aria-activedescendant');}
  const picker=createSearchPicker({input:search,list:results,message:notice,onSelect:index=>{
    const el=entries[index].el;
    clearSearch();showTab(el.closest('section').dataset.settingsSection);
    const target=el.disabled?el.closest('label'):el.closest('.custom-select')?.querySelector('button')||el;
    if(target.tagName==='LABEL')target.tabIndex=-1;
    target.focus();target.scrollIntoView({block:'nearest'});
  }});
  search.oninput=()=>{
    const terms=searchTerms(search.value);
    if(!terms.length){clearSearch();return;}
    const matches=filterSearch(entries,terms,entry=>[entry.title,entry.aliases,entry.el.dataset.group==='bindings'?entry.el.value:'',
      entry.el.closest('section').querySelector('h2').textContent].join(' '));
    picker.setItems(matches.map(entry=>({value:String(entries.indexOf(entry)),content:[document.createTextNode(entry.title+' · '+(entry.el.matches('dt')?entry.aliases:entry.el.closest('section').querySelector('h2').textContent))]})),'没有匹配的设置');
  };
  dialog.addEventListener('keydown',event=>{
    if(compositionKey(event))return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();search.focus();search.select();}
    else if(event.key==='Escape'&&search.value){event.preventDefault();event.stopPropagation();clearSearch();search.focus();}
  });
  for(const control of controls){
    const label=control.closest('label'),row=document.createElement('div'),reset=document.createElement('button');
    row.className='settings-field';label.before(row);row.append(label,reset);
    reset.type='button';reset.className='settings-reset-field';reset.textContent='↺';
    reset.title='恢复默认 · '+entries.find(entry=>entry.el===control).title;
    reset.setAttribute('aria-label',reset.title);
    reset.onclick=()=>{writeControl(control,group(defaults,control)[control.dataset.setting]);changed();};
  }
  for(const select of form.querySelectorAll('select'))enhanceSelectMenu(select);
  return {open};
}
