import {workspaceIcons} from './workspace-icons.mjs';
import {fileSize} from './paint-project-files.mjs';

const size=project=>Number.isSafeInteger(project.sizeBytes)?fileSize(project.sizeBytes):'—';

// Keep opening a row a single click. Only the explicit checkboxes participate in deletion.
export function projectManagement({dialog,current,manage,error,search,refresh,projects}){
  const byId=id=>document.getElementById(id);
  const form=byId('project-management'),targets=byId('project-targets'),title=byId('project-operation');
  const rename=byId('project-rename'),note=byId('project-recycle-note'),apply=byId('project-apply');
  const batch=byId('project-batch-delete'),cancel=byId('project-cancel'),close=byId('cancel-open-project');
  const selected=new Set();
  let pending=[],saving=false;
  function selection(){
    batch.hidden=!selected.size;
    batch.textContent='移入回收站 ('+selected.size+')';
  }
  function leave(){
    pending=[];form.hidden=true;delete dialog.dataset.managing;
    if(dialog.open&&!search.disabled)search.focus();
  }
  function reset(){
    selected.clear();selection();leave();
  }
  function edit(items,naming){
    if(!items.length||saving||dialog.hasAttribute('data-opening'))return;
    error.textContent='';
    pending=items;
    title.textContent=naming?'重命名工程':'将以下 '+items.length+' 个工程移入系统回收站？';
    targets.replaceChildren(...items.map(project=>{
      const row=document.createElement('div'),name=document.createElement('strong'),info=document.createElement('small');
      name.textContent=project.name;
      info.textContent=project.id+'   r'+project.revision+'   '+size(project);
      row.append(name,info);
      return row;
    }));
    rename.disabled=rename.hidden=!naming;
    rename.value=naming?items[0].name:'';
    note.hidden=naming;
    apply.textContent=naming?'重命名':'移入回收站';
    apply.classList.toggle('recycle',!naming);
    dialog.dataset.managing='';form.hidden=false;
    if(naming){rename.focus();rename.select();}
    else cancel.focus();
  }
  batch.onclick=()=>edit(projects().filter(p=>selected.has(p.id)),false);
  cancel.onclick=leave;
  dialog.addEventListener('cancel',event=>{
    if(!form.hidden){event.preventDefault();if(!saving)leave();}
  });
  form.onsubmit=async event=>{
    event.preventDefault();
    if(saving||!pending.length)return;
    const naming=!rename.hidden;
    const name=rename.value.trim();
    if(naming&&!name){error.textContent='请输入工程名称';rename.focus();return;}
    const failures=[];
    saving=cancel.disabled=apply.disabled=close.disabled=true;
    rename.readOnly=true;
    try{
      for(const project of pending){
        try{
          const request=naming?{action:'rename',name}:{action:'recycle'};
          await manage(project.id,{...request,revision:project.revision});
        }catch(failure){failures.push(project.name+'　'+failure.message);}
      }
      error.textContent=failures.join('；');
      window.dispatchEvent(new Event('arachne-recents-changed'));
      await refresh();
    }finally{
      saving=cancel.disabled=apply.disabled=close.disabled=false;
      rename.readOnly=false;
      if(dialog.open)search.focus();
    }
  };
  function row(project,name,detail){
    const locked=project.id===current()||project.open;
    const check=document.createElement('input');
    check.type='checkbox';check.disabled=locked;
    check.setAttribute('aria-label','选择工程 '+project.name);
    check.onclick=event=>event.stopPropagation();
    check.onchange=()=>{if(check.checked)selected.add(project.id);else selected.delete(project.id);selection();};
    const capacity=document.createElement('span');
    capacity.className='project-bytes';capacity.textContent=size(project);
    if(project.open&&project.id!==current())detail.textContent='已打开  '+detail.textContent;
    const actions=document.createElement('span');actions.className='project-actions';
    actions.onclick=event=>event.stopPropagation();
    function action(icon,label,run,disabled=false){
      const button=document.createElement('button');
      button.type='button';button.disabled=disabled;
      button.setAttribute('aria-label',label+' '+project.name);
      button.title=disabled?'请先关闭工程':label;
      button.innerHTML=workspaceIcons[icon];
      button.onclick=run;
      actions.append(button);
    }
    action('folder','打开所在文件夹',async()=>{
      error.textContent='';
      try{await manage(project.id,{action:'reveal'});}
      catch(failure){error.textContent=failure.message;}
    });
    action('pen','重命名',()=>edit([project],true),locked);
    action('trash','移入回收站',()=>edit([project],false),locked);
    return [check,name,detail,capacity,actions];
  }
  return {row,reset,editing:()=>!form.hidden};
}
