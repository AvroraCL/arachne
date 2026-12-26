import {manage,observe,refresh} from './plugin-client.mjs';
import {mountCommands} from './plugin-commands.mjs';
import {pluginLabel} from './plugin-buttons.mjs';

const trigger=document.querySelector('#open-plugins');
mountCommands(trigger);
const dialog=document.createElement('dialog');
dialog.id='plugin-manager';
dialog.className='workbench-picker';
dialog.setAttribute('aria-labelledby','plugin-title');
dialog.innerHTML='<header><h2 id="plugin-title">插件管理</h2>'+
  '<button type="button" data-install>安装 ZIP</button><input type="file" hidden accept=".zip,application/zip"></header>'+
  '<p role="alert" hidden></p><section aria-label="已安装的插件"></section>'+
  '<footer><button type="button" data-close>关闭</button></footer>';
const find=q=>dialog.querySelector(q);
const list=find('section'),file=find('input'),install=find('[data-install]');
const rows=new Map();
let stop;
function notice(text=''){
  const alert=find('[role=alert]');
  alert.textContent=text;
  alert.hidden=!text;
}

async function change(action,plugin){
  if(dialog.hasAttribute('aria-busy'))return;
  dialog.setAttribute('aria-busy','true');
  notice();
  try{
    if(action==='install'&&plugin.size>1024*1024)return notice('请选择不超过 1 MiB 的 ZIP');
    if(plugin.kind==='aep'){
      const {toggleAep}=await import('./extension-center.mjs');
      await toggleAep(plugin,action);
      await refresh();
    }else await manage(action,plugin);
  }catch(e){
    if(action!=='install')notice('插件状态更新失败');
    else if(e.code==='incompatible_plugin')notice(e.message);
    else if(e.code==='blender_archive')notice('这是 Blender 扩展包。这里不能直接安装 Blender 菜单或面板。');
    else if(e.code==='download_approval_required')notice('请让智能体先安装所需的 Blender 组件。');
    else if(e.status===409)notice('插件已安装或与现有插件冲突。');
    else if(e.status===400)notice('无法安装，请选择有效的 Arachne 插件 ZIP。');
    else notice('插件安装失败，请检查工作台连接。');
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
    const reason=plugin.incompatible?.join('，');
    button.disabled=!!reason;
    button.textContent=reason?'不兼容':plugin.enabled?'已启用':'启用';
    button.title=reason||(plugin.enabled?'停用':'启用');
    button.dataset.action=plugin.enabled?'disable':'enable';
    button.setAttribute('aria-pressed',String(plugin.enabled));
    button.setAttribute('aria-label',reason?pluginLabel(plugin.name)+' '+reason:'启用 '+pluginLabel(plugin.name));
    button.onclick=()=>change(button.dataset.action,plugin);
  }
}
trigger.onclick=()=>{
  trigger.closest('details')?.removeAttribute('open');
  if(!dialog.isConnected)document.body.append(dialog);
  notice();
  const error=()=>notice('插件列表刷新失败');
  stop=observe(render,error);
  dialog.showModal();
  refresh().catch(error);
};
install.onclick=()=>file.click();
file.onchange=()=>{const zip=file.files[0];file.value='';if(zip)change('install',zip);};
find('[data-close]').onclick=()=>dialog.close();
dialog.onclose=()=>{stop?.();stop=null;};
