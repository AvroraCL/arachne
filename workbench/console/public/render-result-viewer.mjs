import {renderProgressLabel} from './render-progress-ui.mjs';
import {renderOutputLabel} from './render-output-ui.mjs';

function duration(ms){
  const s=Math.max(0,Math.floor(ms/1000));
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n=>String(n).padStart(2,'0')).join(':');
}

export function renderPhase(job){
  const p=job.progress;
  if(job.status==='queued')return '等待渲染';
  if(job.status!=='running')return '';
  if(p?.phase==='bake')return '合成贴图 '+p.completed+' / '+p.total;
  return renderProgressLabel(p)||job.stage||'准备场景';
}

export function createRenderViewer(dialog){
  const el=name=>dialog.querySelector('#paint-render-'+name);
  const image=el('image'),area=image.parentElement,empty=el('placeholder'),stats=el('samples');
  const history=el('history'),tasks=el('tasks'),fit=el('fit'),actual=el('actual'),zoom=el('zoom');
  let key,job,controller,timer,blob,tag,frame,baseline,eta,scale=null,x=0,y=0,drag;
  function showTasks(open){
    tasks.hidden=!open;
    history.setAttribute('aria-expanded',String(open));
  }
  history.onclick=()=>showTasks(tasks.hidden);
  function ratio(){
    return scale??Math.min(area.clientWidth/image.naturalWidth,area.clientHeight/image.naturalHeight);
  }
  function layout(){
    fit.disabled=actual.disabled=image.hidden||!image.naturalWidth;
    if(fit.disabled){zoom.textContent='';return;}
    const k=ratio(),w=image.naturalWidth*k,h=image.naturalHeight*k;
    const bound=(v,size,box)=>Math.sign(v)*Math.min(Math.abs(v),Math.max(0,(size-box)/2));
    x=bound(x,w,area.clientWidth);y=bound(y,h,area.clientHeight);
    Object.assign(image.style,{width:w+'px',height:h+'px',transform:'translate('+(x-w/2)+'px,'+(y-h/2)+'px)'});
    zoom.textContent=Math.round(k*100)+'%';
  }
  function reset(k=null){scale=k;x=y=0;layout();}
  new ResizeObserver(layout).observe(area);
  const retry=document.createElement('button');retry.type='button';retry.textContent='重新加载';
  retry.onclick=()=>{
    if(!job?.renderUrl)return;
    empty.hidden=true;image.src=job.renderUrl;
  };
  image.onload=()=>{
    if(!image.hasAttribute('src'))return;
    image.hidden=false;empty.hidden=true;layout();
  };
  image.onerror=()=>{
    if(!job?.renderUrl||image.getAttribute('src')!==job.renderUrl)return;
    image.hidden=true;empty.hidden=false;empty.replaceChildren('无法读取渲染图像 ',retry);layout();
  };
  fit.onclick=()=>reset();
  actual.onclick=()=>reset(1);
  image.ondblclick=()=>reset(scale===1?null:1);
  dialog.addEventListener('keydown',event=>{
    if(event.target.closest('input,select,textarea')||event.ctrlKey||event.altKey||event.metaKey)return;
    if(event.key==='Home'||event.key==='1'){
      event.preventDefault();reset(event.key==='1'?1:null);
    }
  });
  area.addEventListener('wheel',event=>{
    if(image.hidden||!image.naturalWidth)return;
    event.preventDefault();
    const rect=area.getBoundingClientRect(),prev=ratio();
    scale=Math.max(.02,Math.min(32,prev*Math.exp(-event.deltaY*(event.deltaMode ? .05 : .0015))));
    const shift=(p,offset)=>p-(p-offset)*scale/prev;
    x=shift(event.clientX-rect.left-rect.width/2,x);y=shift(event.clientY-rect.top-rect.height/2,y);
    layout();
  },{passive:false});
  area.onpointerdown=e=>{
    if(image.hidden||e.button>1)return;
    e.preventDefault();area.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x:e.clientX-x,y:e.clientY-y};
  };
  area.onpointermove=e=>{
    if(e.pointerId===drag?.id){x=e.clientX-drag.x;y=e.clientY-drag.y;layout();}
  };
  area.onlostpointercapture=()=>{drag=null;};

  function updateStats(){
    if(!job){stats.textContent='';return;}
    const active=job.status==='running',p=job.progress;
    const begin=Date.parse(job.startedAt),end=active?Date.now():Date.parse(job.updated);
    const items=['r'+job.revision,job.renderBookmark?.name,job.paintSettings?.viewLayer];
    if(Number.isFinite(begin)&&Number.isFinite(end))items.push('用时 '+duration(end-begin));
    if(active&&p?.phase==='sample'){
      if(!baseline||p.sample<baseline.sample){baseline={sample:p.sample,time:end};eta=null;}
      const elapsed=end-baseline.time;
      if(p.sample>baseline.sample&&elapsed>=1500&&p.sample!==baseline.last){
        eta=end+(p.total-p.sample)*elapsed/(p.sample-baseline.sample);
        baseline.last=p.sample;
      }
      if(eta>end)items.push('预计采样剩余 '+duration(eta-end));
    }
    items.push(renderPhase(job));
    if(frame&&active)items.push('预览 '+frame+' 次');
    if(active&&job.paintSettings?.width&&job.paintSettings.height)
      items.push(job.paintSettings.width+' × '+job.paintSettings.height);
    if(job.render)items.push(job.render.resolution.join(' × '),job.render.samples+' 次采样',job.render.oidn?'OIDN':'');
    if(job.status==='completed'&&job.renderUrl)items.push(renderOutputLabel(job));
    const text=items.filter(Boolean).join('　│　');
    if(stats.textContent!==text)stats.textContent=text;
  }
  function release(){
    if(blob)URL.revokeObjectURL(blob);
    blob=tag=frame=null;
  }
  async function poll(url,signal){
    try{
      if(document.hidden||job.progress?.phase==='bake')return;
      const response=await fetch(url,{signal,cache:'no-store',headers:tag?{'If-None-Match':tag}:{}});
      if(response.status!==200||signal.aborted)return;
      const next=URL.createObjectURL(await response.blob());
      try{
        const decoded=new Image();decoded.src=next;await decoded.decode();
        if(signal.aborted)return;
        const band=response.headers.get('X-Render-Band');
        release();blob=next;tag=response.headers.get('ETag');
        frame=(band?'分区 '+band+' · ':'')+response.headers.get('X-Render-Sample');
        image.alt='当前渲染预览';
        image.title='实时预览 '+decoded.naturalWidth+' × '+decoded.naturalHeight+'，完成后显示原图';
        image.src=next;image.hidden=false;empty.hidden=true;
        updateStats();
      }finally{if(blob!==next)URL.revokeObjectURL(next);}
    }catch(e){if(!signal.aborted)console.debug('等待下一帧',e);}
    finally{if(!signal.aborted)timer=setTimeout(()=>poll(url,signal),document.hidden?1500:500);}
  }
  let clock;
  function stop(){
    controller?.abort();controller=null;clearTimeout(timer);clearInterval(clock);
    release();key=job=baseline=eta=drag=null;
    image.hidden=true;image.removeAttribute('src');image.removeAttribute('title');empty.hidden=false;reset();
  }
  dialog.addEventListener('close',()=>{if(!dialog.open)stop();});
  function show(project,selected,result,notice){
    const running=selected?.status==='running';
    const token=[project,selected?.id,selected?.status,result?.renderUrl].join('/');
    if(token!==key){
      const keep=job?.id===selected?.id&&blob&&result;
      const prior=keep&&scale!==null?{width:image.naturalWidth*scale,x,y}:null;
      stop();key=token;job=selected;
      if(result){
        image.alt='工程修订 r'+result.revision+' 的渲染结果';
        if(prior)image.addEventListener('load',()=>{
          if(key===token){scale=prior.width/image.naturalWidth;x=prior.x;y=prior.y;layout();}
        },{once:true});
        image.src=result.renderUrl;empty.hidden=true;
      }else if(running){
        clock=setInterval(updateStats,1000);
        if(!selected.extensionRenderer&&selected.type==='paint-render'){
          controller=new AbortController();
          poll('/api/projects/'+project+'/jobs/'+selected.id+'/preview',controller.signal);
        }
      }
    }
    job=selected;
    if(!empty.hidden&&!result)empty.textContent=running?
      [selected.progress?.phase==='bake'?selected.stage:'',selected.extensionRenderer?'等待插件出图':'等待首帧'].filter(Boolean).join('\n'):notice;
    updateStats();
  }
  return {show,showTasks};
}
