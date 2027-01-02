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
  async function editOverrides(link,row){
    const open=row.nextElementSibling;
    if(open?.hasAttribute('data-overrides'))return open.remove();
    const data=await post('project-links',{action:'options',id:link.id});
    if(!active()||!dialog.open||!row.isConnected)return;
    list.querySelector('[data-overrides]')?.remove();
    const panel=document.createElement('div'),note=document.createElement('p'),save=document.createElement('button');
    panel.dataset.overrides='';
    panel.append(note);
    const controls=new Map();
    function field(key,title,input){
      const label=document.createElement('label');
      label.append(title,input);panel.append(label);controls.set(key,input);
    }
    const material=link.kind==='material';
    const motion=document.createElement('input');
    if(material){
      note.textContent='勾选要保留的本地内容。取消勾选并刷新将恢复源值。';
      for(const [key,title] of Object.entries({base:'底色',baseChannels:'通道参数',layers:'图层',materialGraph:'材质节点',textureLayout:'UDIM 瓦片'})){
        const input=document.createElement('input');
        input.type='checkbox';input.checked=link.keep?.includes(key)??false;
        field(key,title,input);
      }
    }else{
      note.textContent='指定本地材质或保留本地关键帧。';
      motion.type='checkbox';motion.checked=!!link.keepMotion;
      const label=document.createElement('label');label.append('保留本地动画',motion);panel.append(label);
      for(const {name,index} of data.materials){
        const select=document.createElement('select');
        select.add(new Option('跟随源材质',''));
        for(const target of data.targets)select.add(new Option(target,target));
        const value=link.overrides?.[index]??'';
        if(value&&!data.targets.includes(value))select.add(new Option('已移除 / '+value,value));
        select.value=value;field(index,name,select);
      }
    }
    save.type='button';save.textContent='应用并刷新';
    save.onclick=()=>{
      const values=material?{keep:[...controls].filter(([,c])=>c.checked).map(([k])=>k)}:
        {keepMotion:motion.checked,overrides:Object.fromEntries([...controls].filter(([,c])=>c.value).map(([k,c])=>[k,c.value]))};
      apply({action:'override',id:link.id,sourceRevision:data.revision,...values}).catch(message);
    };
    panel.append(save);row.after(panel);
  }
  asset.onchange=()=>{
    const paint=asset.selectedOptions[0]?.dataset.kind==='material';
    target.parentElement.hidden=!paint;
    get('note').textContent=paint?'将替换所选材质的图层和节点，可撤销。':'引用网格、GLB 骨骼、动画和基础材质。可单独引用绘制图层和 UDIM 瓦片。';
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
        for(const [action,title] of [['refresh','刷新'],['override','局部覆盖'],['detach','转为本地']]){
          const button=document.createElement('button');
          button.type='button';button.textContent=title;
          button.disabled=action!=='detach'&&!src;
          button.onclick=action==='override'?()=>editOverrides(link,row).catch(message):()=>apply({id:link.id,action,sourceRevision:src?.revision}).catch(message);
          row.append(button);
        }
        list.append(row);
      }
    }catch(e){message(e);}
  };
}
