import {renderPngSpaces,fillPngSpaceSelect} from './render-limits.mjs';
import {defaultExrSpace,exrSpaces,fillExrSpaceSelect} from './render-exr-color.mjs';
import {renderProgressLabel} from './render-progress-ui.mjs';
import {renderFormatLabel,renderOutputId,showRenderDownload,showRenderPassDownload,showCompositor} from './render-output-ui.mjs';
import {renderRegionPixels} from './render-region.mjs';
import {setSelectValue} from './paint-select.mjs';
import {processRenderOptions,renderSamplePercent} from './uv-selection-geometry.mjs';
import {jobViews} from './job-views.mjs';
import {createRenderViewer} from './render-result-viewer.mjs';

const statusLabels={queued:'排队中',running:'渲染中',completed:'已完成',cancelled:'已取消',failed:'失败',interrupted:'已中断'};
const framingLabel={auto:'完整模型',viewport:'当前视口',saved:'工程渲染相机'};

export function pendingRenderFor(jobs,revision,settings){
  jobs=jobs.filter(job=>!job.extensionRenderer);
  if(!jobs.length)return undefined;
  const target=processRenderOptions({operation:'pendingJob',revision,settings,
    jobs:jobs.map(({type,revision,status,renderBookmark,paintSettings})=>
      ({type,revision,status,bookmarked:Boolean(renderBookmark),settings:paintSettings}))});
  return target===null?undefined:jobs[target];
}

export function createPaintRenderResults({read,run,post,settings,captureRenderSettings,openSettings,openExport}){
  const $=id=>document.getElementById(id),dialog=$('paint-render-dialog'),error=$('paint-render-error');
  const list=$('paint-render-list'),info=$('paint-render-info'),viewer=createRenderViewer(dialog);
  const download=$('paint-render-download'),report=$('paint-render-report'),log=$('paint-render-log');
  const passes=$('paint-render-passes'),format=$('paint-render-format');
  const pngSpace=$('paint-render-png-space');fillPngSpaceSelect(pngSpace);
  const space=$('paint-render-space');fillExrSpaceSelect(space);format.onchange=()=>sync();
  const start=$('start-paint-render'),cancel=$('cancel-paint-render'),retry=$('retry-paint-render');
  const background=$('render-background-status'),backgroundText=background.querySelector('span');
  let projectId=null,selectedId=null,pending=false,listKey='',backgroundJob=null;

  function syncBackground(doc,jobs,plan){
    const job=plan&&jobs[plan.index];
    backgroundJob=job?{projectId:doc.id,id:job.id,type:job.type,others:plan.others}:null;
    background.hidden=!job;
    if(job)showBackgroundProgress(job,plan.percent,plan.others);
  }

  function showBackgroundProgress(job,percent,others){
    const title=job.type==='paint-export'?'导出':'渲染',progress=job.progress;
    const text=percent!==null?title+' '+percent+'%':job.status==='queued'?title+'排队中':title+'中';
    if(backgroundText.textContent!==text)backgroundText.textContent=text;
    background.title=[title+' r'+job.revision,renderProgressLabel(progress)||job.stage||statusLabels[job.status],
      others>0?'另外 '+others+' 个任务等待':null].filter(Boolean).join('，');
    background.setAttribute('aria-label',text+' · 查看任务');
    background.toggleAttribute('data-sampling',percent!==null);
    if(percent!==null)background.style.setProperty('--render-progress',String(percent/100));
    else background.style.removeProperty('--render-progress');
  }

  function syncProgress(job){
    if(dialog.open){sync();return;}
    if(backgroundJob?.id!==job.id)return;
    const {phase,sample,total}=job.progress;
    showBackgroundProgress(job,phase==='sample'?renderSamplePercent(sample,total):null,backgroundJob.others);
  }

  function sync(){
    const {doc,jobs,busy}=read();
    if(projectId!==doc?.id){projectId=doc?.id;selectedId=null;error.textContent='';}
    const plan=jobViews(jobs,{view:'render',selected:selectedId,project:Boolean(doc),details:dialog.open});
    syncBackground(doc,jobs,plan.background);
    if(!dialog.open)return;
    const selected=jobs[plan.selected],result=plan.result===plan.selected?selected:null;
    const values=settings(),blocked=busy||pending;
    const framing=framingLabel[values.framing];
    const region=renderRegionPixels(doc?.paint.renderRegion,values.width,values.height);
    $('paint-render-summary').textContent=`${values.width} × ${values.height}　${values.samples} 次采样　${framing}`+
      (values.multilayer&&format.value.startsWith('exr')?'　多层 EXR':'')+
      (region?`　${region.crop?'裁切':'区域渲染'} ${region.output.join(' × ')}`:'');
    pngSpace.closest('label').hidden=!format.value.startsWith('png');
    start.disabled=format.disabled=pngSpace.disabled=space.disabled=!doc||blocked;space.closest('label').hidden=format.value.startsWith('png');
    start.textContent=plan.pending?'加入渲染队列':'渲染当前修订';
    cancel.hidden=!plan.active;cancel.disabled=blocked;
    // The job plan already excludes active retries of this exact snapshot.
    retry.hidden=!plan.retry||!!selected?.extensionRenderer;retry.disabled=blocked;
    const progress=plan.active?selected.progress:null;
    const detail=selected?[
      selected.paintSettings?.viewLayer,selected.renderBookmark?.name,
      selected.extensionRenderer&&plan.retry?'请从插件重新提交渲染':plan.retryNotice,
      `r${selected.revision}　${renderProgressLabel(progress)||selected.stage||statusLabels[selected.status]}`,
      selected.render?.extension?`${selected.render.extension}　${selected.render.resolution.join(' × ')}`:
      selected.render?`路径追踪　${selected.render.resolution.join(' × ')}　${selected.render.samples} 次采样`:selected.cycles?`${selected.cycles.device}　${selected.cycles.resolution.join(' × ')}　${selected.cycles.samples} 次采样`:selected.error,
      selected.render?`${renderFormatLabel(selected.render.fileFormat)}　${selected.render.bitDepth} 位${selected.render.fileFormat==='OPEN_EXR'?'浮点':''}`:
        selected.cycles?.render_effective?.bitDepth?`${renderFormatLabel(selected.cycles.render_effective.fileFormat)}　${selected.cycles.render_effective.bitDepth} 位`:'',
      selected.paintSettings?.multilayer?'多层 EXR　深度 / 法线 / 主灯遮挡 / 物体与材质 ID':'',
      selected.render?.pngSpace?renderPngSpaces[selected.render.pngSpace]:'',
      selected.render?.colorInteropID?exrSpaces[selected.render.colorInteropID]?.label:'',
      selected.cycles?.gpu_fallback?'已从 GPU 切换至 CPU':'',
      selected.render?.oidn?'已使用 OIDN 降噪':'',
      selected.render?.textureSampling?.reduced
        ?'受设备或内存预算限制，实际贴图最大尺寸 '+selected.render.textureSampling.atlas.join(' × '):'',
    ].filter(Boolean).join('\n'):selectedId?'所选出图任务已不可用，请从任务记录选择其他结果。':'渲染会使用工程当前的模型、材质和 4K 贴图。';
    if(info.textContent!==detail)info.textContent=detail;
    log.hidden=!selected;
    if(selected)log.href=`/api/projects/${projectId}/jobs/${selected.id}/files/run.log`;
    viewer.show(projectId,selected,result,detail);
    download.hidden=report.hidden=!result;
    showRenderPassDownload(passes,result);
    showCompositor($('open-compositor'),projectId,result,jobs);
    if(result){
      showRenderDownload(download,result,doc.name);
      report.href=result.validationUrl;
    }else{download.removeAttribute('href');report.removeAttribute('href');}
    const visible=plan.visible.map(index=>jobs[index]);
    const key=JSON.stringify([selected?.id,visible.map(job=>[job.id,job.status])]);
    if(listKey!==key){
      listKey=key;
      const focused=list.contains(document.activeElement)?document.activeElement.dataset.job:null;
      list.replaceChildren(...visible.map(job=>{
        const button=document.createElement('button');
        button.type='button';button.dataset.job=job.id;
        button.setAttribute('aria-pressed',String(job.id===selected?.id));
        const label=document.createElement('span'),when=document.createElement('small');
        label.textContent=[job.type==='paint-export'?'交付':'',job.extensionRenderer?.id,job.paintSettings?.viewLayer,job.renderBookmark?.name,`r${job.revision}`,statusLabels[job.status]||job.status].filter(Boolean).join('　');
        when.textContent=renderOutputId(job)+'　'+new Date(job.created).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
        button.append(label,when);
        button.onclick=()=>{selectedId=job.id;error.textContent='';sync();};
        return button;
      }));
      if(focused)[...list.children].find(button=>button.dataset.job===focused)?.focus();
    }
  }
  async function act(action){
    if(pending)return;
    pending=true;error.textContent='';sync();
    try{await run(action,error);}finally{pending=false;sync();}
  }
  start.onclick=()=>act(async()=>{
    const {doc,jobs}=read();
    const output=format.value.startsWith('png')?{fileFormat:'PNG',bitDepth:format.value==='png16'?16:8}:
      {fileFormat:'OPEN_EXR',bitDepth:format.value==='exr32'?32:16};
    const requested={...captureRenderSettings(),...output};
    if(output.fileFormat!=='OPEN_EXR')delete requested.multilayer;
    if(format.value.startsWith('png')&&pngSpace.value!=='srgb')requested.pngSpace=pngSpace.value;
    else delete requested.pngSpace;
    if(format.value.startsWith('png')||space.value===defaultExrSpace)delete requested.exrSpace;
    else requested.exrSpace=space.value;
    const existing=pendingRenderFor(jobs,doc.revision,requested);
    const job=existing||await post('render',{requestId:crypto.randomUUID(),settings:requested});
    if(doc.id===read().doc?.id)selectedId=job.id;
  });
  function actOnSelection(action){
    const {doc,jobs}=read();
    const plan=jobViews(jobs,{view:'render',selected:selectedId,project:Boolean(doc),details:true});
    if(plan.selected!==null)return act(()=>action(jobs[plan.selected].id));
  }
  cancel.onclick=()=>actOnSelection(jobId=>post('render-cancel',{jobId}));
  retry.onclick=()=>actOnSelection(async jobId=>{
    const job=await post('render-retry',{jobId,requestId:crypto.randomUUID()});
    selectedId=job.id;
  });
  function open(jobId){
    if(!read().doc||dialog.open)return;
    selectedId=jobId??null;
    $('open-paint-render').closest('details').open=false;
    const preferences=settings();
    setSelectValue(format,preferences.fileFormat==='OPEN_EXR'?(preferences.bitDepth===32?'exr32':'exr16'):preferences.bitDepth===16?'png16':'png');
    setSelectValue(pngSpace,preferences.pngSpace??'srgb');
    setSelectValue(space,preferences.exrSpace??defaultExrSpace);
    viewer.showTasks(false);
    dialog.showModal();sync();
  }
  $('open-paint-render').onclick=()=>open();
  background.onclick=()=>{
    if(!backgroundJob||backgroundJob.projectId!==read().doc?.id)return;
    if(backgroundJob.type==='paint-export'){openExport();return;}
    open(backgroundJob.id);
  };
  $('close-paint-render').onclick=()=>dialog.close();
  $('paint-render-settings').onclick=()=>{dialog.close();openSettings();};
  return {sync,syncProgress,open};
}
