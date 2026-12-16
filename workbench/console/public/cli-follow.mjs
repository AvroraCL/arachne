import {studio,recordActivity} from './studio-runtime.mjs';
import {APP_VERSION} from './app-version.mjs';
// A session belongs to a single open project and is opt-in on each page.
// Navigation never writes project data. Only the newest *committed* revision
// can move the view, including when a prior model is still loading.
export function createCliFollow({button,notice,read,blocked,refresh,areas,undo,report}){
  const text=notice.querySelector('output'),locate=notice.querySelector('[data-locate]');
  const undoButton=notice.querySelector('[data-undo]'),details=notice.querySelector('details');
  const caption=button.querySelector('span');
  const menu=document.getElementById('follow-menu'),trigger=menu.querySelector('summary');
  const panel=menu.querySelector('.follow-panel');
  let stream,project,receipt,observed,enabled=false,generation=0,flashTimer;
  let connection='connecting',lastEdit,pending=false;
  function status(){
    const doc=read(),en=studio.locale==='en',paused=button.dataset.follow==='paused';
    const label=(zh,english)=>en?english:zh;
    const state=connection==='retry'?label('正在重连','Reconnecting'):
      connection==='closed'?label('已断开','Disconnected'):
      connection==='connecting'?label('正在连接','Connecting'):
      !enabled?label('已连接','Connected'):
      lastEdit?label('跟随中','Following'):label('等待提交','Waiting');
    const name=label('跟随智能体','Follow Agent');
    const action=enabled?state:paused?label('继续跟随','Resume'):name;
    const title=enabled?state:state+' · '+(paused?label('已暂停','Paused'):label('未开启跟随','Follow off'));
    button.dataset.stream=connection;
    caption.textContent=action;
    button.setAttribute('aria-label',name+' · '+title);
    button.title=[doc?.name,title,enabled?label('手动操作将暂停跟随','Manual edits pause follow'):action].filter(Boolean).join(' · ');
    trigger.title=label('跟随状态','Follow status');
    trigger.setAttribute('aria-label',trigger.title);
    panel.querySelector('strong').textContent=title;
    panel.querySelector('[data-reconnect]').hidden=connection!=='closed';
    if(!doc)return;
    panel.querySelector('[data-project]').textContent=doc.name+' · r'+doc.revision;
    panel.querySelector('[data-id]').textContent=doc.id;
    panel.querySelector('[data-service]').textContent=location.host+' · '+APP_VERSION;
    panel.querySelector('[data-last]').textContent=lastEdit?
      'r'+lastEdit.revision+' · '+lastEdit.time.toLocaleString(en?'en-GB':'zh-CN',{hour12:false}):
      label('本次尚未收到 CLI 提交','No CLI edits received this session');
  }
  function fitPanel(){
    if(!menu.open)return;
    panel.style.translate='';
    const {left,right}=panel.getBoundingClientRect();
    panel.style.translate=(Math.max(8-left,Math.min(0,innerWidth-8-right)))+'px';
  }
  menu.addEventListener('toggle',()=>{
    if(menu.open){status();fitPanel();}
  });
  window.addEventListener('resize',fitPanel);
  for(const item of menu.querySelectorAll('[data-open]'))item.onclick=()=>{
    menu.open=false;
    document.getElementById(item.dataset.open).click();
  };
  panel.querySelector('[data-reconnect]').onclick=connect;
  const latest=target=>target&&target===receipt&&target.project===read()?.id&&target.revision===read().revision;
  const navigable=target=>target.area==='modeling'?target.nodes.length>0:
    target.area==='animation'||target.area==='drawing'||target.area==='material';
  function toggle(value,manual=false){
    enabled=value;
    button.setAttribute('aria-pressed',String(value));
    button.dataset.follow=enabled?'active':manual?'paused':'off';
    status();
    if(!enabled){generation++;pending=false;}
    else if(receipt&&navigable(receipt)){
      pending=true;sync();
    }
  }
  button.onclick=()=>toggle(!enabled);
  window.addEventListener('studio-changed',({detail:{previous}})=>{
    if(previous.follow!==studio.follow)toggle(studio.follow);
    else if(previous.locale!==studio.locale)status();
  });
  function takeOver(event){
    if(!enabled||event.composedPath().includes(menu)||event.composedPath().includes(button)&&
       (event.type==='pointerdown'||['Enter',' '].includes(event.key)))return;
    if(event.type==='keydown'&&['Shift','Control','Alt','Meta'].includes(event.key))return;
    toggle(false,true);
  }
  for(const type of ['pointerdown','wheel','keydown'])
    window.addEventListener(type,takeOver,{capture:true,passive:true});

  function flash(id){
    if(!id)return;
    clearTimeout(flashTimer);
    const key=CSS.escape(id);
    const rows=document.querySelectorAll('[data-layer-id="'+key+'"],[data-material-layer-id="'+key+'"],[data-image-layer-id="'+key+'"]');
    for(const row of document.querySelectorAll('[data-cli-flash]'))row.removeAttribute('data-cli-flash');
    for(const row of rows){
      if(!row.getClientRects().length)continue;
      void row.offsetWidth;
      row.setAttribute('data-cli-flash','');
      row.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    flashTimer=setTimeout(()=>{for(const row of rows)row.removeAttribute('data-cli-flash');},2400);
  }
  function show(target,phase=''){
    if(receipt!==target)return;
    text.title=text.textContent=[target.summary,phase].filter(Boolean).join('  ');
  }
  function clear(){
    generation++;pending=false;
    receipt=observed=null;notice.hidden=true;details.open=false;
  }
  async function reveal(target,automatic){
    const token=++generation;
    const current=()=>generation===token&&latest(target)&&!document.hidden&&!blocked();
    if(!current())return;
    const failure=target.area==='modeling'?'暂时无法定位，请检查可见性或相机锁定':'暂时无法定位，请检查工作区';
    try{
      const result=await areas()?.followCli(target,current,automatic);
      if(!current())return;
      if(!result){show(target,failure);return;}
      if(target.layerId)flash(target.layerId);
      if(!target.changes)show(target,result);
      else areas()?.observeMaterialFrame(target,phase=>{if(latest(target))show(target,phase);});
    }catch(error){
      if(current()){show(target,failure);if(!automatic)report(error.message);}
    }
  }
  function sync(){
    if(menu.open){
      const doc=read(),field=panel.querySelector('[data-project]');
      if(doc&&field.textContent!==doc.name+' · r'+doc.revision)status();
    }
    const target=receipt;
    if(!target)return;
    const doc=read();
    if(doc?.id!==target.project||doc.revision>target.revision){clear();return;}
    if(target.plugin){
      if(pending&&enabled&&latest(target)&&!blocked()&&!document.hidden){
        pending=false;
        highlightPlugin(target);
      }
      return;
    }
    const ready=latest(target);
    locate.disabled=!ready;
    if(undoButton)undoButton.disabled=!ready||blocked();
    if(!ready)return;
    if(observed!==target){
      observed=target;
      if(target.changes){
        show(target,'正在更新材质视口');
        if(button.dataset.follow==='off')flash(target.layerId);
        areas()?.observeMaterialFrame(target,phase=>{if(latest(target))show(target,phase);});
      }else show(target,target.layer??'');
    }
    if(enabled&&pending&&!blocked()&&!document.hidden){
      pending=false;
      const token=generation;
      requestAnimationFrame(()=>{
        if(token!==generation||!enabled||!latest(target))return;
        if(blocked()||document.hidden){pending=true;return;}
        void reveal(target,true);
      });
    }
  }
  function receive(event,material){
    const data=JSON.parse(event.data),doc=read();
    if(!doc||event.target!==stream||data.project!==doc.id||data.revision<doc.revision||
       receipt&&!receipt.plugin&&receipt.revision>=data.revision)return;
    lastEdit={revision:data.revision,time:new Date(data.committedAt??Date.now())};
    status();
    if(!enabled&&!material&&button.dataset.follow!=='paused'){
      if(doc.revision<data.revision)void refresh();
      return;
    }
    generation++;
    const target=receipt={...data,area:material?'material':data.area};
    recordActivity('r'+target.revision+' '+(target.summary||target.area));
    if(material){
      const values=data.changes.map(({field,before,after})=>
        (channelNames[field.split('.')[1]]??field)+' '+before+' → '+after);
      target.summary=['CLI 已修改 '+data.slot+' / '+data.layer,values.join('，')].filter(Boolean).join('  ');
      details.querySelector('span').textContent=[data.slot,data.layer,...values].join('　');
    }else target.summary='CLI  '+data.label+'  r'+data.revision;
    details.hidden=!material;details.open=false;
    locate.hidden=!navigable(target);
    locate.textContent=target.area==='animation'?'定位镜头':target.area==='modeling'?'定位物体':'定位图层';
    if(undoButton)undoButton.hidden=target.area==='history';
    notice.hidden=false;
    pending=enabled&&navigable(target);
    show(target,'正在更新工作台');sync();
    if(doc.revision<data.revision)void refresh();
  }
  // A plugin can produce new files many times without a document revision.
  // Highlight an existing entry only. Activating it would run the plugin twice.
  function highlightPlugin(data){
    const key=CSS.escape(data.plugin);
    const entries=[...document.querySelectorAll('[data-plugin-tab="'+key+'"],[data-plugin-command="'+key+'"],'+
      '[data-flow="texture.'+key+'"],[data-flow="texture.plugin.'+key+'"]')];
    const visible=b=>b.getClientRects().length&&!b.closest('[inert],[aria-hidden="true"]')&&getComputedStyle(b).visibility==='visible';
    if(!entries.some(b=>b.dataset.pluginTab&&visible(b))){
      for(const entry of entries){
        const panel=entry.closest('.editor-sidebar');
        if(!panel?.id)continue;
        const handle=document.querySelector('.model-sidebar-handle[aria-controls="'+CSS.escape(panel.id)+'"]');
        if(handle&&visible(handle)){handle.click();break;}
      }
    }
    const buttons=entries.filter(visible);
    for(const b of buttons){
      b.removeAttribute('data-cli-flash');void b.offsetWidth;
      b.setAttribute('data-cli-flash','');
      b.dataset.followJob=data.job_id;
      setTimeout(()=>{
        if(b.dataset.followJob===data.job_id){b.removeAttribute('data-cli-flash');delete b.dataset.followJob;}
      },2500);
    }
  }
  const phases={queued:'已排队',running:'正在运行',publishing:'正在保存',succeeded:'已完成',
    verification_failed:'校验未通过',failed:'运行失败',cancelling:'正在取消',cancelled:'已取消',
    interrupted:'运行中断',committing:'正在写回'};
  function receivePlugin(event){
    if(event.target!==stream||!enabled)return;
    const data=JSON.parse(event.data),doc=read();
    if(!doc||data.project!==doc.id||data.revision!==doc.revision||!data.plugin)return;
    const {completed,total,progress}=data.progress??{};
    const step=data.status==='running'?(total>0?' '+completed+'/'+total:
      Number.isFinite(progress)?' '+Math.round(progress*100)+'%':''):'';
    const summary=[data.name.replace(/\s*[\u00b7\u2022]\s*/gu,' '),phases[data.status]??'正在处理'].join('  ')+step;
    const first=receipt?.job_id!==data.job_id;
    if(first||receipt?.status!==data.status)recordActivity(summary);
    generation++;
    receipt={...data,summary};
    notice.hidden=false;details.hidden=true;details.open=false;locate.hidden=true;
    if(undoButton)undoButton.hidden=true;
    show(receipt);
    pending=pending||first||data.status==='succeeded';sync();
  }
  let channelNames={};
  function connect(){
    stream?.close();
    const doc=read();
    if(!doc)return;
    connection='connecting';
    if(project!==doc.id){
      clear();lastEdit=null;menu.open=false;
      const initial=project===undefined;
      project=doc.id;toggle(initial&&!!studio.follow);
    }else status();
    menu.hidden=false;
    button.disabled=false;
    const events=stream=new EventSource('/api/projects/'+doc.id+'/paint/material-events?since='+doc.revision);
    events.onopen=()=>{
      if(stream!==events)return;
      connection='connected';status();
    };
    events.onerror=()=>{
      if(stream!==events)return;
      connection=events.readyState===EventSource.CLOSED?'closed':'retry';status();
    };
    events.onmessage=event=>receive(event,true);
    events.addEventListener('activity',event=>receive(event,false));
    events.addEventListener('plugin',receivePlugin);
    events.addEventListener('plugin-catalog',event=>{
      if(event.target===stream)window.dispatchEvent(new CustomEvent('arachne-plugin-catalog',{detail:JSON.parse(event.data)}));
    });
  }
  window.addEventListener('pagehide',()=>{stream?.close();stream=null;generation++;});
  window.addEventListener('pageshow',event=>{if(event.persisted)connect();});
  notice.querySelector('[data-dismiss]').onclick=clear;
  locate.onclick=()=>{
    if(blocked()){report('暂时无法定位，请先结束当前编辑');return;}
    if(latest(receipt))void reveal(receipt,false);
  };
  if(undoButton)undoButton.onclick=()=>{if(latest(receipt)&&!blocked())undo();};
  return {sync,open(names){channelNames=names;clear();connect();},
    defer(){
      if(!receipt||receipt.revision<=read()?.revision||!blocked())return false;
      show(receipt,'结束当前编辑后同步');return true;
    }};
}
