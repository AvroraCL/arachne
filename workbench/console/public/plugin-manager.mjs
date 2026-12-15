import {manage,observe,refresh} from './plugin-client.mjs';
import {mountCommands} from './plugin-commands.mjs';

const trigger=document.querySelector('#open-plugins');
const permissions={'texture.read':'读取当前纹理 PNG','projects.list':'读取工程清单',download:'下载文件'};
mountCommands(trigger);
const dialog=document.createElement('dialog');
dialog.id='plugin-manager';
dialog.setAttribute('aria-labelledby','plugin-title');
dialog.innerHTML='<header><div><h2 id="plugin-title">插件管理</h2><small>工作台命令与纹理导出 · API 1</small></div>'+
  '<button type="button" data-install>＋ 安装 ZIP</button><input type="file" hidden accept=".zip,application/zip"></header>'+
  '<p>安装后默认停用。只启用可信插件，先核对来源、权限和校验值。</p>'+
  '<section aria-label="已安装的插件"></section><footer><output role="status"></output>'+
  '<button type="button" data-close>关闭</button></footer>';
const find=q=>dialog.querySelector(q);
const status=find('output'),list=find('section'),file=find('input'),install=find('[data-install]');
let locked=false,stop;
function text(parent,tag,value){
  const node=document.createElement(tag);
  node.textContent=value;parent.append(node);return node;
}
async function change(action,p){
  if(locked)return;
  if(action==='uninstall'&&!confirm('卸载 '+p.name+'？工程与已导出的文件会保留。'))return;
  locked=true;dialog.setAttribute('aria-busy','true');
  try{
    if(action==='install'&&p.size>1024*1024)throw Error('请选择不超过 1 MiB 的 ZIP');
    const result=await manage(action,p);
    status.textContent=action==='install'?result.name+' 已安装，请核对权限后启用':
      p.name+({enable:' 已启用',disable:' 已停用',uninstall:' 已卸载'}[action]);
    if(result.refreshFailed)status.textContent+='。目录刷新失败，请重新打开插件管理';
  }catch(e){status.textContent=e.message;}
  finally{locked=false;dialog.removeAttribute('aria-busy');}
}
function render({plugins,errors=[]}){
  list.replaceChildren();
  for(const p of plugins){
    const row=document.createElement('article'),info=document.createElement('div');
    row.dataset.pluginId=p.id;
    text(info,'strong',p.name);
    text(info,'span',p.enabled?'已启用':'已停用').className=p.enabled?'on':'off';
    text(info,'small',(p.builtin?'内置':'用户')+'  ·  '+p.id+'  ·  v'+p.version);
    const target=p.point==='workspace.command'?'窗口菜单':'纹理集 → UDIM';
    const scope=p.point==='texture.export'?['当前纹理集布局']:[];
    text(info,'p',target+'　·　'+(p.builtin?'随工作台发布，可使用本机适配器':
      [...scope,...p.permissions.map(k=>permissions[k])].join('、')||'无额外权限'));
    const details=document.createElement('details');
    text(details,'summary','SHA-256 校验值');text(details,'code',p.hash);
    info.append(details);row.append(info);
    const controls=document.createElement('div');
    const button=(action,label)=>{
      const b=text(controls,'button',label);b.type='button';b.dataset.action=action;
      b.onclick=()=>change(action,p);
    };
    if(p.enabled)button('disable','停用');else button('enable','启用');
    if(!p.builtin)button('uninstall','卸载');
    row.append(controls);list.append(row);
  }
  if(!plugins.length)text(list,'p','暂无可用插件');
  if(errors.length)status.textContent=errors.join('、');
}
trigger.onclick=()=>{
  trigger.closest('details')?.removeAttribute('open');
  status.textContent='';
  if(!dialog.isConnected)document.body.append(dialog);
  const error=e=>status.textContent=e.message;
  stop=observe(render,error);
  dialog.showModal();
  refresh().catch(error);
};
install.onclick=()=>file.click();
file.onchange=()=>{const zip=file.files[0];file.value='';if(zip)change('install',zip);};
find('[data-close]').onclick=()=>dialog.close();
dialog.onclose=()=>{stop?.();stop=null;};
