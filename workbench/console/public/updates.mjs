import {setSelectValue,syncSelectMenu} from './paint-select.mjs';

const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?Math.ceil(n/1024)+' KiB':n+' B';
function duration(seconds){
  if(seconds<60)return seconds+' 秒';
  const minutes=Math.ceil(seconds/60);
  if(minutes<60)return minutes+' 分钟';
  return Math.floor(minutes/60)+' 小时'+(minutes%60?' '+minutes%60+' 分钟':'');
}

export function updateStatus(s,now=Date.now()){
  if(s.phase==='retry'){
    const wait=Math.max(0,Math.ceil((s.retryAt-now)/1000));
    const retry=s.switching?'切换下载源':'重新连接';
    return (wait?wait+' 秒后':'正在')+retry+'（第 '+s.retry+' 次重试）';
  }
  if(s.message)return s.message;
  if(s.phase==='check')return '正在检查版本与本机文件';
  if(s.phase==='verify')return '核对文件指纹';
  if(s.phase==='download')return s.retries?'继续下载，已重试 '+s.retries+' 次':'后台下载';
  if(s.pending)return '下次启动将切换至 '+s.pending.version;
  if(s.problem)return s.problem;
  if(s.offer)return s.offer.newer?'发现新版本':'已是当前渠道最新版本';
  return s.checked?'上次检查 '+new Date(s.checked).toLocaleString():'手动检查不会自动安装';
}

export function updateDetails(s){
  if(!s.total||s.phase==='verify')return '';
  const fields=[size(s.received)+' / '+size(s.total)];
  if(s.phase==='download'&&s.received<s.total){
    if(s.speed>0){
      fields.push(size(s.speed)+'/s');
      if(s.eta>0)fields.push('预计还需 '+duration(s.eta));
    }else fields.push('等待数据');
  }
  return fields.join('　');
}

const el=name=>document.getElementById('update-'+name);
export function setupUpdates(){
  const pane=document.getElementById('settings-updates'),dialog=pane.closest('dialog');
  const action=name=>pane.querySelector('[data-update="'+name+'"]');
  const status=el('status'),progress=el('progress'),offer=el('offer');
  let timer,serial=0;
  const settings=()=>({channel:el('channel').value,mode:el('mode').value,locked:el('locked').checked,
    mirror:el('mirror').value.trim(),backup:el('backup').value.trim()});
  function render(s,initial){
    const blocked=!s.enabled||s.busy,locked=blocked||s.settings.locked||s.pending;
    el('version').textContent='Arachne '+s.version+(s.settings.locked?'  ·  已锁定':'');
    if(initial){
      for(const k of ['channel','mode'])setSelectValue(el(k),s.settings[k]);
      el('locked').checked=s.settings.locked;
      for(const k of ['mirror','backup'])el(k).value=s.settings[k];
    }
    for(const k of ['mode','channel','locked','backup','mirror']){
      el(k).disabled=!!blocked;
      if(el(k).tagName==='SELECT')syncSelectMenu(el(k));
    }
    status.textContent=updateStatus(s);
    const details=el('details');
    details.textContent=updateDetails(s);
    details.hidden=!details.textContent;
    progress.hidden=!s.busy;
    if(s.total){progress.max=s.total;progress.value=s.received;}else progress.removeAttribute('value');
    const entry=s.pending?.notes?s.pending:s.offer||s.current;
    offer.hidden=!entry;
    if(entry){
      offer.querySelector('strong').textContent=entry.version+(entry.newer?'  ·  增量 '+size(entry.bytes)+'  /  完整 '+size(entry.total):'  ·  更新日志');
      offer.querySelector('p').textContent=entry.notes;
    }
    for(const name of ['configure','clean','check'])action(name).disabled=!!blocked;
    el('open').disabled=!!locked;
    for(const name of ['download','full'])action(name).hidden=!!locked||!s.offer?.newer;
    action('download').textContent=s.resumable?'继续下载':'下载增量更新';
    action('full').textContent=s.full&&s.received<s.total&&!s.busy?'继续下载完整工作台':'下载完整工作台';
    action('cancel').hidden=!s.pending||!!blocked;
    action('pause').hidden=!s.busy;
    action('rollback').hidden=!!locked||!s.previous;
    if(s.previous)action('rollback').textContent='回滚至 '+s.previous.version;
    el('history').replaceChildren();
    for(const {version,id} of s.history){
      const row=document.createElement('div'),label=document.createElement('span');
      label.textContent=version+(id==='base'?' · 安装版':'');row.append(label);
      for(const [name,title] of [['switch','切换并锁定'],['remove','移除']]){
        if(name==='remove'&&['base',s.previous?.id,s.pending?.id].includes(id))continue;
        const b=document.createElement('button');b.type='button';b.textContent=title;
        b.disabled=name==='switch'?!!locked:!!blocked;
        b.onclick=()=>{if(name!=='remove'||confirm('移除本机版本 '+version+'？工程不受影响。'))void request({action:name,id});};
        row.append(b);
      }
      el('history').append(row);
    }
  }
  async function request(data,initial=false){
    const seq=++serial;clearTimeout(timer);
    const file=data instanceof File;
    if(file)status.textContent='正在读取离线包并验证签名';
    try{
      const response=await fetch('/api/updates',data?{method:'POST',headers:{'Content-Type':file?'application/octet-stream':'application/json'},
        body:file?data:JSON.stringify(data)}:{});
      const s=await response.json();if(seq!==serial)return;
      if(!response.ok)throw Error(s.error);
      render(s,initial);
      if(data?.action==='configure')status.textContent='更新策略已保存';
      if(data?.action==='clean')status.textContent='已清理下载缓存，保留已安装版本';
      if(s.busy)timer=setTimeout(()=>{if(dialog.open&&!pane.hidden)void request();},450);
    }catch(e){if(seq===serial)status.textContent=e.message;}
  }
  for(const b of pane.querySelectorAll('[data-update]'))b.onclick=()=>{
    const action=b.dataset.update;
    void request(action==='configure'?{action,...settings()}:{action});
  };
  el('open').onclick=()=>el('file').click();
  el('file').onchange=()=>{const file=el('file').files[0];el('file').value='';if(file)void request(file);};
  return ()=>request(null,true);
}
