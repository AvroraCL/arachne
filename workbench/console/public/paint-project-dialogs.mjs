import {transferReport} from './model-transfer-report.mjs';
import {setupDependencies} from './project-dependency-dialog.mjs';
import {setupLinks} from './project-links.mjs';
import {compositionKey} from './text-input.mjs';
import {setupProjectPicker,setupRecentProjectMenu} from './paint-project-picker.mjs';

const $=id=>document.getElementById(id);

export function setupPaintProjectDialogs({
  project,projects,load,canOpen,run,post,responseJson,create,manage,renderProjectState,saveWorkbench,isSaving,saveError
}){
  function closeMenus(){
    document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);
  }
  setupDependencies({project,projects,canOpen,closeMenus});
  setupLinks({project,projects,post,run,canOpen,closeMenus});
  const projectDialog=$('project-dialog');
  $('open-project-details').onclick=()=>{
    if(!project()||!canOpen())return;
    renderProjectState();closeMenus();projectDialog.showModal();
  };
  $('close-project-dialog').onclick=()=>projectDialog.close();

  const projectCopy=$('project-copy-dialog'),copyName=$('project-copy-name'),copySave=$('save-project-copy');
  const copyClose=$('close-project-copy'),copyError=$('project-copy-error');
  let copySource=null,copyId=null,copyPending=false,firstSave=false;
  function openProjectCopy({nameCurrent=false}={}){
    const doc=project();
    if(!doc||isSaving()||projectCopy.open||(!nameCurrent&&!canOpen()))return false;
    firstSave=nameCurrent;
    copySource=doc.id;copyId=null;copyPending=false;
    $('project-copy-title').textContent=firstSave?'保存工程':'另存为工程';
    copyName.value=firstSave?doc.name.replace(/^未命名 · /,'')+'工程':doc.name.slice(0,95)+' · 副本';
    copyName.disabled=copySave.disabled=copyClose.disabled=false;
    copySave.textContent=firstSave?'保存':'另存并打开';
    copyError.textContent='';
    $('project-copy-source').hidden=firstSave;
    $('project-copy-source').textContent=firstSave?'':'源工程　'+doc.name;
    closeMenus();
    projectCopy.showModal();copyName.focus();copyName.select();
    return true;
  }
  $('open-project-copy').onclick=()=>openProjectCopy();
  copyClose.onclick=()=>projectCopy.close();
  projectCopy.addEventListener('cancel',event=>{if(copyPending)event.preventDefault();});
  $('project-copy-form').onsubmit=async event=>{
    event.preventDefault();
    if(copyPending||project()?.id!==copySource)return;
    copyPending=copyName.disabled=copySave.disabled=copyClose.disabled=true;
    copyError.textContent='';
    copySave.textContent=firstSave?'正在保存…':copyId?'正在打开…':'正在复制…';
    try{
      if(firstSave){
        const name=copyName.value.trim();
        if(!name){copyError.textContent='请输入工程名称';return;}
        if(await saveWorkbench({name}))projectCopy.close();
        else copyError.textContent=saveError()||'请完成当前编辑后再保存工程';
        return;
      }
      const success=await run(async()=>{
        if(!copyId)copyId=(await post('save-copy',{name:copyName.value})).id;
        await load(copyId);
      },copyError);
      if(success)projectCopy.close();
    }finally{
      copyPending=copySave.disabled=copyClose.disabled=false;
      copyName.disabled=!!copyId;
      copySave.textContent=firstSave?'保存':copyId?'打开副本':'另存并打开';
      if(projectCopy.open)(copyId?copySave:copyName).focus();
    }
  };

  const projectNavigation={list:projects,current:()=>project()?.id,open:(id,error)=>run(()=>load(id),error),canOpen};
  const projectPicker=setupProjectPicker({...projectNavigation,create,manage});
  $('project-detail-reveal').onclick=async()=>{
    const error=$('project-detail-error');
    error.textContent='';
    try{await manage(project().id,{action:'reveal'});}
    catch(failure){error.textContent=failure.message;}
  };
  projectDialog.addEventListener('close',()=>{$('project-detail-error').textContent='';});
  const refreshRecentProjects=setupRecentProjectMenu({...projectNavigation,notice:message=>$('status').textContent=message});
  $('open-projects').onclick=projectPicker;

  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.repeat||compositionKey(event))return;
    const picker=event.key==='Escape'&&document.querySelector('.workbench-picker[open]');
    if(picker){
      event.preventDefault();event.stopPropagation();
      if(typeof picker.requestClose==='function')picker.requestClose();
      else if(picker.dispatchEvent(new Event('cancel',{cancelable:true})))picker.close();
      return;
    }
    if(event.altKey||!(event.metaKey||event.ctrlKey))return;
    const key=event.key.toLowerCase();
    if(key==='s'&&!event.shiftKey&&window.arachneNativeHost?.command('save')){
      event.preventDefault();event.stopPropagation();return;
    }
    const opened=event.shiftKey&&key==='s'?openProjectCopy():!event.shiftKey&&key==='o'&&projectPicker();
    if(opened){event.preventDefault();event.stopPropagation();}
  },true);

  const updatedGlb=$('updated-glb-file');
  let updateOrigin=null;
  $('update-project-model').onclick=()=>{
    if(!canOpen()){
      $('status').textContent='请先完成当前编辑或待保存的笔触';return;
    }
    closeMenus();
    const doc=project();
    updateOrigin={id:doc.id,revision:doc.revision};
    updatedGlb.value='';
    updatedGlb.click();
  };
  updatedGlb.onchange=async()=>{
    const file=updatedGlb.files[0],origin=updateOrigin;
    if(!file||!origin)return;
    if(origin.id!==project()?.id||!canOpen()){
      $('status').textContent='请结束当前操作后重新选择模型';return;
    }
    const saved=await run(async()=>{
      $('status').textContent='正在核对模型、材质槽和原 UV…';
      const upload=(migration='')=>fetch('/api/projects/'+origin.id+'/paint/update-glb?revision='+origin.revision+
        (migration?'&migration='+migration:''),{method:'POST',headers:{'Content-Type':'model/gltf-binary'},body:file}).then(responseJson);
      try{return await upload();}
      catch(error){
        if(!/^(?:三角形索引或原 UV 已改变|物体层级、网格或材质槽已改变|物体顺序已改变|材质槽顺序已改变)/.test(error.message))throw error;
      }
      $('status').textContent='正在检查涂装和动画绑定…';
      const {summary,token,restoredOrder,orderChanges,orderChangeTotal,remappedObjects,unusedTransfers}=await upload('preview');
      const names=project()?.paint?.objectNames;
      const accepted=summary.some(row=>row.examples?.length)
        ?await (await import('./model-transfer-dialog.mjs')).reviewTransfer({file,summary,names,restoredOrder,orderChanges,orderChangeTotal,remappedObjects,unusedTransfers})
        :window.confirm(transferReport(summary,names,restoredOrder,orderChanges,orderChangeTotal,remappedObjects,unusedTransfers));
      if(!accepted)throw Error('已取消迁移，原工程未修改');
      if(project()?.id!==origin.id||project()?.revision!==origin.revision)throw Error('工程已改变，请重新选择模型');
      return upload(token);
    });
    if(saved)$('status').textContent='工程模型已更新，可撤销';
  };

  return {openProjectCopy,refreshRecentProjects};
}
