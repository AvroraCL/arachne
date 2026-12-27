import {projectDocument} from './material-focus.mjs';
import {textureExportPresets} from './texture-export-presets.mjs';
import {setupViewLayerDialog} from './render-view-layer-dialog.mjs';
import {setupRenderCameraBatch} from './render-camera-batch.mjs';
import {paintChannels,channelSpecs} from './paint-channels.mjs';
import {jobViews} from './job-views.mjs';
import {deliveryEditorValues,captureDeliverySettings,sameDeliveryCamera} from './paint-delivery-options.mjs';
import {createPaintRenderResults} from './paint-render-results.mjs';
import {renderProgressLabel} from './render-progress-ui.mjs';
import {renderRegionPixels} from './render-region.mjs';
import {renderFormatLabel} from './render-output-ui.mjs';
import {syncSelectMenu} from './paint-select.mjs';
import {setupPaintRenderSettings} from './paint-render-settings.mjs';
import {previewState,isPreview,previewLabel,exportLabels,isPaintExport} from './paint-delivery-jobs.mjs';

const $=id=>document.getElementById(id);

export function setupPaintDelivery({
  read,areas,deliveryViewport,visibleDeliveryCamera,canOpen,maskOpen,
  run,command,api,post,renderTexture,syncMonitor,element
}){
  const project=()=>read().doc;
  const renderResultsListeners=new Set();
  let approvedPreviewId=null,approvedRenderSettings=null,pendingBackupId=null;

  function currentPreviewId(){
    const {doc,jobs}=read();
    return previewState(doc,jobs).ready?.id;
  }
  function clearApproval(){
    approvedPreviewId=null;
    approvedRenderSettings=null;
  }
  function checkApprovedCamera(readCamera){
    if(approvedPreviewId&&approvedRenderSettings?.camera&&visibleDeliveryCamera()&&
       !sameDeliveryCamera(approvedRenderSettings.camera,readCamera())){
      clearApproval();
      renderJobs();
    }
  }

  const {
    renderSettingsBridge,deliveryControls,texturePresetControl,syncDeliveryControls,
    syncDeliveryPreferences,workingDeliveryPreferences,effectiveDeliveryPreferences,captureRenderSettings
  }=setupPaintRenderSettings({
    project,areas,deliveryViewport,visibleDeliveryCamera,run,command,clearApproval,renderJobs
  });
  const paintRenderResults=createPaintRenderResults({
    read,run,post,settings:()=>deliveryEditorValues(effectiveDeliveryPreferences()),
    camera:()=>{
      const {width,height,samples,camera,maxBounces,transparent,device,oidn}=captureRenderSettings();
      return {width,height,samples,camera,maxBounces,transparent,device,...oidn&&{oidn}};
    },
    openSettings:()=>$('open-render-settings').click(),openExport:()=>$('open-delivery').click()
  });
  const viewLayers=setupViewLayerDialog({project,canOpen,run,command,api,settings:captureRenderSettings});
  const cameraBatch=setupRenderCameraBatch({
    read:project,canOpen,
    settings:()=>captureDeliverySettings({...effectiveDeliveryPreferences(),framing:'auto'}),
    submit:(id,request,error)=>run(()=>api('/api/projects/'+id+'/paint/render-batch',request),error),
    onSubmitted:()=>$('open-task-monitor').click()
  });
  const renderResultsBridge={
    read:()=>{const {doc,jobs}=read();return {doc,jobs};},openJobs:paintRenderResults.open,
    subscribe(listener){renderResultsListeners.add(listener);return ()=>renderResultsListeners.delete(listener);}
  };

  function refreshComparison(available){
    const select=$('compare-preview'),selectedId=select.value;
    const keys=['',...available.map(j=>j.id)];
    if(keys.length!==select.options.length||keys.some((key,i)=>select.options[i].value!==key)){
      select.replaceChildren(new Option('版本对照',''),...available.map(j=>
        new Option(`${previewLabel(j)} r${j.revision}　${new Date(j.created).toLocaleTimeString()}`,j.id)));
      select.value=keys.includes(selectedId)?selectedId:'';
    }
    select.disabled=!available.length;
    syncSelectMenu(select);
  }
  const deliveryJobs=()=>read().jobs.filter(job=>isPreview(job)||isPaintExport(job));
  function renderJobs(){
    const {doc,jobs}=read();
    const {available,ready}=previewState(doc,jobs);
    refreshComparison(available);
    const production=deliveryJobs();
    const j=available[0],active=production.find(job=>['queued','running'].includes(job.status));
    const building=active&&isPreview(active)?active:null;
    $('preview-state').textContent=building?`正在生成 ${previewLabel(building)} r${building.revision}`:
      j?.revision===doc.revision?`${previewLabel(j)} r${j.revision}　${ready?'可确认交付':'仅供定位'}`:j?`${previewLabel(j)} r${j.revision}　待重烘焙`:'未烘焙 4K';
    $('preview-state').dataset.stale=String(j?.revision!==doc.revision);
    $('preview').disabled=!!active;
    renderDelivery(j,ready,active,active||production[0]);
    renderPaintBackups();
    paintRenderResults.sync();
    syncMonitor();
    cameraBatch.sync();viewLayers.sync();
    for(const listener of renderResultsListeners)listener();
    void renderTexture(available);
  }
  function renderSamplingProgress(patches){
    const {jobs}=read();
    let renderChanged=false;
    for(const patch of patches){
      const job=jobs.find(item=>item.id===patch.id);
      if(job.type==='paint-render'||job.type==='paint-export'){
        paintRenderResults.syncProgress(job);
        renderChanged=true;
      }
    }
    if($('delivery-dialog').open){
      const active=deliveryJobs().find(j=>['queued','running'].includes(j.status));
      if(active)showTask(active,active);
    }
    syncMonitor();
    if(renderChanged)for(const listener of renderResultsListeners)listener();
  }

  function showTask(last,active,notice){
    const task=last?[`r${last.revision}　${exportLabels[last.type]||previewLabel(last)}　${last===active&&renderProgressLabel(last.progress)||last.stage}`,
      last.error,notice].filter(Boolean).join('　'):'';
    if($('task').textContent!==task)$('task').textContent=task;
  }

  function renderPaintBackups(){
    const {doc,jobs}=read();
    const backups=jobs.filter(job=>job.type==='paint-backup');
    const active=backups.find(job=>['queued','running'].includes(job.status));
    const pending=backups.find(job=>job.id===pendingBackupId);
    const latest=pending?.status==='completed'&&pending.archiveUrl?pending:backups.find(job=>job.status==='completed'&&job.archiveUrl);
    const start=$('create-paint-backup'),download=$('download-paint-backup'),log=$('paint-backup-log');
    start.disabled=!!active;
    start.querySelector('span').textContent=active?'正在导出…':'导出工程文件 (.arcd)';
    download.hidden=!latest;
    if(latest){
      const safeName=doc.name.replace(/[\\/:*?"<>|]+/g,'-');
      download.href=latest.archiveUrl;
      download.download=safeName+'-r'+latest.revision+'.arcd';
      download.querySelector('span').textContent='下载工程文件　r'+latest.revision;
      download.title=latest.portable?'含原模型、图层和素材，可在另一台电脑恢复':'恢复时需要本机原登记模型';
    }
    const failed=backups[0]&&['failed','cancelled','interrupted'].includes(backups[0].status)?backups[0]:null;
    log.hidden=!failed;
    if(failed)log.href='/api/projects/'+doc.id+'/jobs/'+failed.id+'/files/run.log';
    if(!pending||['queued','running'].includes(pending.status))return;
    pendingBackupId=null;
    if(pending.status==='completed'&&pending.archiveUrl){
      download.click();
      $('status').textContent='工程文件已生成，可在文件菜单重新下载';
    }else $('status').textContent=pending.error||pending.stage;
  }

  function renderDelivery(j,ready,active,last){
    const {doc,jobs}=read();
    const revision=doc.revision;
    const choose=$('delivery-preview-slot'),slots=[projectDocument(doc).source.material,...Object.keys(j?.textureSetBakes??{})];
    const slotKey=JSON.stringify([doc.id,slots]);
    if(choose.dataset.slots!==slotKey){
      const selected=choose.dataset.project===doc.id&&choose.value;
      choose.replaceChildren(...slots.map(name=>new Option(name,name)));
      choose.value=slots.includes(selected)?selected:slots[0];
      choose.dataset.slots=slotKey;choose.dataset.project=doc.id;syncSelectMenu(choose);
    }
    choose.closest('label').hidden=slots.length<2;
    const secondary=Object.hasOwn(j?.textureSetBakes??{},choose.value)?j.textureSetBakes[choose.value]:null,r=secondary?.report??j?.paintReport;
    const setBase=secondary?'/api/projects/'+doc.id+'/jobs/'+j.id+'/files/paint/'+secondary.directory+'/':null;
    if($('delivery-dialog').open)syncDeliveryControls();
    if(approvedPreviewId!==ready?.id)clearApproval();
    $('approved').checked=!!approvedPreviewId;
    $('approved').disabled=!ready||!!active;
    $('delivery').disabled=!approvedPreviewId||!approvedRenderSettings||!!active;
    $('export-textures').disabled=!ready||!!active;
    $('export-glb').disabled=!ready||!!active;
    $('export-glb').title='导出建模结果，纯色通道自动使用材质参数';
    $('delivery-atlas-hint').hidden=!Object.values(projectDocument(doc).paint.textureLayout??{}).some(s=>s.tiles?.length);
    const scope=$('delivery-set-scope');
    scope.hidden=!Object.keys(projectDocument(doc).paint.textureSets??{}).length;
    if(!scope.hidden){
      const unused=ready?.unusedTextureSets??[];
      const total=1+Object.keys(projectDocument(doc).paint.textureSets).length;
      scope.textContent=unused.length?
        `导出 ${total-unused.length} 套纹理。${unused.length} 套未指派的材质保留在工程中，重新指派后可烘焙。`:
        `共 ${total} 套纹理。贴图 ZIP 按材质槽分目录，GLB 和正式出图使用已指派的槽。`;
      scope.title=unused.join('、');
    }
    for(const select of [$('delivery-texture-preset'),$('delivery-glb-size')]){
      select.disabled=isPaintExport(active);
      syncSelectMenu(select);
    }
    for(const control of [...Object.values(deliveryControls),$('delivery-format')]){
      control.disabled=active?.type==='paint-export';syncSelectMenu(control);
    }
    const renderValues=deliveryEditorValues(effectiveDeliveryPreferences());
    const renderDetail=renderValues.fileFormat==='OPEN_EXR'?renderFormatLabel(renderValues.fileFormat)+' '+(renderValues.bitDepth??16)+' 位 + PNG 预览':'PNG 8 位';
    const region=renderRegionPixels(doc.paint.renderRegion,renderValues.width,renderValues.height);
    $('delivery-render-hint').textContent=(renderValues.framing==='saved'?'使用工程渲染相机。':
      approvedRenderSettings?.camera?'已固定确认时的三维视角。':renderValues.framing==='viewport'?'使用当前三维视角。':'自动取景。')+
      ` ${renderValues.samples} 次采样　${renderDetail}`+(region?`　${region.crop?'裁切':'区域渲染'} ${region.output.join(' × ')}`:'');
    $('delivery-revision').textContent='当前修订 r'+revision;
    $('delivery-preview').textContent=ready?`4K　r${revision}　原 UV 已校验`:j?
      `${previewLabel(j)}　r${j.revision}　交付需要当前修订的 4K 预览`:'先生成当前修订的 4K 预览';
    $('diagnostics').textContent=r?`局部涂装写入 ${r.writtenTexels.toLocaleString()}　共享 UV 冲突 ${r.conflictTexels.toLocaleString()}　保护区写入 ${r.protectedTexelsWritten}`:'';
    $('delivery-preview-button').disabled=!!active;
    const previewKey=JSON.stringify([j?.id,choose.value]);
    if($('delivery-channels').dataset.job!==previewKey){
      $('delivery-channels').dataset.job=previewKey;
      const [width,height]=r?.resolution||[];
      $('delivery-channels').replaceChildren(...[
        ...paintChannels.map(k=>[channelSpecs[k].name,setBase?setBase+channelSpecs[k].file:k==='color'?j?.colorUrl:j?.materialUrls?.[k]])
      ].map(([label,url])=>{
        const node=url?deliveryLink('',url):element('span');
        if(url){
          const thumb=element('img');Object.assign(thumb,{src:url,alt:'',loading:'lazy',decoding:'async'});node.append(thumb);
        }
        node.append(element('span',label),element('small',url?`${width}×${height}`:'待生成'));return node;
      }));
      $('delivery-reference').replaceChildren(...(j?[deliveryLink('写入诊断图',setBase?setBase+'coverage.png':j.coverageUrl),deliveryLink('预览校验报告',setBase?setBase+'report.json':j.validationUrl)]:[]));
    }
    const exportRetry=!active&&isPaintExport(last)&&last.revision===revision&&['failed','cancelled','interrupted'].includes(last.status)
      ?jobViews([last],{view:'monitor',filter:'stopped',revision}):null;
    showTask(last,active,exportRetry?.retryNotice);
    $('cancel').hidden=!active;
    $('retry-preview').hidden=!!active||!isPreview(last||{})||last.revision!==revision||
      !['failed','cancelled','interrupted'].includes(last.status);
    $('retry-preview').dataset.job=$('retry-preview').hidden?'':last.id;
    $('retry-export').hidden=!exportRetry?.retry;
    $('retry-export').dataset.job=$('retry-export').hidden?'':last.id;
    $('log').hidden=!last;
    if(last){$('log').href='/api/projects/'+doc.id+'/jobs/'+last.id+'/files/run.log';$('log').target='_blank';}
    const delivered=jobs.find(j=>j.type==='paint-export'&&j.packageUrl&&j.status==='completed');
    const textures=jobs.find(j=>j.type==='paint-texture-export'&&j.packageUrl&&j.status==='completed');
    const model=jobs.find(j=>j.type==='paint-glb-export'&&j.glbUrl&&j.status==='completed');
    const deliveryKey=[delivered?.id,textures?.id,model?.id].join(':');
    if($('downloads').dataset.job!==deliveryKey){
      $('downloads').dataset.job=deliveryKey;
      const entries=[];
      if(model)entries.push(Object.assign(link('模型 GLB　r'+model.revision,model.glbUrl),
        {download:'Arachne-r'+model.revision+'.glb'}));
      if(model?.udimAtlases?.length)entries.push(atlasDetails(model));
      if(textures){
        const packed=textureExportPresets[textures.texturePreset]?.files;
        entries.push(Object.assign(link('工程与贴图 ZIP　r'+textures.revision+(packed?'　'+textureExportPresets[textures.texturePreset].label:''),
          textures.packageUrl),{download:'Arachne-r'+textures.revision+'-'+(packed?textures.texturePreset:'textures')+'.zip'}));
      }
      if(delivered){
        const name=`Arachne-r${delivered.revision}`;
        entries.push(Object.assign(link('交付 ZIP　r'+delivered.revision,delivered.packageUrl),{download:name+'.zip'}));
        if(delivered.glbUrl)entries.push(Object.assign(link('模型 GLB',delivered.glbUrl),{download:name+'.glb'}));
        if(delivered.udimAtlases?.length)entries.push(atlasDetails(delivered));
        if(delivered.materialUrl)entries.push(deliveryLink('材质清单',delivered.materialUrl));
        if(delivered.renderUrl)entries.push(deliveryLink('渲染 PNG',delivered.renderUrl));
        if(delivered.render?.textureSampling?.reduced)
          entries.push(element('span','贴图已降级至最大 '+delivered.render.textureSampling.atlas.join(' × ')));
        if(delivered.outputUrl)entries.push(Object.assign(link('OpenEXR',delivered.outputUrl),{download:name+'.exr'}));
        if(delivered.passesUrl)entries.push(Object.assign(link('通道 EXR',delivered.passesUrl),{download:name+'-Passes.exr'}));
        entries.push(deliveryLink('交付校验报告',delivered.validationUrl));
      }
      $('downloads').replaceChildren(...(entries.length?entries:[element('small','尚无导出')]));
    }
  }
  function atlasDetails(job){
    const panel=element('details');
    panel.className='delivery-atlases';
    panel.append(element('summary','UDIM 图集尺寸'));
    for(const {material,grid:[x,y],tileSize,folded} of job.udimAtlases){
      const row=element('div');
      row.append(element('strong',material),element('span',x*tileSize+' × '+y*tileSize+' px'),
        element('span',x+' 列 '+y+' 行'+(folded?'，紧凑排列':'')),element('span','每块 '+tileSize+' px'));
      panel.append(row);
    }
    return panel;
  }
  function link(text,url){
    const node=element('a',text);
    node.href=url;
    return node;
  }
  function deliveryLink(text,url){
    const node=link(text,url);node.target='_blank';return node;
  }

  $('create-paint-backup').onclick=()=>run(async()=>{
    const job=await post('backup',{requestId:crypto.randomUUID()});
    pendingBackupId=job.id;
    $('status').textContent='正在导出工程文件…';
  });

  $('open-delivery').onclick=()=>{
    if(maskOpen())return;
    if(areas()?.strokeSaveStatus().some(item=>item.pending)){
      $('status').textContent='请先保存或放弃待保存的笔触，再导出工程';
      return;
    }
    syncDeliveryControls();$('delivery-dialog').showModal();
  };
  $('close-delivery').onclick=()=>$('delivery-dialog').close();
  $('delivery-dialog').onclose=()=>{clearApproval();renderJobs();};
  $('delivery-preview-slot').onchange=renderJobs;
  $('delivery-preview-button').onclick=()=>run(()=>post('preview',{requestId:crypto.randomUUID()}));
  $('retry-preview').onclick=()=>run(()=>post('task-retry',{jobId:$('retry-preview').dataset.job,requestId:crypto.randomUUID()}),$('delivery-error'));
  $('retry-export').onclick=()=>run(async()=>{
    const jobId=$('retry-export').dataset.job;
    if(!jobId)return;
    await post('export-retry',{jobId,requestId:crypto.randomUUID()});
    clearApproval();
  },$('delivery-error'));
  $('cancel').onclick=()=>run(()=>{
    const active=deliveryJobs().find(job=>['queued','running'].includes(job.status));
    if(active)return post('cancel',{jobId:active.id});
  });
  $('export-textures').onclick=()=>run(async()=>{
    const previewId=currentPreviewId();
    if(previewId)await post('export-textures',{confirmed:true,previewId,texturePreset:texturePresetControl.value,requestId:crypto.randomUUID()});
  },$('delivery-error'));
  $('export-glb').onclick=()=>run(async()=>{
    const previewId=currentPreviewId();
    if(previewId)await post('export-glb',{confirmed:true,previewId,textureSize:Number($('delivery-glb-size').value),requestId:crypto.randomUUID()});
  },$('delivery-error'));
  $('delivery').onclick=()=>run(async()=>{
    if(!approvedPreviewId||approvedPreviewId!==currentPreviewId()||!approvedRenderSettings)return;
    await post('export',{confirmed:true,previewId:approvedPreviewId,texturePreset:texturePresetControl.value,
      requestId:crypto.randomUUID(),settings:approvedRenderSettings});
    approvedPreviewId=null;
  });
  $('approved').onchange=()=>{
    clearApproval();
    if($('approved').checked)try{
      approvedRenderSettings=captureRenderSettings();approvedPreviewId=currentPreviewId();
      $('delivery-error').textContent='';
    }catch(error){$('delivery-error').textContent=error.message;}
    renderJobs();
  };

  return {
    renderSettingsBridge:{...renderSettingsBridge,openRender:paintRenderResults.open,openBatch:cameraBatch.open},
    renderResultsBridge,syncDeliveryPreferences,renderJobs,renderSamplingProgress,
    invalidatePreview(){approvedPreviewId=null;},
    resetBackup(){pendingBackupId=null;},
    checkApprovedCamera,
    cameraChanged(){
      if(workingDeliveryPreferences().framing==='viewport')checkApprovedCamera(()=>deliveryViewport().readCamera());
    }
  };
}
