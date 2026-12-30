// Keep only job IDs. Full-size images remain owned by the result editor.
export function renderSlots({stage,signal,activate,refresh}){
  const group=document.createElement('div');
  group.className='render-slots';
  group.setAttribute('role','group');
  group.setAttribute('aria-label','渲染槽位');
  let key,ids,entries=[],current;
  const letters='ABCD';
  function load(){
    let saved;
    try{saved=JSON.parse(localStorage.getItem(key));}catch{}
    ids=buttons.map((_,i)=>Array.isArray(saved)&&typeof saved[i]==='string'?saved[i]:null);
  }
  function save(i,id){
    if(id)ids=ids.map(old=>old===id?null:old);
    ids[i]=id;
    try{localStorage.setItem(key,JSON.stringify(ids));}catch{}
    refresh();
    window.dispatchEvent(new CustomEvent('render-slots-change',{detail:{key,ids,group}}));
  }
  function use(i,event){
    if(!current)return;
    const entry=entries[i];
    if(event.altKey){
      if(entry?.compatible)activate(entry.job,true);
      else if(entry?.job.id!==current.id)notice.textContent='请选择尺寸和裁切一致的其他结果';
    }else if(event.type==='click'&&(!entry||event.shiftKey))save(i,current.id);
    else if(entry)activate(entry.job,false);
    stage.focus({preventScroll:true});
  }
  const notice=document.createElement('output');
  notice.setAttribute('role','status');
  const buttons=Array.from(letters,(name,i)=>{
    const button=document.createElement('button');
    button.type='button';button.className='render-slot';
    button.onclick=e=>use(i,e);
    button.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();save(i,null);};
    group.append(button);
    return button;
  });
  stage.addEventListener('keydown',e=>{
    if(!current||e.metaKey||e.ctrlKey||e.isComposing)return;
    if(e.shiftKey&&/^Digit[1-4]$/.test(e.code)){
      e.preventDefault();e.stopImmediatePropagation();use(Number(e.code.at(-1))-1,e);
    }else if(!e.shiftKey&&e.code==='KeyJ'){
      const filled=entries.filter(Boolean),count=filled.length;
      if(!count)return;
      e.preventDefault();e.stopImmediatePropagation();
      const index=filled.findIndex(entry=>entry.job.id===current.id);
      const next=e.altKey?(index<=0?count-1:index-1):(index+1)%count;
      if(next!==index)activate(filled[next].job,false);
    }
  },{signal});
  window.addEventListener('render-slots-change',({detail})=>{
    if(detail?.key===key&&detail.group!==group){ids=detail.ids.slice();refresh();}
  },{signal});
  function reload(){load();refresh();}
  window.addEventListener('storage',e=>{if(e.key===key)reload();},{signal});
  return {
    group,notice,
    read(project){
      const next='arachne.render-slots.'+project;
      if(key!==next){key=next;load();}
      return ids;
    },
    label(job){const i=ids.indexOf(job.id);return i<0?'':letters[i]+' ';},
    update(plan,jobs,reference,label){
      current=jobs[plan.current];
      entries=plan.slots.map(s=>s&&{job:jobs[s[0]],compatible:s[1]});
      notice.textContent='';
      buttons.forEach((button,i)=>{
        const name=letters[i],item=entries[i]?.job;
        const active=!!item&&item.id===current?.id,ref=!!item&&item.id===reference?.id;
        button.setAttribute('aria-pressed',String(active));
        button.classList.toggle('reference',ref);
        button.disabled=!current;
        const identity=item?.id??(ids[i]?'missing':'empty');
        if(button.dataset.job===identity)return;
        button.dataset.job=identity;
        const text=name+(item?'':' +');if(button.textContent!==text)button.textContent=text;
        button.setAttribute('aria-label','槽位 '+name+(item?' '+label(item):' 固定当前结果'));
        button.title=(item?label(item)+'\n切换  Shift+'+(i+1)+'    下一槽  J    上一槽  Alt+J\n替换  Shift+点击    对照  Alt+点击    清空  右键':
          (ids[i]?'原结果不可用，':'')+'点击固定当前结果');

      });
    }
  };
}
