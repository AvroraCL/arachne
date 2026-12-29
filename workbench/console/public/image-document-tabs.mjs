// One tab strip per canvas. No image commands or changes to project order.
export function createDocumentTabs({host,view,saved,canSwitch,select,readPose,restorePose,onChange}){
  const bar=document.createElement('div');
  bar.className='document-tabs';bar.hidden=true;
  bar.setAttribute('role','tablist');bar.setAttribute('aria-label','图像文档标签');
  host.append(bar);
  const records=new Map(Object.entries(saved??{}).slice(-32)),poses=new Map(),targets=new Map();
  let projectId,active=null,model,key,drag;
  const ids=list=>Array.isArray(list)?list.filter(id=>typeof id==='string'):[];
  function visit(id){
    projectId=id;active=null;key=null;poses.clear();targets.clear();
    const previous=records.get(id);
    model={order:ids(previous?.order),closed:ids(previous?.closed)};
  }
  function plan(documents,current,edit){
    const result=view.planTabs({documents:Object.keys(documents),order:model.order,closed:model.closed,active:current,...edit});
    model={order:result.order,closed:result.closed};
    records.set(projectId,model);
    if(records.size>32)records.delete(records.keys().next().value);
    return result.active;
  }
  function reveal(){
    const item=bar.querySelector('[aria-selected=true]')?.parentElement;
    if(!item)return;
    const start=item.offsetLeft,end=start+item.offsetWidth;
    if(start<bar.scrollLeft)bar.scrollLeft=start;
    else if(end>bar.scrollLeft+bar.clientWidth)bar.scrollLeft=end-bar.clientWidth;
  }
  function change(next,focus=false){
    if(!canSwitch())return;
    view.activate();
    select(targets.get(next)??{documentId:next,layerId:null,target:'pixels'});
    if(focus)bar.querySelector('[aria-selected=true]')?.focus({preventScroll:true});
  }
  function edit(request){
    if(!canSwitch())return;
    const docs=view.project.document.paint.imageDocuments;
    const next=plan(docs,active,request);
    const focus=bar.contains(document.activeElement);
    if(next!==active)change(next,focus);
    else{
      render(docs);
      if(focus)bar.querySelector('[aria-selected=true]')?.focus({preventScroll:true});
    }
    onChange();
  }
  function tab(id,name){
    const row=document.createElement('div'),label=document.createElement('button'),close=document.createElement('button');
    row.className='document-tab';row.dataset.documentId=id;
    label.type=close.type='button';label.textContent=name;label.title=name;
    label.setAttribute('role','tab');label.setAttribute('aria-selected',String(id===active));
    label.tabIndex=id===active?0:-1;
    close.textContent='×';close.setAttribute('aria-label','关闭标签 '+name);
    close.title='关闭标签，保留工程中的图像';close.tabIndex=-1;
    label.onclick=()=>change(id,true);
    close.onclick=()=>edit({close:id});
    row.onmousedown=e=>{if(e.button===1)e.preventDefault();};
    row.onauxclick=e=>{if(e.button===1){e.preventDefault();edit({close:id});}};
    label.onkeydown=e=>{
      const i=model.order.indexOf(id),n=model.order.length;
      const index={ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n,Home:0,End:n-1}[e.key];
      if(index==null&&e.key!=='Delete'&&e.key!=='Backspace')return;
      e.preventDefault();e.stopPropagation();
      // Keep erase and fill shortcuts out of the canvas while navigating tabs.
      if(index!=null)change(model.order[index],true);
      else if(e.key==='Delete'&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey)edit({close:id});
    };
    label.draggable=true;
    label.ondragstart=e=>{
      if(!canSwitch()){e.preventDefault();return;}
      drag=id;e.dataTransfer.effectAllowed='move';
      e.dataTransfer.setData('application/x-arachne-document-tab',id);
    };
    label.ondragend=clearDrag;
    row.ondragover=e=>{
      if(!drag)return;
      e.preventDefault();e.dataTransfer.dropEffect='move';
      const r=row.getBoundingClientRect(),box=bar.getBoundingClientRect();
      if(drag!==id)row.dataset.drop=e.clientX<r.left+r.width/2?'before':'after';
      if(e.clientX<box.left+18)bar.scrollLeft-=12;
      else if(e.clientX>box.right-18)bar.scrollLeft+=12;
    };
    row.ondragleave=e=>{if(!row.contains(e.relatedTarget))delete row.dataset.drop;};
    row.ondrop=e=>{
      if(!drag)return;
      e.preventDefault();e.stopPropagation();
      const moveTab={id:drag,target:id,after:row.dataset.drop==='after'};
      clearDrag();edit({moveTab});
    };
    row.append(label,close);return row;
  }
  function clearDrag(){
    drag=null;
    for(const row of bar.querySelectorAll('[data-drop]'))delete row.dataset.drop;
  }
  bar.addEventListener('wheel',e=>{
    if(!e.deltaY||bar.scrollWidth<=bar.clientWidth||e.ctrlKey)return;
    e.preventDefault();bar.scrollLeft+=e.deltaY;
  },{passive:false});
  function setBlocked(reason){
    if(reason)bar.dataset.blocked=reason;else delete bar.dataset.blocked;
    for(const button of bar.querySelectorAll('button'))button.disabled=!!reason;
  }
  function render(docs){
    clearDrag();
    bar.hidden=!model.order.length;
    host.toggleAttribute('data-image-tabs',!bar.hidden);
    bar.replaceChildren(...model.order.map(id=>tab(id,docs[id].name)));
    if(bar.dataset.blocked)setBlocked(bar.dataset.blocked);
    reveal();
  }
  function sync(doc,context){
    const documents=doc.paint.imageDocuments??{},current=context?.documentId??null;
    if(projectId!==doc.id)visit(doc.id);
    const signature=JSON.stringify([current,Object.entries(documents).map(([id,d])=>[id,d.name])]);
    if(current&&documents[current])targets.set(current,context);
    if(key===signature)return current;
    const next=plan(documents,current);
    if(next!==current)return next;
    key=signature;
    if(current!==active){
      if(active)poses.set(active,readPose());
      if(active||poses.has(current))restorePose(poses.get(current));
      active=current;
    }
    for(const id of targets.keys())if(!Object.hasOwn(documents,id)){poses.delete(id);targets.delete(id);}
    render(documents);
    return current;
  }
  return {sync,setBlocked,open:change,getState:()=>Object.fromEntries(records)};
}
