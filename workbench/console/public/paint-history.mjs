// A history entry names the operation that produced a state. Undoing that
// operation would land one state earlier than the row the user selected.
function timeline({undo,redo}){
  return [
    {label:'最早可用状态',offset:-undo.length},
    ...[...undo].reverse().map(entry=>({...entry,offset:1-entry.steps})),
    ...redo.map(entry=>({...entry,offset:entry.steps}))
  ];
}

export function setupPaintHistory({anchor,trigger,panel,read,load,restore,canEdit=()=>true}){
  const list=panel.querySelector('.history-states'),error=panel.querySelector('#history-error');
  const isOpen=()=>panel.matches(':popover-open');
  let project=null,snapshot=null,request=0,writing=false;
  function position(){
    const rect=anchor.getBoundingClientRect();
    panel.style.right=Math.max(6,innerWidth-rect.right)+'px';
    panel.style.top=rect.bottom+4+'px';
    panel.style.maxHeight=Math.max(0,innerHeight-rect.bottom-12)+'px';
  }
  function controls(){
    const disabled=writing||!canEdit()||snapshot?.revision!==read()?.revision;
    for(const row of list.querySelectorAll('button'))row.disabled=disabled;
  }
  async function select(offset,origin){
    if(writing||!canEdit()||origin.id!==read()?.id)return;
    if(origin.revision!==read()?.revision){await refresh();return;}
    if(!offset){panel.hidePopover();return;}
    writing=true;error.textContent='';controls();
    try{
      const ok=await restore(offset<0?'undo':'redo',Math.abs(offset),origin);
      if(!isOpen()||project!==origin.id)return;
      if(ok){panel.hidePopover();return;}
      if(!error.textContent)error.textContent='请先结束当前操作，再切换历史状态';
    }catch(failure){error.textContent=failure.message;}
    finally{writing=false;}
    if(isOpen()&&project===origin.id)await refresh();
  }
  async function refresh(){
    const token=++request,id=project,revision=read()?.revision;
    snapshot=null;list.textContent='正在读取历史…';
    try{
      const next=await load(id);
      if(token!==request||!isOpen()||id!==read()?.id)return;
      if(revision!==read().revision&&next.revision!==read().revision)return refresh();
      snapshot=next;
      const origin={id,revision:next.revision};
      list.replaceChildren(...timeline(next).map(({label,detail,offset})=>{
        const row=document.createElement('button'),name=document.createElement('span');
        row.type='button';row.dataset.direction=offset<0?'undo':offset>0?'redo':'current';
        row.dataset.steps=String(Math.abs(offset));
        if(!offset)row.setAttribute('aria-current','step');
        name.textContent=label;row.append(name);
        const description=detail?.split(' · ').filter(part=>!/^\d+ 个图层$/.test(part)).join(' · ');
        if(description){const note=document.createElement('small');note.textContent=description;row.append(note);row.title=label+' · '+description;}
        row.onclick=()=>void select(offset,origin);
        return row;
      }));
      controls();
      const current=list.querySelector('[aria-current]');
      current.focus({preventScroll:true});
      current.scrollIntoView({block:'nearest'});
    }catch(failure){
      if(token===request&&isOpen()){list.replaceChildren();error.textContent=failure.message;}
    }
  }
  trigger.onclick=()=>{document.querySelectorAll('.paint-menu[open]').forEach(menu=>menu.open=false);anchor.click();};
  panel.addEventListener('beforetoggle',event=>{
    request++;
    if(event.newState==='closed'){snapshot=null;return;}
    if(!read()||!canEdit()||writing||document.querySelector('dialog[open]')){event.preventDefault();return;}
    project=read().id;error.textContent='';position();void refresh();
  });
  window.addEventListener('resize',()=>{if(isOpen())position();});
  panel.addEventListener('keydown',event=>{
    const rows=[...list.querySelectorAll('button:enabled')],index=rows.indexOf(document.activeElement);
    if(!rows.length||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const target={Home:0,End:rows.length-1,ArrowDown:Math.min(index+1,rows.length-1),ArrowUp:Math.max(0,index-1)};
    rows[target[event.key]].focus();
  });
  return {isOpen,sync(){
    trigger.disabled=anchor.disabled=!read()||!canEdit();
    if(!isOpen())return;
    if(project!==read()?.id){panel.hidePopover();return;}
    if(writing)return;
    if(snapshot&&snapshot.revision!==read()?.revision)void refresh();else controls();
  }};
}
