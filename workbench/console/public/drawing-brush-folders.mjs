import {drawingPanelPlan} from './uv-selection-geometry.mjs';
import {chromeButton} from './area-chrome.mjs';

export function brushFolders({key,choices,host,button,add,changed,signal}){
  const available=[...choices.keys()];
  const plan=(folders,transfer)=>drawingPanelPlan({action:'brushes',available,folders,transfer}).folders;
  const read=()=>{
    try{return plan(JSON.parse(localStorage.getItem(key)));}
    catch{return plan([]);}
  };
  const caption=name=>name||'未分组';
  const bar=add(host,'div'),filter=add(bar,'select');
  bar.className='drawing-folder-filter';
  filter.setAttribute('aria-label','笔刷分组');filter.dataset.noCustomSelect='';
  filter.onchange=changed;
  chromeButton(button(bar,'管理笔刷分组',manage),'folder');
  let folders=read();
  function refresh(){
    const index=filter.selectedIndex;
    filter.replaceChildren(new Option('所有分组'),...folders.map(f=>new Option(caption(f.name)+'  ('+f.ids.length+')')));
    filter.selectedIndex=index>0&&index<=folders.length?index:0;
  }
  refresh();
  function manage(){
    host.closest('.brush-palette').hidePopover();
    const dialog=add(document.body,'dialog');
    dialog.className='drawing-brush-manager';dialog.setAttribute('aria-label','管理笔刷分组');
    const title=add(dialog,'header','管理笔刷分组');
    button(title,'×',()=>dialog.close()).setAttribute('aria-label','关闭笔刷管理');
    const form=add(dialog,'form'),input=add(form,'input');
    input.maxLength=64;input.placeholder='新建分组';input.setAttribute('aria-label','分组名称');
    const submit=button(form,'新建分组',null);submit.type='submit';
    const cancel=button(form,'取消',()=>rename(null));cancel.hidden=true;
    const message=add(dialog,'output'),list=add(dialog,'div'),footer=add(dialog,'footer');
    message.setAttribute('role','status');list.className='drawing-folder-list';
    const count=add(footer,'span');
    const clear=button(footer,'取消选择',()=>{selection.clear();render();});
    button(footer,'完成',()=>dialog.close()).className='primary';
    const selection=new Set();
    let editing=null,drag=null;
    function rename(name){
      editing=name;cancel.hidden=name===null;submit.textContent=name===null?'新建分组':'保存名称';
      input.value=name??'';input.focus();input.select();
    }
    function commit(next,transfer){
      try{
        const updated=plan(next,transfer);
        localStorage.setItem(key,JSON.stringify(updated));folders=updated;
        selection.clear();rename(null);render();refresh();changed();
        return true;
      }catch(e){message.textContent=e.message;return false;}
    }
    form.onsubmit=e=>{
      e.preventDefault();
      const name=input.value.trim();
      if(!name||name===caption('')){message.textContent='请使用其他分组名称';return;}
      const next=editing===null?[...folders,{name,ids:[]}]:folders.map(f=>f.name===editing?{...f,name}:f);
      if(commit(next)&&list.lastElementChild)list.scrollTop=list.scrollHeight;
    };
    function move(folder,before,ids=[...selection]){
      if(ids.length&&!ids.includes(before))commit(folders,{ids,folder,before});
    }
    function dropZone(node,name,before,after){
      const below=e=>before!==undefined&&e.clientY-node.getBoundingClientRect().top>node.offsetHeight/2;
      node.ondragover=e=>{
        if(!drag||drag.includes(before))return;
        e.preventDefault();e.dataTransfer.dropEffect='move';node.dataset.drop=below(e)?'after':'before';
      };
      node.ondragleave=()=>delete node.dataset.drop;
      node.ondrop=e=>{
        e.preventDefault();delete node.dataset.drop;
        if(drag)move(name,below(e)?after:before,drag);
        drag=null;
      };
    }
    function update(){
      count.textContent='已选 '+selection.size;
      clear.disabled=!selection.size;
      for(const b of list.querySelectorAll('[data-move]'))b.disabled=!selection.size;
      message.textContent=selection.size?'点击目标组的「移入」或拖动所选笔刷':'拖动排序或跨组移动，按 Alt + ↑ ↓ 微调顺序';
    }
    function render(){
      const top=list.scrollTop;list.replaceChildren();
      for(const {name,ids} of folders){
        const header=add(list,'header');
        const all=add(header,'input');all.type='checkbox';all.disabled=!ids.length;
        all.setAttribute('aria-label','全选 '+caption(name));
        const label=add(header,'strong',caption(name)+' ('+ids.length+')');label.title=caption(name);
        const transfer=button(header,'移入',()=>move(name));transfer.dataset.move='';
        transfer.setAttribute('aria-label','移入 '+caption(name));
        if(name){
          button(header,'改名',()=>rename(name)).setAttribute('aria-label','重命名 '+name);
          const remove=chromeButton(button(header,'解散 '+name,()=>{
            commit(folders.filter(f=>f.name!==name));
          }),'trash');
          remove.title='解散分组，笔刷回到未分组';
        }
        dropZone(header,name);
        const mark=()=>{
          const n=ids.filter(id=>selection.has(id)).length;
          all.indeterminate=n>0&&n<ids.length;all.checked=n>0&&n===ids.length;
        };
        mark();
        all.onchange=()=>{for(const id of ids)all.checked?selection.add(id):selection.delete(id);render();};
        for(const [i,id] of ids.entries()){
          const row=add(list,'label');row.draggable=true;
          const check=add(row,'input');check.type='checkbox';check.checked=selection.has(id);
          const brush=choices.get(id);
          check.setAttribute('aria-label',brush.name);
          check.onchange=()=>{if(check.checked)selection.add(id);else selection.delete(id);mark();update();};
          const grip=add(row,'span','⠿');grip.setAttribute('aria-hidden','true');
          add(row,'span',brush.name).title=brush.name;
          row.ondragstart=e=>{
            drag=selection.has(id)?[...selection]:[id];e.dataTransfer.effectAllowed='move';
            e.dataTransfer.setData('text/plain',brush.name);
          };
          row.ondragend=()=>{drag=null;};
          row.onkeydown=e=>{
            if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
            e.preventDefault();
            const up=e.key==='ArrowUp';
            if(up?i===0:i===ids.length-1)return;
            move(name,ids[up?i-1:i+2],[id]);
            list.querySelectorAll('label input')[folders.flatMap(f=>f.ids).indexOf(id)]?.focus();
          };
          dropZone(row,name,id,ids[i+1]);
        }
      }
      list.scrollTop=top;update();
    }
    function dispose(){dialog.remove();signal.removeEventListener('abort',dispose);}
    signal.addEventListener('abort',dispose,{once:true});dialog.onclose=dispose;
    render();dialog.showModal();
  }
  return ()=>{
    const group=folders[filter.selectedIndex-1];
    return group?.ids??folders.flatMap(f=>f.ids);
  };
}
