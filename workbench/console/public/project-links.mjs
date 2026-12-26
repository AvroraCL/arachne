export function setupLinks({project,projects,post,run,canOpen,closeMenus}){
  const get=id=>document.getElementById('link-'+id);
  const dialog=get('dialog'),source=get('source'),asset=get('asset'),target=get('target');
  const submit=get('submit'),error=get('error'),list=get('list');
  const message=e=>error.textContent=e.message;
  let origin,catalog,serial=0;
  const active=()=>project()?.id===origin.id&&project()?.revision===origin.revision;
  const apply=async data=>{
    if(!active()||!dialog.open)throw Error('工程已变化，请重新打开引用面板');
    if(await run(()=>post('project-links',data),error))dialog.close();
  };
  asset.onchange=()=>{
    const paint=asset.selectedOptions[0]?.dataset.kind==='material';
    target.parentElement.hidden=!paint;
    get('note').textContent=paint?'将替换所选材质的图层和节点，可撤销。':'按源位置引用静态网格和 GLB 基础材质。绘制图层可另行引用。';
  };
  source.onchange=async()=>{
    const request=++serial;
    submit.disabled=true;error.textContent='';asset.replaceChildren();target.replaceChildren();
    if(!source.value)return;
    try{
      const data=await post('project-links',{action:'catalog',source:source.value});
      if(request!==serial||!dialog.open)return;
      catalog=data;
      function option(kind,title,key){
        const el=new Option(title,key);el.dataset.kind=kind;asset.add(el);
      }
      option('model','整个模型','');
      for(const c of data.collections)option('collection','集合 / '+c.name,c.id);
      for(const name of data.slots)option('material','材质 / '+name,name);
      for(const name of data.targets)target.add(new Option(name,name));
      asset.onchange();submit.disabled=false;
    }catch(e){if(request===serial)message(e);}
  };
  get('form').onsubmit=e=>{
    e.preventDefault();
    if(submit.disabled)return;
    const kind=asset.selectedOptions[0].dataset.kind;
    if(kind==='material'&&!confirm('替换材质「'+target.value+'」的现有图层和节点？'))return;
    apply({action:'link',source:source.value,sourceRevision:catalog.revision,kind,key:asset.value,target:target.value}).catch(message);
  };
  get('close').onclick=()=>dialog.close();
  get('open').onclick=async()=>{
    if(!project()||!canOpen())return;
    closeMenus();origin=project();error.textContent='';list.replaceChildren();
    source.replaceChildren(new Option('请选择工程',''));source.onchange();dialog.showModal();
    try{
      const all=await projects();
      if(!dialog.open||!active())return;
      for(const p of all)if(p.id!==origin.id)source.add(new Option(p.name,p.id));
      for(const link of origin.paint.assetLinks??[]){
        const src=all.find(p=>p.id===link.source);
        const row=document.createElement('p');
        row.textContent=link.label+'　'+(!src?'源不可用':link.revision===src.revision?'已同步':'源有更新')+' ';
        for(const [action,title] of [['refresh','刷新'],['detach','转为本地']]){
          const button=document.createElement('button');
          button.type='button';button.textContent=title;
          button.disabled=action==='refresh'&&!src;
          button.onclick=()=>apply({id:link.id,action,sourceRevision:src?.revision}).catch(message);
          row.append(button);
        }
        list.append(row);
      }
    }catch(e){message(e);}
  };
}
