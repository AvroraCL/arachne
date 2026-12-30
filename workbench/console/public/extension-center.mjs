import {chord} from './studio-keymap.mjs';
import {studio} from './studio-runtime.mjs';
import {pluginLabel,pluginMessage} from './plugin-buttons.mjs';
const tr=(zh,en)=>studio.locale==='en'?en:zh;
const el=(tag,text,cls)=>{
  const n=document.createElement(tag);if(text)n.textContent=pluginLabel(text);if(cls)n.className=cls;return n;
};
const byId=id=>document.getElementById(id);
function button(parent,text,fn,cls){
  const b=el('button',text,cls);b.type='button';b.onclick=fn;parent.append(b);return b;
}
async function request(input,signal){
  const res=await fetch('/api/extensions',{method:'POST',headers:{'Content-Type':'application/json','X-Arachne-Panel':'extensions'},
    body:JSON.stringify(input),signal});
  const result=await res.json();if(!res.ok)throw Error(result.error||'插件服务不可用');
  if(['enable','disable','setup','restore','remove','recover','approve','rollback'].includes(input.action))changes?.postMessage('changed');
  return result;
}
const store=new Map();
let host,serial=0;
const changes=typeof window!=='undefined'&&window.BroadcastChannel?new BroadcastChannel('arachne-extension-changes'):null;
if(changes)changes.onmessage=async()=>{
  if(!host)return;
  try{sync(await request({action:'list'}));}catch(error){host.report(error.message);}
};
export const activeExtension=id=>!!store.get(id)?.enabled;
// The standalone film page has no workbench menus or extension setup dialog.
export async function loadRenderExtension(id){
  store.set(id,await request({action:'inspect',id}));
}
export async function toggleAep(plugin,action){
  if(!['enable','disable'].includes(action))throw Error('未知插件操作');
  await request({action,id:plugin.native_id,packageDigest:plugin.hash});
  sync(await request({action:'list'}));
}
export async function openAep(plugin,signal){
  signal.throwIfAborted();
  const item=await request({action:'inspect',id:plugin.native_id},signal);
  signal.throwIfAborted();
  if(!item.enabled||item.official||item.digest!==plugin.hash)throw Error('插件状态已变化，请重新选择');
  return openCommands(item,signal);
}
function sync(list){
  store.clear();
  for(const row of list.plugins)store.set(row.id,row);
  // Standalone panels can load extensions without the workbench menu bar.
  const agent=byId('open-agent'),video=byId('new-composition');
  if(agent)agent.hidden=!activeExtension('agent');
  if(video)video.hidden=!activeExtension('video');
  const mmd=byId('import-model-mmd');
  if(mmd)mmd.hidden=!activeExtension('mmd');
  const wt=byId('import-model-wt'),source=store.get('wt-assets');
  if(wt){
    wt.hidden=!(source?.enabled&&source.trusted&&source.manifest?.commands?.some(c=>c.id==='model'&&c.kind==='rpc'));
    wt.dataset.digest=wt.hidden?'':source.digest;
  }
  document.documentElement.dataset.aep=Array.from(store.values()).filter(p=>p.enabled).map(p=>p.id).join(' ');
  const menu=byId('window-menu')?.querySelector('.paint-menu-content');
  const toolbar=byId('open-settings')?.parentElement;
  menu?.querySelectorAll('[data-extension]').forEach(n=>n.remove());
  document.querySelectorAll('[data-extension-toolbar]').forEach(n=>n.remove());
  for(const p of list.plugins.filter(p=>p.enabled&&!p.official)){
    if(menu&&!(p.id==='wt-assets'&&wt&&!wt.hidden)){
      const b=button(menu,p.manifest.name,()=>openCommands(p));b.dataset.extension=p.id;
      b.dataset.flow='plugin.'+p.id;
    }
    if(toolbar&&p.manifest.toolbar){
      const t=button(toolbar,p.manifest.name,()=>openCommands(p));
      t.dataset.extensionToolbar=p.id;t.title=pluginLabel(p.manifest.shortcut??p.manifest.name);
    }
  }
  window.dispatchEvent(new Event('arachne-extensions'));
  host?.changed();
}
// A saved layout may reference a disabled editor. Keep its slot, but load
// neither the panel nor the provider until the user enables the component.
export function mountAgentExtension(ctx,bridge){
  let panel,enabled,generation=0,style;
  async function update(){
    if(enabled===activeExtension('agent'))return;
    enabled=activeExtension('agent');
    const ticket=++generation;
    if(!enabled){
      panel?.dispose();panel=null;
      style?.remove();
      ctx.host.classList.remove('editor-agent');
      ctx.title.textContent='';
      ctx.host.replaceChildren(el('p',tr('智能体已停用，可在设置的插件与工具中启用。','Agent disabled. Enable it in Settings → Extensions.')));
      return;
    }
    ctx.host.replaceChildren();
    style=el('link');style.rel='stylesheet';style.href='/agent.css';document.head.append(style);
    try{
      const {createAgentEditor}=await import('./agent-panel.mjs');
      if(ticket===generation)panel=createAgentEditor(ctx,bridge);
    }catch(error){if(ticket===generation)ctx.error(error.message);}
  }
  window.addEventListener('arachne-extensions',update);
  void update();
  return {
    kind:'agent',sync:()=>panel?.sync(),getState:()=>panel?.getState()??ctx.state,
    dispose(){
      generation++;window.removeEventListener('arachne-extensions',update);
      panel?.dispose();style?.remove();
    }
  };
}
export function textureContributions(){
  return Array.from(store.values()).filter(p=>p.enabled&&p.manifest.texture).map(p=>({
    id:p.id,label:pluginLabel(p.manifest.name),api:1,load:p.official?()=>import('./'+p.id+'-bridge.mjs'):async()=>({open:()=>openCommands(p)})
  }));
}
export async function connectExtensions(hooks){
  host=hooks;
  window.addEventListener('arachne-plugin-catalog',e=>{
    if(e.detail?.id==='aep'||e.detail?.id?.startsWith('aep.'))
      request({action:'list'}).then(sync).catch(error=>host.report(pluginMessage(error.message)));
  });
  window.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.repeat||!e.shiftKey||!e.altKey||!e.isTrusted||document.querySelector('dialog[open]')||
       e.target.closest('input,textarea,[contenteditable]'))return;
    const combo=chord(e);
    const row=combo&&Array.from(store.values()).find(p=>p.enabled&&!p.official&&p.manifest.shortcut===combo);
    if(row){e.preventDefault();void openCommands(row);}
  });
  try{
    const list=await request({action:'list'});
    if(list.damaged)host.report(tr('插件记录无法读取，可在设置中备份并重建。','Extension records are unreadable. Back up and reset them in Settings.'));
    const options=list.plugins.filter(p=>p.bundled);
    if(list.setup&&options.length&&!location.search.includes('project=')){
      const dialog=el('dialog',null,'extension-dialog');
      dialog.append(el('header',tr('选择可选组件','Choose optional features')));
      const fields=el('fieldset');dialog.append(fields);
      fields.append(el('p',tr('建模、材质、绘制和动画已包含。以后可在设置中更改。','Modeling, materials, painting and animation are included. Change this later in Settings.')));
      for(const p of options){
        const label=el('label'),box=el('input');
        box.type='checkbox';box.value=p.id;box.checked=p.enabled;
        label.append(box,document.createTextNode(pluginLabel(p.manifest.name)));fields.append(label);
      }
      button(fields,tr('进入工作台','Continue'),()=>dialog.close('apply'));
      document.body.append(dialog);
      await new Promise(resolve=>{dialog.onclose=resolve;dialog.showModal();});
      const ids=Array.from(fields.querySelectorAll('input:checked'),b=>b.value);
      dialog.remove();
      if(dialog.returnValue==='apply')await request({action:'setup',ids});
      sync(await request({action:'list'}));
    }else sync(list);
  }
  catch(e){host.report(e.message);}
}
const names={'design.read':'读取参数化部件、尺寸与建模记录','gpu.compute':'使用受限 GPU 属性场计算（可回退至 CPU）','file.output':'生成供下载的 CAD 文件','file.input':'读取手动选择的文件内容','render.external':'将带贴图的场景交给本机渲染器','brush.read':'读取笔刷和笔尖清单','brush.write':'创建工程笔刷','mesh.read':'读取顶点、三角面和 UV','mesh.write':'修改顶点或替换网格与 UV','render.read':'读取渲染信息和结果','render.run':'提交后台渲染任务','animation.read':'读取动画轨道','animation.write':'修改动画片段和插入关键帧','paint.read':'读取绘制图层','paint.write':'新建绘制层和绘制笔触','model.read':'读取模型物体','model.write':'修改网格','material.read':'读取材质','material.write':'修改材质','texture.read':'读取纹理','process':'本机程序','panel':'隔离面板'};
const permissions=m=>m.permissions.map(k=>studio.locale==='en'?k:names[k]).join(' / ');
function describe(parent,row){
  const m=row.manifest;
  if(m.description)parent.append(el('p',m.description));
  if(m.requires){
    const {minVersion,platforms=[],capabilities=[]}=m.requires;
    const needs=[minVersion&&'Arachne ≥ '+minVersion,...platforms,...capabilities].filter(Boolean);
    if(needs.length)parent.append(el('p',tr('运行要求  ','Requires  ')+needs.join(' / ')));
  }
  if(m.shortcut)parent.append(el('p',m.shortcut));
  if(m.permissions.length)parent.append(el('p',permissions(m)));
  const from=row.source==='bundled'?tr('内置组件','Bundled component'):row.source==='local'?tr('本地文件','Local file'):row.source;
  parent.append(el('p',from+(row.signer?tr('  已签名','  Signed'):row.source==='bundled'?'':tr('  未签名','  Unsigned'))));
}
export async function showExtensionCenter(){
  const panel=byId('settings-plugins');
  let root=byId('extension-center');
  if(!root){
    root=el('div');root.id='extension-center';panel.querySelector('h2').after(root);
    for(const type of ['input','change'])root.addEventListener(type,e=>e.stopPropagation());
    root.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();});
  }
  const n=++serial;
  const status=el('p',tr('正在读取…','Loading…'),'extension-status');
  status.setAttribute('role','status');root.replaceChildren(status);
  const task=async fn=>{
    if(root.inert)return;
    root.inert=true;
    try{await fn();root.inert=false;await showExtensionCenter();}
    catch(e){status.textContent=e.message;status.classList.add('error');}
    finally{root.inert=false;}
  };
  const call=input=>task(()=>request(input));
  try{
    const list=await request({action:'list'});
    if(n!==serial)return;
    sync(list);
    if(list.damaged){
      status.textContent=tr('插件记录无法读取。','Extension records are unreadable.');
      status.classList.add('error');
      button(root,tr('备份并重建插件记录','Back up and reset extensions'),e=>{
        if(!e.isTrusted||!confirm(tr('将原记录和插件包移到备份目录，恢复内置组件。第三方插件需要重新安装并授权。','Back up existing records and packages, then restore bundled components? Third-party extensions will require reinstallation and approval.')))return;
        task(async()=>{
          const {backup}=await request({action:'recover'});
          host.report(tr('原插件目录已备份至 ','Previous extensions archived in ')+backup);
        });
      });
      return;
    }
    const bar=el('div',null,'extension-actions');root.prepend(bar);
    const file=el('input');file.type='file';file.accept='.arcplugin';file.hidden=true;
    file.onchange=()=>task(async()=>{
      const f=file.files[0];if(!f)return;
      if(f.size>32*1024**2)throw Error('插件包超过 32 MiB');
      await request({action:'install',package:await f.text()});
    });
    bar.append(file);
    button(bar,tr('安装 AEP','Install AEP'),()=>file.click(),'primary');
    const url=el('input');url.placeholder='https://…   /   github:owner/repo/file';url.ariaLabel=tr('插件地址','Package URL');
    bar.append(url);
    button(bar,tr('从链接安装','Install URL'),()=>call({action:'install',source:url.value.trim()}));
    button(bar,tr('添加源','Add source'),()=>call({action:'source',source:url.value.trim()}));
    button(bar,tr('刷新','Refresh'),()=>showExtensionCenter());
    status.textContent='';
    for(const p of list.plugins.sort((a,b)=>Number(!!b.pending)-Number(!!a.pending))){
      const {id,manifest:m,pending:q}=p;
      const row=el('article');row.dataset.plugin=id;root.append(row);
      const top=el('div',null,'extension-actions');row.append(top);
      const title=el('span',m.name,'extension-name');top.append(title);
      if(p.incompatible?.length)row.append(el('p',p.incompatible.join('，'),'error'));
      if(p.installed){
        const b=button(top,p.enabled?tr('已启用','Enabled'):tr('已停用','Disabled'),()=>call({action:p.enabled?'disable':'enable',id}));
        b.setAttribute('aria-pressed',String(p.enabled));
      }else if(p.bundled)button(top,tr('安装','Install'),()=>call({action:'restore',id}));
      else if(p.official&&p.download&&!q)
        button(top,tr('下载组件','Download'),()=>call({action:'install',source:p.download,id,digest:p.digest}));
      if(p.removeRequested){
        button(top,tr('确认卸载','Confirm removal'),()=>call({action:'remove',id}));
        button(top,tr('保留','Keep'),()=>call({action:'keep',id}));
      }
      if(q){
        const review=el('section',null,'extension-review');row.append(review);
        review.append(el('span',tr('待确认  ','Review  ')+q.manifest.name));
        describe(review,q);
        const risk=p.installed&&(p.signer!==q.signer||q.manifest.permissions.some(k=>!m.permissions.includes(k)));
        if(risk)review.append(el('p',tr('签名身份或权限发生变化，请重新核对。','Signer or permissions changed. Check before proceeding.'),'error'));
        const native=q.manifest.permissions.includes('process');
        let trust;
        if(native){
          const label=el('label');trust=el('input');trust.type='checkbox';
          label.append(trust,document.createTextNode(tr('信任此版本的本机程序。它能以当前系统账户访问文件和网络。','Trust this version to run with my account’s file and network access.')));
          review.append(label);
        }
        const actions=el('div',null,'extension-actions');review.append(actions);
        const approve=button(actions,tr('确认安装','Approve installation'),e=>{
          if(!e.isTrusted)return;
          call({action:'approve',id,token:q.token,trust:trust?.checked?q.digest:null});
        },'primary');
        approve.disabled=native;
        if(trust)trust.onchange=()=>approve.disabled=!trust.checked;
        button(actions,tr('放弃','Discard'),()=>call({action:'reject',id,token:q.token}));
      }
      if(p.locked)button(top,tr('解除锁定','Unlock'),()=>call({action:'lock',id}));
    }
    for(const source of list.sources){
      const d=el('details');d.append(el('summary',source));root.append(d);
      button(d,tr('移除源','Remove source'),()=>call({action:'forget',source}));
      const results=el('div');d.append(results);
      d.ontoggle=async()=>{
        if(!d.open)return;
        try{
          results.replaceChildren();
          for(const offer of await request({action:'catalog',source}))
            button(results,offer.name,()=>call({action:'install',...offer}));
        }catch(e){results.textContent=e.message;}
      };
    }
  }catch(e){status.textContent=e.message;}
}

function commandSummary(def,args,result){
  const change=result.changes?.[0];
  if(def.kind==='render.external')return args.width+' × '+args.height+' PNG  /  '+(result.data?.id?tr('渲染任务已提交','Render queued'):tr('外部渲染器','External renderer'));
  if(def.kind==='render.submit'){
    const {width,height,samples,device}=args;
    const size=width+' × '+height+' PNG';
    if(result.data?.id)return tr('渲染任务已提交','Render queued')+'  '+size;
    return [size,samples+tr(' 次采样',' samples'),device,
      change?.useProjectCamera?tr('工程相机','Saved camera'):tr('默认视角','Default view')].join('  /  ');
  }
  if(def.kind==='render.status')return tr('渲染状态','Render status')+'  '+result.data.status;
  if(def.kind==='mesh.page')return tr('下一页起点 ','Next offset ')+(result.data.next??'—')+' / '+Math.max(result.data.vertexCount,result.data.triangleCount);
  if(def.kind==='mesh.get')return result.data.positions.length+tr(' 个顶点',' vertices')+'  /  '+
    result.data.triangles.length+tr(' 个三角面',' triangles');
  if(def.kind==='brush.list')return [...result.data.brushes.map(b=>b.name+'  '+b.id),
    ...result.data.images.map(i=>i.width+' × '+i.height+'  '+i.id)].join('\n')||tr('暂无笔刷或笔尖图片','No brushes or tips');
  if(def.kind==='model.list')return result.data.objects.map(o=>o.node+'  '+(o.name||'—')).join('\n');
  if(def.kind==='animation.list'){
    const {start,end,fps,tracks,clips=[],bones=[]}=result.data;
    return [start+' – '+end+'   '+fps+' fps',...clips.map(c=>c.name+'  '+c.start+'–'+c.end),...bones.map(b=>b.name+'  '+b.id),...tracks.map(t=>t.kind+'  '+t.target+'  ('+t.keys.length+')')].join('\n');
  }
  if(result.data?.created?.length)return result.data.created.map(l=>l.name+'  '+l.id).join('\n');
  if(result.preview||result.committed){
    const label=result.preview?tr('待应用','Preview'):tr('已应用','Applied');
    const target=args.node!=null?tr('物体 ','Object ')+args.node:args.layer??args.target??args.name;
    const count=def.kind==='animation.insert'?args.keys.length+tr(' 个关键帧',' keys'):null;
    return [label,def.label,target,count].filter(Boolean).join('  /  ');
  }
  return JSON.stringify(result.data??result,null,2);
}

// A panel receives only a private message port, never a project object or
// installation API. Every dispatch is bound to this package and project.
// A reserved inspect command lets AEP 1 panels opt in without a new native permission.
function viewportProviders(command){
  return [...store.values()].filter(({enabled,manifest:m})=>enabled&&m.panel&&
    m.permissions.includes('material.read')&&m.commands.some(c=>c.id===command&&c.kind==='inspect'));
}
export const mipProviders=()=>viewportProviders('viewport-mips');
export const presetProviders=()=>viewportProviders('viewport-preset');
export function openMipPanel(provider,signal,preview){
  if(!signal.aborted&&mipProviders().includes(provider))return openCommands(provider,signal,{
    init:{mips:preview.info},receive(data){
      if(data?.type!=='viewport.mips')throw Error('需要提交底色 Mip 链');
      preview.apply(data.chains);
    }
  });
}
export function openPresetPanel(provider,signal,preview){
  if(!signal.aborted&&presetProviders().includes(provider))return openCommands(provider,signal,{
    init:{viewport:preview.info},receive(data){
      if(data?.type!=='viewport.preset')throw Error('请选择视口预设');
      preview.apply(data);
    }
  });
}
async function openCommands(p,parent,preview){
  const doc=host?.read();
  if(!doc){host?.report('请先打开工程');return;}
  const d=el('dialog',null,'extension-dialog'),head=el('header',p.manifest.name),body=el('div');
  // Reserve the iframe's footprint before centering the modal. A slow panel
  // request must not move the frame or the close button under the pointer.
  if(p.manifest.panel)body.className='extension-panel-host';
  const output=el('pre');d.append(head,body,output);document.body.append(d);
  const controller=new AbortController();
  const {signal}=controller;
  let port,details,raw,waiting=false,revision=doc.revision;
  button(head,'×',()=>d.close());
  d.onclose=()=>{controller.abort();port?.close();d.remove();};
  d.showModal();
  parent?.addEventListener('abort',()=>d.close(),{once:true,signal});
  window.addEventListener('arachne-extensions',()=>{
    const current=store.get(p.id);
    if(!current?.enabled||current.digest!==p.digest)d.close();
  },{signal});
  const writes=def=>!['inspect','brush.list','mesh.get','mesh.page','model.list','paint.list','animation.list','render.info','render.status'].includes(def.kind)&&p.manifest.permissions.some(k=>k.endsWith('.write')||k==='render.run'||k==='file.output');
  const proofs=new Map();
  let choices={};
  async function run({command,args={},preview=false,revision:rev=revision}){
    if(waiting||signal.aborted||doc.id!==host.read()?.id)throw Error('工程已切换或任务忙');
    const def=p.manifest.commands.find(c=>c.id===command);
    if(!def)throw Error('未知命令');
    if(!preview&&writes(def)){
      const job=def.kind==='render.submit';
      const message=def.kind==='render.external'?tr('将包含网格和贴图的 GLB 交给本机程序渲染','Render a textured GLB using the local program'):job?tr('提交后台渲染任务','start a render job'):
        def.kind==='rpc'?permissions(p.manifest):tr('提交工程修改','edit the project');
      if(!confirm(tr('允许「'+pluginLabel(p.manifest.name)+'」执行以下操作？','Allow '+pluginLabel(p.manifest.name)+' to proceed?')+'\n'+message))throw Error('已取消');
    }
    waiting=true;
    try{
      const r=await request({action:'run',command:p.id+'.'+command,project:doc.id,revision:rev,args,preview,packageDigest:p.digest,
        ifPreview:preview?undefined:proofs.get(command)},signal);
      if(r.previewToken)proofs.set(command,r.previewToken);
      else if(!preview)proofs.delete(command);
      revision=r.revision;
      if(r.committed)await host.refresh();
      return r;
    }finally{waiting=false;}
  }
  if(p.manifest.panel){
    try{
      const {html}=await request({action:'panel',id:p.id,packageDigest:p.digest},signal);
      if(signal.aborted||parent?.aborted||!d.open)return;
      function currentPanel(){
        const current=host.read();
        return !signal.aborted&&!parent?.aborted&&d.open&&doc.id===current?.id&&
          (!preview?.init.viewport||current.revision===revision)&&
          store.get(p.id)?.digest===p.digest&&activeExtension(p.id);
      }
      const frame=el('iframe');frame.title=pluginLabel(p.manifest.name);frame.sandbox='allow-scripts';frame.referrerPolicy='no-referrer';
      frame.onload=()=>{
        if(port){port.close();frame.remove();return;}
        if(!currentPanel()){d.close();return;}
        const ch=new MessageChannel();port=ch.port1;
        port.onmessage=async({data})=>{
          try{
            if(preview){
              if(!currentPanel()){d.close();return;}
              preview.receive(data);
              d.close();
              return;
            }
            port.postMessage(await run(data));
          }catch(e){port.postMessage({error:e.message});}
        };
        frame.contentWindow.postMessage({api:1,...preview?.init},'*',[ch.port2]);
      };
      frame.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:">'+html;
      body.append(frame);
    }catch(e){body.classList.remove('extension-panel-host');output.textContent=e.message;}
  }else{
    details=el('details');raw=el('pre');
    details.hidden=true;
    details.append(el('summary',tr('完整回执','Full response')),raw);
    d.append(details);
    const menu=el('select');
    menu.ariaLabel=tr('插件命令','Plugin command');
    menu.dataset.noCustomSelect='';
    for(const def of p.manifest.commands)menu.add(new Option(def.label,def.id));
    if(menu.length>1)body.append(menu);
    if(p.manifest.commands.some(c=>Object.values(c.parameters??{}).some(v=>v.selector))){
      try{
        choices=await request({action:'choices',id:p.id,project:doc.id,revision,packageDigest:p.digest},signal);
      }catch(error){output.textContent=error.message;return;}
    }
    const boxes=p.manifest.commands.map(def=>commandForm(def));
    menu.onchange=()=>{
      boxes.forEach((box,i)=>box.hidden=i!==menu.selectedIndex);
      output.textContent='';
      details.hidden=true;details.open=false;
    };
    menu.onchange();
  }
  function commandForm(def){
    const box=el('fieldset');
    if(p.manifest.commands.length===1)box.append(el('legend',def.label));
    body.append(box);
    const labels={offset:'起始行',limit:'每页行数',id:'编号',settings:'笔刷参数',brush:'笔刷编号',seed:'随机种子',moves:'顶点修改',positions:'顶点位置',uv:'UV 坐标',node:'物体编号',axis:'轴向',count:'数量',mm:'距离 (mm)',primitive:'网格编号',triangles:'三角面编号',
      document:'图像文档 ID',layer:'图层 ID',slot:'纹理集',points:'笔触点',radius:'半径',opacity:'不透明度',name:'名称',color:'颜色',value:'蒙版值',
      track:'轨道类型',target:'目标',clips:'动画片段',keys:'关键帧',width:'宽度',height:'高度',samples:'采样数',device:'渲染设备',job:'任务编号'};
    const standard=def.kind.includes('.');
    const defaults=standard?{seed:1,axis:'X',count:2,mm:10,primitive:0,radius:.01,opacity:1,width:1200,height:900,samples:64,device:'auto'}:{};
    const inputs=Object.entries(def.parameters??{}).map(([key,field])=>{
      const spec=typeof field==='string'?{type:field}:field;
      const {type,selector}=spec;
      const options=spec.enum??(standard?({axis:['X','Y','Z'],device:['auto','cpu','gpu'],track:['object','camera','opacity','bone']})[key]:null);
      const title=spec.description??(def.kind==='mesh.replace'&&key==='triangles'?tr('三角面顶点','Triangle vertices'):standard&&Object.hasOwn(labels,key)?tr(labels[key],key):key);
      const label=el('label',title),c=el(options||selector?'select':'input');
      c.name=key;c.ariaLabel=title;
      label.append(c);box.append(label);
      const value=spec.default??(Object.hasOwn(defaults,key)?defaults[key]:undefined);
      if(options||selector){
        c.dataset.noCustomSelect='';
        const items=selector?(choices[selector]??[]):options.map(v=>[v,String(v)]);
        if(selector)c.add(new Option(tr('请选择','Select'),''));
        for(const [id,name] of items){
          const entry=selector==='object'&&type==='string'?name:id;
          c.add(new Option(selector&&id!==name?name+'  ('+id+')':name,String(entry)));
        }
        if(value!==undefined)c.value=String(value);
      }else{
        c.type=({file:'file',boolean:'checkbox',number:'number',color:'color'})[type]??'text';
        if(type==='number'){
          c.step='any';
          if(spec.minimum!=null)c.min=spec.minimum;
          if(spec.maximum!=null)c.max=spec.maximum;
        }
        if(type==='array')c.placeholder=tr('JSON 数组','JSON array');
        if(type==='boolean')c.checked=value??false;
        else if(value!==undefined)c.value=value;
      }
      if(type==='file')return async()=>{
        const file=c.files[0];
        if(!file?.size||file.size>4*1024**2)throw Error('请选择 4 MiB 以内的文件');
        const data=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onerror=()=>reject(reader.error);
          reader.onload=()=>resolve(reader.result.split(',')[1]);
          reader.readAsDataURL(file);
        });
        return [key,{name:file.name,data}];
      };
      return ()=>{
        if((selector||type==='number')&&!c.value||!c.checkValidity())throw Error(title+tr(' 的值无效',' is invalid'));
        const v=type==='boolean'?(options?c.value==='true':c.checked):type==='number'?Number(c.value):type==='array'?JSON.parse(c.value):c.value;
        return [key,v];
      };
    });
    async function submit(preview){
      try{
        const args=Object.fromEntries(await Promise.all(inputs.map(read=>read())));
        const result=await run({command:def.id,args,preview});
        if(!box.hidden){
          if(result.artifact){
            const link=el('a');
            link.href='/api/extension-output/'+encodeURIComponent(result.artifact.id);
            link.download=result.artifact.name;
            link.click();
          }
          const summary=typeof result.data?.summary==='string'?result.data.summary:null;
          output.textContent=pluginMessage(standard?commandSummary(def,args,result):summary??JSON.stringify(result.data??result.changes??result,null,2));
          raw.textContent=pluginMessage(JSON.stringify(result,null,2));
          details.hidden=false;details.open=false;
        }
        if(['render.submit','render.external'].includes(def.kind)&&result.data?.id){
          const job=body.querySelector('[data-kind="render.status"] input[name="job"]');
          if(job)job.value=result.data.id;
        }
      }catch(e){if(!box.hidden){details.hidden=true;output.textContent=pluginMessage(e.message);}}
    }
    if(writes(def))button(box,tr('预览','Preview'),()=>submit(true));
    box.dataset.kind=def.kind;
    button(box,tr('运行','Run'),()=>submit(false),'extension-run');
    return box;
  }
}
