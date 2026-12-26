import {renderProgressLabel,taskProgress} from './render-progress-ui.mjs';
import {renderDownloadFilename} from './render-output-ui.mjs';
import {jobViews,jobViewOutput} from './job-views.mjs';
import {textureUsage,textureSize} from './texture-resources.mjs';

const taskNames={
  'paint-draft':'草稿预览','paint-preview':'贴图烘焙','paint-render':'路径追踪出图',
  'paint-backup':'工程副本','paint-export':'交付 ZIP','paint-texture-export':'工程与贴图 ZIP','paint-glb-export':'模型 GLB',
};
const statusNames={queued:'排队中',running:'进行中',completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',corrupt:'记录损坏'};
const taskTime=new Intl.DateTimeFormat('zh-CN',{timeStyle:'medium',hour12:false});

export function setupTaskMonitor({project,jobs,busy,canOpen,loadLog,loadUsage,cancel,cancelWaiting,retry}){
  const byId=id=>document.getElementById('task-monitor'+id);
  const dialog=byId(''),trigger=document.getElementById('open-task-monitor');
  const list=byId('-list'),empty=byId('-empty'),detail=byId('-detail');
  const error=byId('-error'),stage=byId('-stage'),progress=byId('-progress');
  const download=byId('-download'),cancelButton=byId('-cancel'),retryButton=byId('-retry');
  const clearWaiting=byId('-cancel-waiting');
  const duration=byId('-duration'),worker=byId('-worker'),service=byId('-service'),textures=byId('-textures');
  let usageKey,controller,usageTimer;
  const log=byId('-log'),logText=byId('-log-text'),logStatus=byId('-log-status');
  const indicator=document.getElementById('status-job'),meter=indicator.querySelector('progress');
  const filters=[...dialog.querySelectorAll('[data-task-filter]')];
  let filter='all',selected=null,shown=null,logRequest=0,rowKey='';
  let rows=new Map();

  function setText(node,text){
    if(node.textContent!==text)node.textContent=text;
  }

  function showMeter(node,job){
    node.hidden=job?.status!=='running';
    if(node.hidden)return;
    const count=taskProgress(job);
    node.setAttribute('aria-label',count?.label||job.stage||'进行中');
    if(count){node.max=count.total;node.value=count.value;}
    else node.removeAttribute('value');
  }

  function stopUsage(){
    clearTimeout(usageTimer);
    controller?.abort();
    controller=null;usageKey=null;
    for(const node of [duration,worker,service,textures])setText(node,'');
  }

  function watchUsage(doc,job,active){
    const key=job&&[doc.id,job.id,job.status].join('/');
    if(key===usageKey)return;
    stopUsage();
    if(!job)return;
    usageKey=key;
    const start=Date.parse(job.startedAt||job.created);
    const clock=(end,position)=>{
      const seconds=Math.max(0,(end-start)/1000);
      const label=job.status==='queued'?'等待':job.startedAt?'执行':'总用时';
      setText(duration,(position?'排队第 '+position+' 位　':'')+
        (Number.isFinite(seconds)?label+' '+seconds.toFixed(1)+' s':''));
    };
    if(!active){clock(Date.parse(job.updated));return;}
    const {signal}=controller=new AbortController();
    async function sample(){
      if(signal.aborted||!dialog.open)return;
      if(!document.hidden){
        let usage;
        try{usage=await loadUsage(doc.id,job.id,signal);}
        catch{/* The queue remains usable even if sampling is unavailable. */}
        if(signal.aborted||!dialog.open)return;
        clock(Date.now(),usage?.position);
        setText(worker,usage?.workerBytes?'任务内存 '+textureSize(usage.workerBytes):'');
        setText(service,usage?.serviceBytes?'服务内存 '+textureSize(usage.serviceBytes):'');
        setText(textures,'视口贴图显存 ≈ '+textureSize(textureUsage().gpu));
      }
      usageTimer=setTimeout(sample,1200);
    }
    void sample();
  }

  function select(id){
    if(selected===id)return;
    selected=id;error.textContent='';
    sync();
  }

  function buildRows(visible){
    rows=new Map(visible.map(job=>{
      const row=document.createElement('li'),button=document.createElement('button');
      const name=document.createElement('span'),revision=document.createElement('small'),time=document.createElement('time'),status=document.createElement('span');
      name.className='task-row-name';status.className='task-row-status';
      name.textContent=job.status==='corrupt'?job.id:job.renderBookmark?.name||taskNames[job.type]||'工程任务';
      name.title=job.renderBookmark?'相机出图 · '+job.renderBookmark.name:name.textContent;
      revision.textContent=Number.isInteger(job.revision)?'r'+job.revision:'';
      const created=Date.parse(job.created);
      if(Number.isFinite(created)){time.dateTime=job.created;time.textContent=taskTime.format(created);time.title=new Date(created).toLocaleString('zh-CN');}
      button.type='button';button.dataset.jobId=job.id;button.onclick=()=>select(job.id);
      button.append(name,revision,time,status);row.append(button);
      return [job.id,{row,button,status}];
    }));
    const focused=list.contains(document.activeElement);
    list.replaceChildren(...[...rows.values()].map(view=>view.row));
    if(focused)(rows.get(selected)?.button||filters.find(button=>button.dataset.taskFilter===filter))?.focus({preventScroll:true});
  }

  function sync(){
    const doc=project();
    trigger.disabled=!doc;
    const records=jobs();
    const running=doc&&(records.find(j=>j.status==='running')||records.find(j=>j.status==='queued'));
    indicator.hidden=!running;
    if(running){
      indicator.dataset.taskId=running.id;
      const stage=taskProgress(running)?.label||renderProgressLabel(running.progress)||running.stage||statusNames[running.status];
      setText(indicator.querySelector('span'),(taskNames[running.type]||'后台任务')+'  '+stage);
      showMeter(meter,running);
    }
    if(!dialog.open)return;
    const queued=records.filter(j=>j.status==='queued').length;
    clearWaiting.hidden=!queued||!['all','active'].includes(filter);
    clearWaiting.disabled=busy();
    setText(clearWaiting,'取消排队 ('+queued+')');
    const plan=jobViews(records,{view:'monitor',filter,selected,revision:doc?.revision});
    const visible=plan.visible.map(index=>records[index]),job=records[plan.selected];
    const key=JSON.stringify(visible.map(job=>job.id));
    selected=job?.id??null;
    if(key!==rowKey){rowKey=key;buildRows(visible);}
    for(const job of visible){
      const view=rows.get(job.id);
      view.button.setAttribute('aria-pressed',String(job.id===selected));
      view.status.dataset.status=job.status;
      const count=taskProgress(job);
      setText(view.status,count?count.value+' / '+count.total:statusNames[job.status]||job.status);
    }
    setText(empty,job?'':'没有符合条件的任务');
    detail.hidden=!job;
    watchUsage(doc,job,plan.active);
    if(shown!==selected){
      shown=selected;logRequest++;log.open=false;logText.textContent=logStatus.textContent='';
    }
    const stale=job&&job.type!=='paint-render'&&job.revision!==doc.revision&&['failed','cancelled','interrupted'].includes(job.status);
    const stageText=job?[plan.retryNotice||(stale?'工程已修改，请按当前版本重新生成':''),
      job.retryOf?'重试任务 r'+job.revision:'',job.error||(plan.active&&renderProgressLabel(job.progress))||job.stage,
      job.progress?.phase==='bake'&&taskProgress(job)?.label].filter(Boolean).join('　'):'';
    const textureSampling=job?.render?.textureSampling;
    setText(stage,textureSampling?.reduced
      ?stageText+' · 贴图已降级至最大 '+textureSampling.atlas.join(' × '):stageText);
    showMeter(progress,job);
    cancelButton.hidden=!plan.active;
    retryButton.hidden=!plan.retry;
    cancelButton.disabled=retryButton.disabled=busy();
    const output=jobViewOutput(job,plan.output);
    download.hidden=!output;
    if(output){download.href=output;download.download=job.type==='paint-render'?renderDownloadFilename(job,doc.name):output.split('/').at(-1);}
    else download.removeAttribute('href');
  }

  async function readLog(){
    const doc=project();
    if(!dialog.open||!log.open||!doc||!selected)return;
    const id=selected,token=++logRequest;
    logStatus.textContent='正在读取…';
    try{
      const result=await loadLog(doc.id,id);
      if(token!==logRequest||!dialog.open)return;
      logText.textContent=result.text;
      logStatus.textContent=result.truncated?'显示日志末尾 32 KiB':result.text?'':'暂无日志';
      logText.scrollTop=logText.scrollHeight;
    }catch(failure){
      if(token===logRequest&&dialog.open)logStatus.textContent=failure.message;
    }
  }

  function setFilter(value){
    filter=value;
    for(const option of filters)option.setAttribute('aria-pressed',String(option.dataset.taskFilter===filter));
    sync();
  }
  for(const button of filters)button.onclick=()=>setFilter(button.dataset.taskFilter);
  const act=async action=>{
    const job=jobs().find(value=>value.id===selected);
    if(!job||busy())return;
    error.textContent='';
    return await action(job,error);
  };
  cancelButton.onclick=()=>act(cancel);
  clearWaiting.onclick=async()=>{
    const ids=jobs().filter(j=>j.status==='queued').map(j=>j.id);
    if(!ids.length||busy()||!confirm('取消本工程的 '+ids.length+' 个排队任务？已经开始的任务会继续运行。'))return;
    error.textContent='';
    await cancelWaiting(ids,error);
  };
  retryButton.onclick=async()=>{
    const next=await act(retry);
    if(!next||!dialog.open)return;
    if(filter!=='all')setFilter('all');
    select(next.id);
  };
  function open(jobId){
    if(!project()||!canOpen())return;
    if(jobId){
      selected=jobId;
      if(filter!=='all'&&filter!=='active')setFilter('active');
    }else{
      const menu=trigger.closest('details');
      menu.open=false;menu.querySelector('summary')?.focus();
    }
    error.textContent='';
    dialog.showModal();
    sync();
  }
  trigger.onclick=()=>open();
  indicator.onclick=()=>open(indicator.dataset.taskId);
  dialog.addEventListener('close',()=>{if(!dialog.open){stopUsage();logRequest++;shown=null;rowKey='';}});
  document.getElementById('close-task-monitor').onclick=()=>dialog.close();
  log.ontoggle=()=>{if(log.open)void readLog();};
  byId('-refresh-log').onclick=()=>void readLog();
  return {sync};
}
