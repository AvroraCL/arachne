import {chromeButton,createContextActions} from './area-chrome.mjs';
import {hasMaterialMask,layerLockOwner} from './paint-layer-tree.mjs';
import {layerMixControls} from './material-layer-controls.mjs';
import {paintChannels,channelSpecs} from './paint-channels.mjs';
import {workspaceIcons,channelMenuIcon} from './workspace-icons.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {copyMaskPixels} from './uv-selection-geometry.mjs';

export function mountTextureSets(ctx){
  const {host,project}=ctx,root=document.createElement('section');
  root.className='texture-set-editor';
  root.innerHTML='<div class="texture-set-list" role="group" aria-label="纹理集材质槽"></div><p class="texture-set-empty" role="status"></p>';
  host.append(root);
  const list=root.firstElementChild,empty=root.lastElementChild;
  const rows=new Map(),currentLayer=new Map();
  let slot,projectId,modelKey,available,slotRequest,loadError='';
  async function readSlots(doc){
    const controller=new AbortController();slotRequest?.abort();slotRequest=controller;
    try{
      const r=await fetch('/api/projects/'+doc.id+'/paint/render-objects',{signal:controller.signal});
      const info=await r.json();if(!r.ok)throw Error(info.error);
      if(controller.signal.aborted)return;
      installSlots(doc,info.textureSlots,info.materials);
    }catch(error){if(!controller.signal.aborted){loadError=error.message;sync();}}
  }
  function installSlots(doc,slots,names=Object.keys(slots)){
    available=slots;
    if(!Object.hasOwn(slots,slot))slot=Object.hasOwn(slots,doc.source.material)?doc.source.material:Object.keys(slots)[0];
    rows.clear();list.replaceChildren();
    for(const name of names){
      const editable=Object.hasOwn(slots,name),info=editable?slots[name]:null;
      const row=document.createElement('button'),label=document.createElement('span'),tag=document.createElement('small');
      row.type='button';row.className='texture-set-row';row.setAttribute('aria-label',name);
      row.innerHTML=workspaceIcons.material;
      row.firstElementChild.style.color=info?.base?.color??'';
      label.textContent=name;tag.textContent=!editable?'无 UV':name===doc.source.material?'主材质':'';
      row.disabled=!editable;
      const entry=document.createElement('div'),eye=document.createElement('button');
      entry.className='texture-set-entry';eye.type='button';eye.className='texture-set-eye';
      eye.onclick=()=>project.toggleTextureVisibility(name);
      row.title=editable?name:name+' · 缺少可绘制的 UV，可切换视口可见性';row.append(label,tag);rows.set(name,{entry,row,eye});
      entry.append(eye,row);list.append(entry);
      row.onclick=()=>{project.selectTextureSet(name,currentLayer.get(name)?.id,currentLayer.get(name)?.target);ctx.onChange();};
    }
    if(!project.textureSelection||!Object.hasOwn(slots,project.textureSelection.name)){
      if(slot)project.selectTextureSet(slot,currentLayer.get(slot)?.id,currentLayer.get(slot)?.target);
    }
    sync();
  }
  function sync(){
    const doc=project.document;
    if(!doc)return;
    if(projectId!==doc.id){
      projectId=doc.id;currentLayer.clear();
      slot=ctx.state.projectId===doc.id?ctx.state.slot:doc.source.material;
      if(ctx.state.projectId===doc.id)currentLayer.set(slot,{id:ctx.state.layerId,target:ctx.state.target});
    }
    const selected=project.textureSelection;
    if(selected){slot=selected.name;if(selected.layerId)currentLayer.set(slot,{id:selected.layerId,target:selected.target});}
    const source=JSON.stringify([doc.id,doc.source.material,doc.source.reviewSource,doc.source.files?.[doc.source.reviewSource]]);
    if(source!==modelKey){
      modelKey=source;slotRequest?.abort();available=null;loadError='';
      rows.clear();list.replaceChildren();
      if(doc.source.format==='glb')void readSlots(doc);
      else{installSlots(doc,{[doc.source.material]:{base:doc.paint.base}});return;}
    }
    for(const [name,{entry,row,eye}] of rows){
      row.setAttribute('aria-pressed',String(slot===name));
      const visible=!project.textureView.hidden.has(name),action=(visible?'隐藏 ':'显示 ')+name;
      if(eye.title!==action){
        eye.title=action;eye.setAttribute('aria-label',action);eye.innerHTML=workspaceIcons[visible?'eye':'hidden'];
      }
      entry.classList.toggle('slot-muted',!visible);
    }
    empty.textContent=loadError||(!available?'正在读取材质槽…':!rows.size?'模型没有可绘制的材质槽':'');
    empty.hidden=!empty.textContent;ctx.title.textContent=available?rows.size+' 个纹理集':'';
  }
  const unsub=project.subscribe(({kind})=>{if(kind==='project'||kind==='textureSelection'||kind==='textureView')sync();});sync();
  return {domain:'material',sync,getState:()=>({projectId,slot,layerId:currentLayer.get(slot)?.id,target:currentLayer.get(slot)?.target}),
    dispose(){slotRequest?.abort();unsub();root.remove();}};
}

export function mountTextureLayerStack(ctx){
  const {project,host}=ctx,root=document.createElement('section');
  root.className='texture-slot-layers';
  const tools=document.createElement('div'),list=document.createElement('div');
  tools.className='editor-toolbar';tools.setAttribute('aria-label','纹理集图层操作');
  list.className='texture-set-list';root.append(tools,list);host.append(root);
  const menu=createContextActions('添加蒙版',ctx.error);
  let slot,active,stack,selection,writing=false,disposed=false;
  const channel=document.createElement('select');
  channel.setAttribute('aria-label','图层栈通道');
  channel.append(new Option('全部通道',''),...paintChannels.map(key=>new Option(channelSpecs[key].name,key)));
  tools.append(channel);
  enhanceSelectMenu(channel,{menuIcon:channelMenuIcon});
  channel.onchange=()=>{stack=null;sync();};
  function tool(icon,label,run){
    const button=document.createElement('button');button.type='button';button.onclick=run;
    chromeButton(button,icon,label);tools.append(button);return button;
  }
  async function edit(operation,after){
    if(writing||disposed||!slot)return;
    const origin=project.origin(),name=slot,before=project.textureSelection;
    writing=true;sync();
    try{
      const doc=await project.commands([{op:'textureSet',name,edit:operation}],origin);
      if(!disposed&&project.document?.id===doc.id&&before===project.textureSelection)after?.(doc.paint.textureSets[name].layers);
    }catch(error){stack=null;ctx.error(error);}
    finally{writing=false;if(!disposed)sync();}
  }
  const add=tool('fillLayer','新建填充层',()=>{
    const ids=new Set(stack.map(l=>l.id));
    void edit({op:'add',kind:'fill',patch:{name:'填充层 '+(stack.length+1),channels:{metallic:true,roughness:true,color:true},
      values:{color:'#808080',metallic:0,roughness:.5}}},layers=>{
        const created=layers.findLast(l=>!ids.has(l.id));if(created)project.selectTextureSet(slot,created.id);
      });
  });
  const addMask=tool('mask','添加蒙版',event=>{
    const layer=active,origin=project.origin(),name=slot;
    menu.open(event,'添加蒙版',[['添加黑色蒙版',0],['添加白色蒙版',1]].map(([label,value])=>({label,icon:'mask',run:()=>{
      if(project.document.id!==origin.id||project.document.revision!==origin.revision||slot!==name||active?.id!==layer.id)return;
      return edit({op:'update',id:layer.id,patch:{maskEnabled:true,maskBase:value}},()=>project.selectTextureSet(slot,layer.id,'mask'));
    }})),{anchor:addMask});
  });menu.bindTrigger(addMask);
  const remove=tool('trash','删除图层',()=>void edit({op:'remove',id:active.id},layers=>project.selectTextureSet(slot,layers.at(-1)?.id)));
  function sync(){
    const doc=project.document,selected=project.textureSelection;
    const name=doc&&selected?.name!==doc.source.material?selected?.name:null;
    root.hidden=!name;ctx.root.toggleAttribute('data-secondary-slot',!!name);
    if(!name){slot=null;stack=null;menu.close();return;}
    const layers=doc.paint.textureSets?.[name]?.layers;
    const rebuild=slot!==name||stack!==(layers??emptyLayers);
    slot=name;stack=layers??emptyLayers;
    active=stack.find(l=>l.id===selected.layerId)??stack.at(-1);
    add.disabled=writing||(!layers&&!!doc.paint.sourceMaterials?.[name]?.mark);
    remove.disabled=writing||!active||!!layerLockOwner(stack,active);
    addMask.disabled=remove.disabled||hasMaterialMask(active);
    if(channel.disabled!==writing)channel.disabled=writing;
    if(rebuild){
      menu.close();list.replaceChildren();
      for(const layer of [...stack].reverse()){
        const row=document.createElement('div');row.className='texture-layer-row';row.dataset.layerId=layer.id;
        const eye=document.createElement('button');eye.type='button';
        chromeButton(eye,layer.visible===false?'hidden':'eye',(layer.visible===false?'显示 ':'隐藏 ')+layer.name);
        eye.onclick=()=>void edit({op:'update',id:layer.id,patch:{visible:layer.visible===false}});
        eye.classList.add('layer-visibility');
        const thumbs=document.createElement('span');thumbs.className='layer-thumbs';
        for(const target of ['content','mask']){
          if(target==='mask'&&!hasMaterialMask(layer))continue;
          const b=document.createElement('button');b.type='button';b.dataset.target=target;
          b.className='texture-layer-thumb';b.title=(target==='mask'?'绘制蒙版 · ':'选择图层内容 · ')+layer.name;
          b.setAttribute('aria-label',b.title);
          if(target==='mask')b.innerHTML=workspaceIcons.mask;
          else b.style.backgroundColor=layer.values?.color??'#808080';
          b.onclick=()=>project.selectTextureSet(name,layer.id,target);thumbs.append(b);
        }
        const label=document.createElement('button');label.type='button';label.className='texture-set-row';
        label.textContent=layer.name;label.onclick=()=>project.selectTextureSet(name,layer.id);
        const operation=patch=>({op:'update',id:layer.id,patch});
        const controls=layerMixControls(layer,channel.value,{
          locked:!!layerLockOwner(stack,layer),isBusy:()=>writing||disposed||slot!==name,
          preview:patch=>project.draft(patch&&{op:'textureSet',name,edit:operation(patch)}),
          commit:patch=>edit(operation(patch))
        });
        row.append(thumbs,label,...controls,eye);list.append(row);
      }
    }
    for(const input of list.querySelectorAll('.layer-inline-opacity input[type=range],.layer-inline-blend select')){
      const disabled=writing||input.hasAttribute('data-layer-locked');
      if(input.disabled!==disabled)input.disabled=disabled;
    }
    if(rebuild||selection!==selected){
      selection=selected;
      for(const row of list.children){
        const current=row.dataset.layerId===active?.id;
        row.classList.toggle('active',current);
        const onMask=selected.target==='mask'&&selected.layerId===active?.id&&hasMaterialMask(active);
        for(const b of row.querySelectorAll('[data-target]'))b.setAttribute('aria-pressed',String(current&&b.dataset.target===(onMask?'mask':'content')));
        row.querySelector('.texture-set-row').setAttribute('aria-pressed',String(current));
      }
    }
  }
  const emptyLayers=[];
  const unsub=project.subscribe(({kind})=>{if(kind==='project'||kind==='textureSelection')sync();});sync();
  return {isEditing:()=>writing,dispose(){disposed=true;unsub();menu.dispose();root.remove();}};
}

export function mountTextureLayerProperties(ctx,bridge){
  const {host,project}=ctx,root=document.createElement('section');
  root.className='texture-slot-properties';
  root.innerHTML=`<div class="texture-set-body">
      <p data-target></p><fieldset hidden><div class="texture-set-parameters" data-content>
        <label>名称<input aria-label="图层名称" name="layerName"></label><label>颜色<span class="texture-set-color"><input aria-label="颜色" name="color" type="color"><span data-hex aria-hidden="true"></span></span></label>
        <label>粗糙度<input aria-label="粗糙度" name="roughness" data-scrub-number type="number" min="0" max="1" step=".01"></label>
        <label>颜色来源<select name="colorImage" aria-label="纹理集颜色来源"></select></label>
        <label>粗糙度来源<select name="roughnessImage" aria-label="纹理集粗糙度来源"></select></label>
      </div>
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
  const content=root.querySelector('[data-content]'),mask=root.querySelector('[data-mask]'),caption=root.querySelector('[data-target]');
  const surface=root.querySelector('[data-surface]');
  const fields=root.querySelector('fieldset');
  let slot,projectId,key,maskTarget,ink,maskRequest,writing=false,disposed=false,shown=true;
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
      const r=await fetch('/api/projects/'+doc.id+'/paint/live',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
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
    const selected=project.textureSelection,name=selected?.name??doc.source.material;
    const secondary=name!==doc.source.material;
    if(doc.id!==projectId||name!==slot){
      ink=null;maskRequest?.abort();disarm();
      if(doc.id!==projectId)currentLayer.clear();
      projectId=doc.id;slot=name;key=null;
    }
    const stackLayers=stack()?.layers??[];
    const layer=secondary?(stackLayers.find(l=>l.id===selected?.layerId)??stackLayers.at(-1)):
      stackLayers.find(l=>l.id===project.layerId);
    const onMask=hasMaterialMask(layer)&&(secondary?selected?.target==='mask'&&selected.layerId===layer.id:
      bridge.propertyTarget()?.target==='mask'&&!bridge.propertyTarget()?.multiple);
    root.hidden=!secondary&&!onMask;
    ctx.root.toggleAttribute('data-secondary-properties',secondary);
    const next=JSON.stringify([doc.id,doc.revision,slot,layer?.id,onMask]);
    if(next!==key){ink=null;maskRequest?.abort();if(!onMask||layer?.id!==currentLayer.get(slot))disarm();}
    currentLayer.set(slot,layer?.id);
    fields.hidden=!layer;fields.disabled=writing||!layer||!!layerLockOwner(stackLayers,layer);
    content.hidden=!secondary||onMask;mask.hidden=!onMask;
    const target=secondary&&onMask&&!layerLockOwner(stackLayers,layer)?JSON.stringify([doc.id,slot,layer.id]):null;
    if(target!==maskTarget){
      maskTarget=target;
      if(target&&!bridge.textureSetBrush)arm();
    }
    if(next===key)return;key=next;
    if(root.hidden)return;
    caption.textContent=layer?(onMask?'蒙版 · ':'')+layer.name:'当前纹理集还没有图层';
    for(const channel of ['color','roughness']){
      const select=field(channel+'Image'),bound=layer?.documentMaps?.[channel];
      select.replaceChildren(new Option(layer?.maps?.[channel]?'导入贴图':'图层数值',''),
        ...Object.entries(doc.paint.imageDocuments??{}).map(([id,image])=>new Option(image.name,id)));
      select.value=bound??'';select.disabled=layer?.kind!=='fill'||!!layer.materialId;syncSelectMenu(select);
      field(channel).disabled=!layer?.values||!!layer.maps?.[channel]||!!bound;
    }
    if(layer){field('layerName').value=layer.name;field('color').value=layer.values?.color??'#808080';field('roughness').value=layer.values?.roughness??.5;
      root.querySelector('[data-hex]').textContent=field('color').value.toUpperCase();}
    status.textContent='';
    if(onMask)void readMask(doc,layer);
  }
  function update(patch){void command({op:'update',id:item().id,patch});}
  for(const channel of ['color','roughness']){
    field(channel+'Image').onchange=event=>{
      const layer=item(),documentMaps={...layer.documentMaps},id=event.target.value;
      if(id)documentMaps[channel]=id;
      else delete documentMaps[channel];
      update({documentMaps,...(id?{channels:{...layer.channels,[channel]:true}}:{})});
    };
  }
  field('layerName').onchange=e=>update({name:e.target.value});
  field('color').onchange=e=>update({channels:{...item().channels,color:true},values:{...item().values,color:e.target.value}});
  field('roughness').onchange=e=>{if(e.target.reportValidity()&&e.target.value!=='')update({channels:{...item().channels,roughness:true},values:{...item().values,roughness:e.target.valueAsNumber}});};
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
    setVisible(value){shown=value;if(!value){maskTarget=null;ink=null;disarm();maskRequest?.abort();key=null;}else sync();},
    revealMaterialLayer(name,id){
      if(writing||ink||!project.document||!name)return false;
      const doc=project.document,stack=name===doc.source.material?doc.paint:doc.paint.textureSets?.[name];
      if(id&&!stack?.layers.some(layer=>layer.id===id))return false;
      project.selectTextureSet(name,id);
      if(name===doc.source.material&&id)project.selectLayer(id);
      key=null;sync();ctx.onChange();return true;
    },
    dispose(){disposed=true;disarm();maskRequest?.abort();unsub();root.remove();}
  };
}
