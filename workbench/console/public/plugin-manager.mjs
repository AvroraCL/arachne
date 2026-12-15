import {manage,observe,refresh} from './plugin-client.mjs';
import {mountCommands} from './plugin-commands.mjs';
import {notify,pluginLabel} from './plugin-buttons.mjs';

const trigger=document.querySelector('#open-plugins');
mountCommands(trigger);
const dialog=document.createElement('dialog');
dialog.id='plugin-manager';
dialog.className='workbench-picker';
dialog.setAttribute('aria-labelledby','plugin-title');
dialog.innerHTML='<header><h2 id="plugin-title">插件管理</h2>'+
  '<button type="button" data-install>安装 ZIP</button><input type="file" hidden accept=".zip,application/zip"></header>'+
  '<section aria-label="已安装的插件"></section>'+
  '<footer><button type="button" data-close>关闭</button></footer>';
const find=q=>dialog.querySelector(q);
const list=find('section'),file=find('input'),install=find('[data-install]');
const rows=new Map();
let stop;

async function change(action,plugin){
  if(dialog.hasAttribute('aria-busy'))return;
  dialog.setAttribute('aria-busy','true');
  try{
    if(action==='install'&&plugin.size>1024*1024)return notify('请选择不超过 1 MiB 的 ZIP');
    if(plugin.kind==='aep'){
      const {toggleAep}=await import('./extension-center.mjs');
      await toggleAep(plugin,action);
      await refresh();
    }else await manage(action,plugin);
  }catch{
    notify(action==='install'?'插件安装失败':'插件状态更新失败');
  }finally{dialog.removeAttribute('aria-busy');}
}

// Keep the focused toggle in place through both the mutation and the refresh.
function render({plugins}){
  const ids=new Set(plugins.map(p=>p.id));
  for(const [id,row] of rows){
    if(ids.has(id))continue;
    row.remove();rows.delete(id);
  }
  for(const plugin of plugins){
    let row=rows.get(plugin.id);
    if(!row){
      row=document.createElement('article');
      row.dataset.pluginId=plugin.id;
      row.innerHTML='<span></span><button type="button"></button>';
      list.append(row);rows.set(plugin.id,row);
    }
    const button=row.lastElementChild;
    row.firstElementChild.textContent=pluginLabel(plugin.name);
    button.textContent=plugin.enabled?'已启用':'启用';
    button.title=plugin.enabled?'停用':'启用';
    button.dataset.action=plugin.enabled?'disable':'enable';
    button.setAttribute('aria-pressed',String(plugin.enabled));
    button.setAttribute('aria-label','启用 '+pluginLabel(plugin.name));
    button.onclick=()=>change(button.dataset.action,plugin);
  }
}
trigger.onclick=()=>{
  trigger.closest('details')?.removeAttribute('open');
  if(!dialog.isConnected)document.body.append(dialog);
  const error=()=>notify('插件列表刷新失败');
  stop=observe(render,error);
  dialog.showModal();
  refresh().catch(error);
};
install.onclick=()=>file.click();
file.onchange=()=>{const zip=file.files[0];file.value='';if(zip)change('install',zip);};
find('[data-close]').onclick=()=>dialog.close();
dialog.onclose=()=>{stop?.();stop=null;};
