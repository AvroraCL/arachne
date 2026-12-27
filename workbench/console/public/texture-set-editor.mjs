import {propertyRail} from './property-rail.mjs';
import {texturePanel} from './texture-panel.mjs';
import {projectDocument,registerTextureSlots,textureModelKey,readTextureCatalogue} from './material-focus.mjs';
import {materialDragType,libraryFill} from './smart-material-placement.mjs';
import {requestMaterial} from './material-preview-requests.mjs';
import {hasMaterialMask,layerLockOwner} from './paint-layer-tree.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';
import {copyMaskPixels} from './uv-selection-geometry.mjs';

export function mountTextureSets(ctx,bridge){
  const {project}=ctx,root=document.createElement('section');
  const sections=[
    ['slots','材质槽','material'],['resolution','分辨率','fit'],['udim','UDIM','grid'],
    ['channels','通道','fillLayer'],['output','导出','exportFile']
  ];
  const rail=propertyRail(ctx,'纹理集',sections,key=>visit(key),'texture-rail');
  for(const b of rail.bar.children)b.dataset.flow='texture.tab.'+b.dataset.tab;
  root.className='texture-set-editor';
  root.innerHTML='<div class="texture-set-list" role="group" aria-label="纹理集材质槽"></div><p class="texture-set-empty" role="status"></p>';
  rail.main.append(root);
  const list=root.firstElementChild,empty=root.lastElementChild;
  const pages=texturePanel(root,project,bridge,visit);
  let page=sections.some(([id])=>id===ctx.state.page)?ctx.state.page:'slots';
  function visit(key){
    if(!pages.show(key))return;
    page=key;rail.select(page);sync();
    list.hidden=page!=='slots';
    root.scrollTop=0;
    if(!list.hidden)list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    ctx.onChange();
  }
  rail.select(page);list.hidden=page!=='slots';pages.show(page);
  const rows=new Map(),currentLayer=new Map();
  let slot,projectId,modelKey,available,slotRequest,restore,loadError='';
  async function readSlots(doc){
    const controller=new AbortController();slotRequest?.abort();slotRequest=controller;
    try{
      const info=await readTextureCatalogue(doc);
      if(controller.signal.aborted)return;
      installSlots(doc,info.textureSlots,info.materials,info.unusedTextureSlots);
    }catch(error){if(!controller.signal.aborted){loadError=error.message;sync();}}
  }
  function installSlots(doc,slots,names=Object.keys(slots),unused=[]){
    const idle=new Set(unused);
    available=slots;
    registerTextureSlots(doc,slots);
    if(!Object.hasOwn(slots,slot))slot=Object.hasOwn(slots,doc.source.material)?doc.source.material:Object.keys(slots)[0];
    rows.clear();list.replaceChildren();
    for(const name of names){
      const editable=Object.hasOwn(slots,name),info=editable?slots[name]:null;
      const row=document.createElement('button'),label=document.createElement('span'),tag=document.createElement('small');
      row.type='button';row.className='texture-set-row';row.setAttribute('aria-label',name);
      row.innerHTML=workspaceIcons.material;
      row.firstElementChild.style.color=info?.base?.color??'';
      label.textContent=name;tag.textContent=idle.has(name)?'未指派':!editable?'无 UV':name===doc.source.material?'主材质':'';
      row.disabled=!editable;
      const entry=document.createElement('div'),eye=document.createElement('button');
      entry.className='texture-set-entry';eye.type='button';eye.className='texture-set-eye';
      if(idle.has(name)){
        eye.disabled=true;eye.setAttribute('aria-hidden','true');
        entry.title='在建模工作区选中物体或面，通过「指定材质 → 已有材质」重新使用「'+name+'」';
        row.setAttribute('aria-description','未指派。'+entry.title);
      }else eye.onclick=()=>project.toggleTextureVisibility(name);
      row.title=entry.title||(editable?name:name+' 缺少可绘制的 UV，可切换视口可见性');
      row.append(label,tag);rows.set(name,{entry,row,eye});
      entry.append(eye,row);list.append(entry);
      if(editable){
        entry.ondragover=event=>{
          if(bridge.busy()||!event.dataTransfer.types.includes(materialDragType))return;
          event.preventDefault();event.dataTransfer.dropEffect='copy';entry.dataset.materialDrop='';
        };
        entry.ondragleave=()=>delete entry.dataset.materialDrop;
        entry.ondrop=async event=>{
          delete entry.dataset.materialDrop;
          if(!event.dataTransfer.types.includes(materialDragType))return;
          event.preventDefault();event.stopPropagation();
          try{
            const resource=JSON.parse(event.dataTransfer.getData(materialDragType));
            const current=projectDocument(project.document);
            if(resource.projectId!==current.id||resource.revision!==current.revision)throw Error('工程已更新，请重新拖动材质');
            if(resource.libraryRevision!==undefined){
              await bridge.importPersonal(resource,resource.libraryRevision,{zone:'top'},name);
            }else{
              const edit=libraryFill(current.paint,resource.id,{});
              await project.commands([{op:'textureSet',name,edit}],project.origin());
            }
            loadError='';
          }catch(error){loadError=error.message;}
          sync();
        };
      }
      row.onclick=()=>{restore=false;if(project.selectTextureSet(name,undefined,undefined,info)!==false)ctx.onChange();};
    }
    restore=!project.textureSelection||!Object.hasOwn(slots,project.textureSelection.name);
    sync();
  }
  function sync(){
    const doc=projectDocument(project.document);
    if(!doc)return;
    if(projectId!==doc.id){
      projectId=doc.id;currentLayer.clear();
      slot=ctx.state.projectId===doc.id?ctx.state.slot:doc.source.material;
      if(ctx.state.projectId===doc.id)currentLayer.set(slot,{id:ctx.state.layerId,target:ctx.state.target});
    }
    const selected=project.textureSelection;
    if(selected)slot=selected.name;
    if(slot===project.document.source.material)currentLayer.set(slot,{id:project.layerId,target:project.layerId===selected?.layerId?selected?.target:'content'});
    const source=textureModelKey(doc);
    if(source!==modelKey){
      modelKey=source;slotRequest?.abort();available=null;loadError='';restore=false;
      rows.clear();list.replaceChildren();
      if(doc.source.format==='glb')void readSlots(doc);
      else{installSlots(doc,{[doc.source.material]:{base:doc.paint.base}});return;}
    }
    // Loading the project may still hold the write lock when the catalogue
    // arrives. Restore only once the stack can actually accept focus.
    if(restore&&available&&slot&&!bridge.busy()&&!project.pendingSurface){
      restore=false;
      if(project.selectTextureSet(slot,currentLayer.get(slot)?.id,currentLayer.get(slot)?.target,available[slot])===false)
        slot=project.document.source.material;
    }
    pages.sync(available&&slot);
    for(const [name,{entry,row,eye}] of rows){
      const active=project.document.source.material===name;
      if(active&&row.getAttribute('aria-pressed')!=='true')row.scrollIntoView({block:'nearest',inline:'nearest'});
      row.setAttribute('aria-pressed',String(active));
      if(eye.disabled)continue;
      const visible=!project.textureView.hidden.has(name),action=(visible?'隐藏 ':'显示 ')+name;
      if(eye.title!==action){
        eye.title=action;eye.setAttribute('aria-label',action);eye.innerHTML=workspaceIcons[visible?'eye':'hidden'];
      }
      entry.classList.toggle('slot-muted',!visible);
    }
    empty.textContent=loadError||(!available?'正在读取材质槽…':!rows.size?'模型没有可绘制的材质槽':'');
    empty.hidden=!empty.textContent;
    ctx.title.textContent=available?(page==='slots'?rows.size+' 个纹理集':slot||''):'';
  }
  const unsub=project.subscribe(({kind})=>{if(kind==='project'||kind==='textureSelection'||kind==='textureView'||kind==='selection')sync();});sync();
  return {domain:'material',sync,busyChanged:pages.busyChanged,isEditing:pages.isEditing,setVisible:pages.setVisible,flushUdim:pages.flush,
    getState:()=>({page,projectId,slot,layerId:currentLayer.get(slot)?.id,target:currentLayer.get(slot)?.target}),
    dispose(){pages.dispose();slotRequest?.abort();unsub();rail.dispose();}};
}

export function mountTextureLayerProperties(ctx,bridge){
  const {host,project}=ctx,root=document.createElement('section');
  root.className='texture-slot-properties';
  root.innerHTML=`<div class="texture-set-body">
      <p data-target></p><fieldset hidden>
      <div class="texture-set-parameters" data-mask>
        <label>笔刷模式<select name="ink" aria-label="UV 蒙版"><option value="0">遮盖</option><option value="1">恢复</option></select></label>
        <label>半径 (px)<input aria-label="笔刷半径（像素）" name="radius" data-scrub-number data-scrub-suffix=" px" required type="number" min="1" max="512" value="160"></label>
        <button type="button" data-surface aria-pressed="false">${workspaceIcons.mask}视口画蒙版</button>
        <canvas width="256" height="256" aria-label="纹理集 UV 蒙版" tabindex="0"></canvas>
      </div></fieldset>
      <output role="status"></output></div>`;
  host.append(root);
  root.querySelectorAll('select').forEach(enhanceSelectMenu);
  const canvas=root.querySelector('canvas'),context=canvas.getContext('2d');
  const field=name=>root.querySelector('[name="'+name+'"]'),status=root.querySelector('output');
  const mask=root.querySelector('[data-mask]'),caption=root.querySelector('[data-target]');
  const surface=root.querySelector('[data-surface]');
  const fields=root.querySelector('fieldset');
  let slot,projectId,key,ink,maskRequest,writing=false,disposed=false,shown=true;
  const currentLayer=new Map();
  const stack=()=>slot===project.document.source.material?project.document.paint:project.document.paint.textureSets?.[slot];
  const item=()=>stack()?.layers.find(l=>l.id===currentLayer.get(slot));
  const message=error=>{if(!disposed)status.textContent=error.message;};
  async function command(...edits){
    const origin=project.origin(),name=slot;
    writing=true;sync();
    let failure;
    try{
      await project.commands(edits.map(edit=>({op:'textureSet',name,edit})),origin);
      if(disposed||project.document?.id!==origin.id||slot!==name)return;
      status.textContent='已保存 · '+name;
    }catch(error){failure=error;}
    finally{writing=false;key=null;sync();if(failure)message(failure);}
  }
  async function readMask(doc,layer){
    maskRequest?.abort();context.clearRect(0,0,256,256);
    if(!layer)return;
    const controller=new AbortController();maskRequest=controller;
    try{
      const r=await requestMaterial('/api/projects/'+doc.id+'/paint/live',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:doc.revision,textureSet:slot,inspectMask:layer.id,resolution:256})});
      if(r.status===204)return;
      if(!r.ok)throw Error((await r.json()).error);
      const pixels=new Uint8Array(await r.arrayBuffer());
      if(controller.signal.aborted||ink)return;
      const image=context.createImageData(256,256);
      copyMaskPixels(pixels,6,image.data,true);
      context.putImageData(image,0,0);
    }catch(error){if(!controller.signal.aborted)message(error);}
  }
  function sync(){
    const doc=project.document;
    if(disposed||!shown||!doc)return;
    const name=doc.source.material;
    if(doc.id!==projectId||name!==slot){
      ink=null;maskRequest?.abort();disarm();
      if(doc.id!==projectId)currentLayer.clear();
      projectId=doc.id;slot=name;key=null;
    }
    const stackLayers=stack()?.layers??[];
    const layer=stackLayers.find(l=>l.id===project.layerId);
    const onMask=hasMaterialMask(layer)&&bridge.propertyTarget()?.target==='mask'&&!bridge.propertyTarget()?.multiple;
    root.hidden=!onMask;
    const next=JSON.stringify([doc.id,doc.revision,slot,layer?.id,onMask]);
    if(next!==key){ink=null;maskRequest?.abort();if(!onMask||layer?.id!==currentLayer.get(slot))disarm();}
    currentLayer.set(slot,layer?.id);
    fields.hidden=!layer;fields.disabled=writing||!layer||!!layerLockOwner(stackLayers,layer);
    if(next===key)return;key=next;
    if(root.hidden)return;
    caption.textContent='蒙版 · '+layer.name;
    status.textContent='';
    void readMask(doc,layer);
  }
  function point(event){const rect=canvas.getBoundingClientRect();return [Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height))];}
  function dab(p){
    ink.stamps.push(p);context.fillStyle=ink.value?'white':'black';
    context.beginPath();context.arc(p[0]*256,p[1]*256,ink.radius*256,0,Math.PI*2);context.fill();
  }
  canvas.onpointerdown=e=>{
    if(e.button!==0||!item()||fields.disabled||ink||!field('radius').reportValidity())return;
    e.preventDefault();canvas.focus();canvas.setPointerCapture(e.pointerId);
    ink={revision:project.document.revision,id:item().id,pointer:e.pointerId,value:Number(field('ink').value),radius:Number(field('radius').value)/4096,stamps:[]};
    maskRequest?.abort();dab(point(e));sync();
  };
  canvas.onpointermove=e=>{
    if(!ink||ink.view||ink.pointer!==e.pointerId)return;
    const next=point(e),prev=ink.stamps.at(-1),n=Math.ceil(Math.hypot(next[0]-prev[0],next[1]-prev[1])/(ink.radius*.45));
    for(let i=1;i<=n;i++)dab(prev.map((v,j)=>v+(next[j]-v)*i/n));
  };
  function commitInk(){
    const {id,radius,value,stamps}=ink;ink=null;
    const operations=[];
    if(item().maskEnabled!==true)operations.push({op:'update',id,patch:{maskEnabled:true}});
    for(let i=0;i<stamps.length;i+=1024)operations.push({op:'stroke',id,target:'mask',stroke:{uv:true,radius,value,hardness:.8,opacity:1,stamps:stamps.slice(i,i+1024)}});
    void command(...operations);
  }
  canvas.onpointerup=e=>{if(ink?.pointer===e.pointerId&&!ink.view){canvas.onpointermove(e);commitInk();}};
  function cancel(){if(!ink)return;ink=null;key=null;sync();}
  canvas.onpointercancel=cancel;canvas.onkeydown=e=>{if(e.key==='Escape')cancel();};
  const brush={disarm,pointer(event,view,viewport){
    if(bridge.textureSetBrush!==brush||root.hidden||mask.hidden||!root.getClientRects().length)return false;
    const {type,pointerId,clientX,clientY}=event;
    const hitAt=(x,y)=>{
      const hit=viewport.pickTargetUV(x,y,true);
      if(!hit||(hit.sourceMaterial??project.document.source.material)!==slot||[hit.u,hit.v].some(v=>v<0||v>1))return null;
      return [hit.u,hit.v];
    };
    if(type==='pointerdown'){
      if(event.button!==0||event.altKey||event.target.tagName!=='CANVAS')return false;
      if(ink||fields.disabled||!field('radius').reportValidity())return true;
      const p=hitAt(clientX,clientY);
      if(!p){status.textContent='请在「'+slot+'」的可见表面绘制';return true;}
      ink={view,revision:project.document.revision,pointer:pointerId,id:item().id,radius:field('radius').valueAsNumber/4096,value:Number(field('ink').value),
        stamps:[],last:[clientX,clientY]};
      view.setPointerCapture(pointerId);maskRequest?.abort();dab(p);sync();return true;
    }
    if(ink?.view!==view||ink.pointer!==pointerId)return false;
    if(type==='pointercancel'||type==='lostpointercapture'){cancel();return true;}
    // Raycast along the screen path; crossing a seam never connects unrelated UVs.
    const [x,y]=ink.last,n=Math.ceil(Math.hypot(clientX-x,clientY-y)/2);
    for(let i=1;i<=n;i++){
      const p=hitAt(x+(clientX-x)*i/n,y+(clientY-y)*i/n),last=ink.stamps.at(-1);
      if(p&&Math.hypot(p[0]-last[0],p[1]-last[1])>=ink.radius*.15)dab(p);
    }
    ink.last=[clientX,clientY];
    if(type==='pointerup')commitInk();
    return true;
  }};
  function disarm(){
    if(bridge.textureSetBrush!==brush)return;
    bridge.textureSetBrush=null;surface.setAttribute('aria-pressed','false');cancel();
  }
  function arm(){
    bridge.textureSetBrush?.disarm();bridge.textureSetBrush=brush;
    surface.setAttribute('aria-pressed','true');status.textContent='在视口中绘制「'+slot+'」的蒙版';
  }
  surface.onclick=()=>{if(bridge.textureSetBrush===brush)disarm();else arm();};
  const unsub=project.subscribe(({kind})=>{if(kind==='project'||kind==='textureSelection'||kind==='selection')sync();});sync();
  return {
    isEditing:()=>writing||!!ink,
    setVisible(value){shown=value;if(!value){ink=null;disarm();maskRequest?.abort();key=null;}else sync();},
    revealMaterialLayer(name,id){
      if(writing||ink||!project.document||!name)return false;
      const doc=project.document,stack=name===doc.source.material?doc.paint:doc.paint.textureSets?.[name];
      if(id&&!stack?.layers.some(layer=>layer.id===id))return false;
      if(project.selectTextureSet(name,id)===false)return false;
      if(id)project.selectLayer(id);
      key=null;sync();ctx.onChange();return true;
    },
    dispose(){disposed=true;disarm();maskRequest?.abort();unsub();root.remove();}
  };
}
