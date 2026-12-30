import {capacityPanel} from './capacity-panel.mjs';
import {resolveBudget,onResourceBudgetChange} from './resource-budget.mjs';
import {categories,studio,penPressure,activity} from './studio-runtime.mjs';
import {keymapEditor} from './studio-keymap.mjs';

const hints={
  interface:'同时关闭开始界面和恢复上次工程后，直接使用首选模板新建工程。',
  animation:'用于新开动画编辑器。已有关键帧保持原来的插值。',
  editing:'作为新视口的初始选项。已有布局中单独设置的吸附优先。',
  paths:'桌面版在文件对话框中优先使用指定文件夹。网页版的文件位置由浏览器管理。缓存和临时子目录位于工作台数据目录下，重启生效，留空使用默认位置。',
  preview:'预算按需使用。显存按系统允许的额度计算，内存紧张时自动缩减缓存。磁盘缓存独立设置，0 为关闭。烘焙线程修改后需重启服务。',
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
  const backend=field('gpuBackend');
  const backendNote=document.createElement('p');
  backendNote.className='settings-hint';
  backendNote.textContent='保存并重启后生效。控制材质滤镜计算和桌面端 Vulkan 优先选项。设备不支持时使用 CPU 合成，浏览器视口由系统管理。';
  backendNote.dataset.en='Restart to apply. Controls material filters and desktop Vulkan preference. Unsupported devices use CPU compositing. Browser graphics are managed by the system.';
  backend.closest('label').after(backendNote);
  const updateBudget=budgetReadout(field);
  onResourceBudgetChange(()=>{
    if(get('settings-dialog').open&&!get('settings-preview').hidden)updateBudget();
  });
  const pad=document.createElement('div');pad.className='pressure-test';
  pad.innerHTML='<div></div><span>在这里试笔</span>';get('settings-tablet').append(pad);
  function test(e){
    if(!e.buttons)return;
    const p=penPressure(e.pressure,{pressure:field('pressure').value,threshold:+field('threshold').value});
    pad.firstChild.style.width=p*100+'%';pad.lastChild.textContent=Math.round(p*100)+'%';
  }
  pad.onpointerdown=e=>{pad.setPointerCapture(e.pointerId);test(e);};pad.onpointermove=test;
  const storage=storagePanel(field('diskMiB').closest('label'));
  const logs=note(get('settings-automation'),'');logs.classList.add('studio-log');
  button(get('settings-automation'),'清空操作记录',()=>{activity.length=0;logs.textContent='';});
  const savePanel=get('settings-saving'),recoveryNote=note(savePanel,'');
  const recoveryBar=document.createElement('div'),choices=document.createElement('select');
  recoveryBar.className='studio-row';choices.setAttribute('aria-label','当前工程的可恢复版本');
  recoveryBar.append(choices);savePanel.append(recoveryBar);
  const tr=(zh,en)=>studio.locale==='en'?en:zh;
  let generation=0,report=null;
  const inspect=button(recoveryBar,'检查模型',()=>submitRecovery(true));
  const restore=button(recoveryBar,'恢复为副本',()=>submitRecovery(false));
  recoveryNote.setAttribute('role','status');
  function recoveryBusy(busy){
    inspect.disabled=choices.disabled=busy;
    restore.disabled=busy||!choices.value||(choices.value==='current'&&!report?.proof)||Boolean(report?.broken&&!report.proof);
  }
  function resetReport(){
    report=null;
    recoveryBusy(false);
    recoveryNote.textContent=choices.value==='current'?tr('检查模型文件。找到缺失文件后，可恢复为独立副本。','Check model files. When missing files are found, recover an independent copy.'):
      tr('恢复只创建副本，原工程保持不变。','Recovery creates a copy and leaves the original untouched.');
  }
  choices.onchange=resetReport;
  function describeCheck({broken,found,total,proof,examples}){
    if(!broken)return tr('模型完整，已核对 '+total+' 个文件。','Model verified. Checked '+total+' files.');
    const files=examples.map(name=>name.replace(/^history\/([0-9a-f]{8})[0-9a-f]+\//,tr('历史 ','History ')+'$1/')).join(', ');
    const issue=tr(broken+' 个文件异常',broken+' missing or changed '+(broken===1?'file':'files'));
    return issue+' ('+files+(examples.length<broken?'…':'')+') '+(proof?
      tr('已找到全部匹配文件，可恢复为副本。','All files matched. Recover an independent copy.'):
      tr('仅找到 '+found+' 项，请打开完好的 .arcd 工程包，再回到此工程检查。','Matched '+found+'. Open an intact .arcd archive, then check this project again.'));
  }
  async function submitRecovery(checkModel){
    if(!choices.value||choices.disabled)return;
    const check=++generation;
    const options=checkModel?{checkModel}:report?{revision:report.revision,repair:report.proof??undefined}:undefined;
    recoveryBusy(true);
    recoveryNote.textContent=checkModel?tr('正在核对本机模型及历史投影…','Checking local models and projection history…'):
      tr('正在创建恢复副本…','Creating a recovery copy…');
    try{
      const result=await recovery(choices.value,options);
      if(check!==generation)return;
      report=checkModel?result:null;
      recoveryNote.textContent=checkModel?describeCheck(result):
        tr('已创建 '+result.name+'，可从文件菜单打开，当前工程保持不变','Created '+result.name+'. Open it from File. The original is unchanged.');
    }catch(e){
      if(check===generation){report=null;recoveryNote.textContent=e.message;}
    }finally{if(check===generation)recoveryBusy(false);}
  }
  async function showRecovery(preferCurrent){
    const check=++generation;
    recoveryBar.hidden=true;choices.replaceChildren();recoveryNote.textContent='';
    try{
      const info=await recovery?.();
      if(check!==generation||!info)return;
      const add=(label,key)=>choices.add(new Option(label+new Date(+key.slice(0,13)).toLocaleString(),key));
      const current=()=>choices.add(new Option(tr('当前工程','Current project'),'current'));
      if(preferCurrent)current();
      for(const key of info.edits??[])if(key.endsWith('.pending'))add(tr('异常退出前 ','Before interruption '),key);
      if(info.draft)choices.add(new Option(tr('恢复草稿 ','Draft ')+new Date(info.draft).toLocaleString(),'draft'));
      for(const key of info.edits??[])if(key.endsWith('.saved'))add(tr('编辑备份 ','Edit backup '),key);
      for(const version of info.versions)add(tr('保存前 ','Before save '),version);
      if(!info.draft&&!preferCurrent)current();
      recoveryBar.hidden=false;
      resetReport();
      if(preferCurrent&&savePanel.closest('dialog')?.open&&!savePanel.hidden)inspect.focus();
    }catch(e){if(check===generation)recoveryNote.textContent=e.message;}
  }
  const config=note(get('settings-plugins'),'');
  button(get('settings-plugins'),'复制外部工具路径配置',async()=>{
    const obj={blender:field('blender').value,cli:field('translator').value,image_editor:field('imageEditor').value};
    try{await navigator.clipboard.writeText(JSON.stringify(obj,null,2));config.textContent='已复制路径，可合并到本机工具配置';}
    catch{config.textContent=JSON.stringify(obj);}
  });
  const profiles=document.createElement('div');profiles.className='studio-row';
  profiles.innerHTML='<select aria-label="工作环境方案"><option value="">套用工作环境</option><option value="modeling">建模</option><option value="drawing">插画</option><option value="material">涂装</option></select>';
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
  return {keys,limits,updateBudget,show(id,preferCurrent){
    if(id==='plugins')void import('./extension-center.mjs').then(m=>m.showExtensionCenter());
    if(id==='saving')void showRecovery(preferCurrent);
    if(id==='preview'){updateBudget();void storage.refresh();}
    if(id==='automation')logs.textContent=activity.join('\n')||'暂无操作记录';
  }};
}

function budgetReadout(field){
  const mode=field('budgetMode');
  const hardware=document.createElement('p');
  hardware.className='settings-hint budget-device';
  mode.closest('label').after(hardware);
  const pairs=[['gpuPercent','gpuMiB'],['tracePercent','traceMiB'],['ramPercent','ramMiB'],['threadPercent','threads']];
  const rows=pairs.map(([ratio,limit])=>{
    const input=field(ratio),fixed=field(limit),value=document.createElement('span');
    value.className='budget-value';
    input.closest('label').append(value);
    return {input,fixed,value,limit};
  });
  return ()=>{
    const auto=mode.value==='percent',english=studio.locale==='en';
    const options={budgetMode:mode.value};
    for(const {input,fixed} of rows){
      input.closest('.settings-field').hidden=!auto;
      fixed.closest('.settings-field').hidden=auto;
      for(const el of [input,fixed]){
        const hidden=el===input?!auto:auto;
        if(hidden&&!el.validity.valid)el.value=studio[el.dataset.setting];
        el.disabled=hidden;
        options[el.dataset.setting]=Number(el.value);
      }
    }
    const result=resolveBudget(options),d=result.device;
    const gpu=result.unified?(english?'Shared graphics':'共享显存'):d.name||'GPU';
    const pool=result.unified?result.poolMiB:Math.min(result.poolMiB,d.budget||Infinity);
    hardware.textContent=[
      pool?gpu+' · '+pool+' MiB':(english?'GPU capacity unknown':'显存未识别')+
        (auto?(english?' · default limits':' · 使用默认预算'):''),
      d.ram&&'RAM '+d.ram+' MiB',d.cores&&d.cores+(english?' logical CPUs':' 个逻辑处理器')
    ].filter(Boolean).join('　');
    for(const {value,limit,fixed} of rows){
      value.textContent=limit==='threads'?result.threads+(english?' threads':' 线程'):
        limit==='traceMiB'&&!result[limit]?(english?'Auto':'自动'):result[limit]+' MiB';
      if(result[limit]===Number(fixed.max))value.textContent+=english?' max':' 上限';
    }
  };
}

function storagePanel(anchor){
  const tr=(zh,en)=>studio.locale==='en'?en:zh;
  const panel=document.createElement('details');
  panel.className='storage-panel';
  const title=document.createElement('summary'),rows=document.createElement('dl');
  const name=document.createElement('span'),total=document.createElement('span');
  name.textContent=tr('存储管理','Storage');title.append(name,total);
  panel.append(title,rows);anchor.after(panel);
  const hint=note(panel,tr('发现闲置资源 24 小时后，启动时复核。保留工程、草稿、备份和历史引用。','Rechecked at startup after 24 hours. Projects, drafts, backups and history are protected.'));
  const bar=document.createElement('div');bar.className='studio-row';panel.append(bar);
  const status=note(panel,'');status.setAttribute('role','status');
  const format=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':
    n<1073741824?(n/1048576).toFixed(1)+' MiB':(n/1073741824).toFixed(2)+' GiB';
  const refreshButton=button(bar,tr('重新统计','Refresh'),()=>refresh());
  const clear=button(bar,tr('清理贴图缓存','Clear preview cache'),()=>refresh('clear'));
  const schedule=button(bar,tr('下次启动回收','Reclaim on startup'),async()=>{
    if(window.confirm(tr('下次启动时提前复核并永久回收仍无引用的模型和贴图？','Permanently remove the unreferenced models and textures after rechecking on next startup?')))await refresh('schedule');
  });
  let busy=false;
  async function refresh(action){
    if(busy)return;
    busy=true;
    refreshButton.disabled=clear.disabled=schedule.disabled=true;
    status.textContent=tr('正在统计…','Scanning…');
    try{
      const request=async(url,body)=>{
        const res=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json','X-Arachne-Panel':'storage'},body:JSON.stringify(body)}:{cache:'no-store'});
        const result=await res.json();
        if(!res.ok)throw Error(result.error);
        return result;
      };
      const {ram,disk}=await request('/api/texture-cache',action==='clear'?{}:null);
      clear.disabled=!(ram+disk);
      if(action==='clear')window.dispatchEvent(new CustomEvent('texture-cache-change',{detail:{cleared:true}}));
      total.textContent=tr('磁盘缓存 ','Disk cache ')+format(disk);
      if(!panel.open&&!action){status.textContent='';return;}
      const data=await request('/api/storage',action==='schedule'?{action}:null);
      rows.replaceChildren();
      function row(zh,en,value){
        const term=document.createElement('dt'),amount=document.createElement('dd');
        term.textContent=tr(zh,en);amount.textContent=format(value);rows.append(term,amount);
      }
      row('预览内存','Preview RAM',ram);row('磁盘缓存','Disk cache',disk);
      if(!data.blocked){
        row('工程与任务','Projects and jobs',data.projects);
        row('历史与备份','History and backups',data.history);
        row('工程素材','Project assets',data.assets);row('模型文件','Models',data.models);
        row('会话临时文件','Session files',data.temporary);
        row('其中待回收资源','Unreferenced',data.reclaimable);
        schedule.disabled=!data.count||data.scheduled===data.reclaimable;
      }
      hint.hidden=data.blocked;
      status.textContent=data.blocked?tr('工程记录不完整或正在写入，已暂停资源回收。','Files busy or incomplete. Reclamation paused.'):
        action==='clear'?(disk?tr('部分缓存正被占用。','Some files are busy.'):tr('贴图缓存已清理。','Preview cache cleared.')):
        data.scheduled?tr('下次启动将复核 ','Scheduled for next startup: ')+format(data.scheduled):'';
    }catch(e){status.textContent=e.message||tr('暂时无法读取存储','Storage unavailable');}
    finally{busy=false;refreshButton.disabled=false;}
  }
  panel.ontoggle=()=>{
    if(panel.open){
      panel.scrollIntoView({block:'nearest'});
      void refresh();
    }
  };
  return {refresh};
}
