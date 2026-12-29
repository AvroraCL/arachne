import {levelLabel} from './material-levels.mjs';
import {createInlineBlendSelect,createInlineOpacityScrub,layerMixControls} from './material-layer-controls.mjs';
import {compositionKey} from './text-input.mjs';
import {maskEffectName,maskEffectBlends} from './paint-mask-effects.mjs';
import {paintChannels} from './paint-channels.mjs';
import {setSelectValue} from './paint-select.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {layerParent,layerChildren,materialLayerRows,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {libraryFill,materialDragType} from './smart-material-placement.mjs';
import {createMaterialLayerDrag} from './material-layer-drag.mjs';
import {effectIdAt,effectProp,colorEffectIcon,maskEffectIcon} from './material-stack-effects.mjs';
import {setupMaterialLayerMenus} from './material-layer-menus.mjs';

const $=id=>document.getElementById(id);

export function setupMaterialLayerStack(ctx,{
  paintTextEditor,maskThumbnails,inspectedMask,selectNewLayers,renderTexture,renderDrawingLayerSettings
}){
  const {
    session,names,element,localButton,button,api,run,command,render,updatePaintDraft,
    layer,lockOwner,setSelection,selectMaterialLayerById,selectedEffectId,
    saveCollapsedFolders,maskEditor,surfaceTools,uvSelection,bindEffectDrag,activateSurface
  }=ctx;
  let layerRename=null,revealedDrop=null;
  const collapsedEffects=new Set();
  const channelShortLabels={color:'色',metallic:'金',roughness:'粗',normal:'法',height:'高',emission:'发',alpha:'透',ao:'遮'};
  const materialLayerDrag=createMaterialLayerDrag({
    read:()=>session.doc,
    selection:()=>[...session.selection],
    canDrag:()=>!session.busy&&!maskEditor.isOpen()&&!surfaceTools.isEditing(),
    commit:(operation,{id,revision})=>run(()=>api('/api/projects/'+id+'/paint/commands',{revision,operations:[operation]})),
    applyShelfMaterial:async(type,resource,placement,{id,revision})=>{
      if(type===materialDragType&&(resource.projectId!==id||resource.revision!==revision))
        return run(()=>{throw Error('材质或工程已变化，请重新拖动');});
      if(type===materialDragType&&resource.libraryRevision===undefined)
        return run(()=>selectNewLayers([libraryFill(session.doc.paint,resource.id,{placement})]));
      const generation=session.layerSelectionGeneration;
      let imported;
      const saved=await run(async()=>{imported=await api('/api/projects/'+id+'/paint/library-import',{
        revision,libraryRevision:resource.libraryRevision??resource.revision,id:resource.id,placement
      });});
      if(saved&&session.doc?.id===id&&generation===session.layerSelectionGeneration){
        setSelection([imported.layerId??imported.resource.id],{followMaterial:false});render(true);session.areaSystem?.materialSelectionChanged();
      }
      return saved;
    }
  });

  function syncLayerSelection(){
    const maskId=session.paintTarget==='mask'?session.selected:null;
    for(const row of $('layers').querySelectorAll('.layer-row')){
      const {layerId}=row.dataset;
      row.toggleAttribute('data-active-layer',layerId===session.selected);
      row.querySelector('.layer-select').setAttribute('aria-pressed',String(session.selection.has(layerId)));
      row.querySelector('.layer-thumb')?.toggleAttribute('data-active',session.selection.size===1&&session.selected===layerId&&session.paintTarget==='material');
      row.toggleAttribute('data-isolated-layer',layerId===session.isolatedLayerId);
      if(session.isolatedLayerId){
        const item=session.doc.paint.layers.find(layer=>layer.id===layerId);
        row.toggleAttribute('data-isolated-away',layerId!==session.isolatedLayerId&&!isLayerUnder(item,session.isolatedLayerId));
      }else row.removeAttribute('data-isolated-away');
      const mask=row.querySelector('.layer-mask[aria-pressed]');
      if(mask)mask.setAttribute('aria-pressed',String(maskId===layerId));
    }
    for(const sub of $('layers').querySelectorAll('.layer-effect-row')){
      const active=session.selected===sub.dataset.effectLayerId&&sub.dataset.effectProp===effectProp(session.paintTarget)&&
        selectedEffectId()===sub.dataset.effectId;
      sub.toggleAttribute('data-active-effect',active);
      sub.querySelector('.layer-effect-select')?.setAttribute('aria-pressed',String(active));
    }
    $('exit-layer-isolation').hidden=!session.isolatedLayerId;
    maskThumbnails.sync();
  }
  function saveEffectFolds(){
    try{localStorage.setItem('arachne-effect-folds-'+session.doc.id,JSON.stringify([...collapsedEffects]));}catch{}
  }
  function revealEffects(id){
    if(collapsedEffects.delete(id))saveEffectFolds();
  }
  function openEffectSection(layerId,effectId,color){
    if(!session.doc||!effectId)return;
    const key=(color?'layerEffects:':'effect:')+session.doc.id+':'+layerId+':'+effectId;
    for(const form of document.querySelectorAll('#properties,.editor-properties[data-material-properties]')){
      form.propertySections??={};
      form.propertySections[key]=true;
      form.propertySections[color?'color-filters':'mask-edit']=true;
    }
  }
  async function focusLayerEffect(item,effectId,prop='maskEffects'){
    if(!item||!effectId||session.busy||surfaceTools.isEditing()||maskEditor.isOpen()||uvSelection.isTransforming())return;
    revealEffects(item.id);
    openEffectSection(item.id,effectId,prop==='layerEffects');
    if(prop==='maskEffects'){
      if(!await selectMaskTarget(item,{preserveEffect:effectId}))return;
    }else{
      setSelection([item.id]);
      session.activeEffect={layerId:item.id,effectId,prop};
      render();session.areaSystem?.materialSelectionChanged();
    }
    // Rebuilding the stack replaces the clicked button. Keep keyboard actions
    // (particularly Delete) scoped to the newly selected effect.
    const control=$('layers').querySelector('[data-active-effect] .layer-effect-select');
    control?.focus({preventScroll:true});
    control?.scrollIntoView({block:'nearest'});
  }
  async function selectMaskTarget(item,{altKey=false,mode='mask',maskBase=undefined,preserveEffect=null}={}){
    if(!item||session.busy||session.workArea==='modeling'&&!session.areaSystem||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    const hadMask=hasLayerMask(item);
    if(!hadMask){
      if(lockOwner(item))return;
      const projectId=session.doc.id,generation=session.layerSelectionGeneration;
      const base=maskBase!==undefined?maskBase:(altKey?0:(item.maskBase??1));
      if(!await run(()=>command([{op:'update',id:item.id,patch:{maskEnabled:true,maskBase:base}}])))return;
      if(session.doc?.id!==projectId||session.layerSelectionGeneration!==generation)return;
      item=session.doc.paint.layers.find(layer=>layer.id===item.id);if(!item)return;
    }
    const shouldInspect=hadMask&&altKey;
    const wasInspected=inspectedMask()?.id===item.id;
    session.isolatedLayerId=null;setSelection([item.id]);session.paintTarget='mask';
    session.activeEffect=preserveEffect?{layerId:item.id,effectId:preserveEffect,prop:'maskEffects'}:null;
    $('brush-erase').checked=false;
    session.inspectMask=shouldInspect&&!wasInspected;activateSurface(mode);render();session.areaSystem?.materialSelectionChanged();session.areaSystem?.maskTarget({openViewport:!shouldInspect,mode});
    if(!session.areaSystem&&session.workArea==='drawing')$('uv-view').focus({preventScroll:true});
    return true;
  }

  function clearLayerIsolation(){
    if(!session.isolatedLayerId)return;
    session.isolatedLayerId=null;
    syncLayerSelection();
    session.areaSystem?.sync();
    void renderTexture();
  }
  function clearMaterialInspection(){
    if(session.inspectMask){session.inspectMask=false;render(true);}
    else clearLayerIsolation();
  }
  function toggleLayerIsolation(item){
    if(session.busy||session.workArea==='modeling'&&!session.areaSystem||maskEditor.isOpen()||paintTextEditor.isOpen||surfaceTools.isEditing()||
       uvSelection.isDragging()||uvSelection.isTransforming())return;
    const next=session.isolatedLayerId===item.id?null:item.id;
    setSelection([item.id]);
    session.isolatedLayerId=next;
    setSelectValue($('source'),'live');setSelectValue($('compare-preview'),'');
    render(true);
  }
  $('exit-layer-isolation').onclick=clearLayerIsolation;
  function endLayerRename(restoreFocus=false){
    if(!layerRename)return null;
    const pending=layerRename;
    layerRename=null;
    pending.input.onblur=null;
    pending.input.remove();
    pending.button.hidden=false;
    if(restoreFocus)pending.button.focus({preventScroll:true});
    return pending;
  }
  function startLayerRename(id){
    if(!session.doc||session.busy||session.workArea==='modeling'&&!session.areaSystem||maskEditor.isOpen()||$('delivery-dialog').open||
       surfaceTools.isEditing()||uvSelection.isTransforming())return false;
    const item=session.doc.paint.layers.find(l=>l.id===id);
    const row=[...$('layers').children].find(node=>node.dataset.layerId===id);
    if(!item||!row||lockOwner(item))return false;
    if(layerRename?.id===id){layerRename.input.focus();return true;}
    endLayerRename();
    if(session.selection.size!==1||session.selected!==id){setSelection([id]);render(true);}
    const button=row.querySelector('.layer-select'),input=element('input');
    input.className='layer-inline-name';
    input.maxLength=100;
    input.value=item.name;
    input.setAttribute('aria-label','重命名图层');
    button.after(input);
    button.hidden=true;
    const pending={input,button,id,initial:item.name,projectId:session.doc.id,revision:session.doc.revision};
    layerRename=pending;
    function finish(save,focus){
      if(layerRename!==pending)return;
      const name=input.value.trim();
      endLayerRename(focus);
      if(!save||!name||name===pending.initial)return;
      const {projectId,revision}=pending;
      void run(()=>api('/api/projects/'+projectId+'/paint/commands',{revision,
        operations:[{op:'update',id,patch:{name}}]})).then(()=>{
        if(focus&&session.doc?.id===projectId){
          [...$('layers').children].find(node=>node.dataset.layerId===id)
            ?.querySelector('.layer-select')?.focus({preventScroll:true});
        }
      });
    }
    input.onblur=()=>finish(true,false);
    input.onkeydown=event=>{
      if(compositionKey(event)||!['Enter','Escape'].includes(event.key))return;
      event.preventDefault();
      finish(event.key==='Enter',true);
    };
    input.focus({preventScroll:true});
    input.select();
    return true;
  }
  function revealPlacedLayer(id){
    const stack=$('layers'),selector='[data-layer-id="'+CSS.escape(id)+'"]';
    if(!stack.querySelector(selector)&&layerSearch.value.trim()){
      revealedDrop=id;
      renderLayers();
    }
    stack.querySelector(selector)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  const layerPlacementView={
    filterText:()=>layerSearch.value,
    visibleLayerIds:()=>new Set([...$('layers').querySelectorAll('.layer-row')].map(row=>row.dataset.layerId)),
    openFolder:id=>{if(session.collapsedFolders.delete(id)){saveCollapsedFolders();renderLayers();}},
    revealPlaced:revealPlacedLayer
  };
  const stackBlank=$('layers').nextElementSibling;
  materialLayerDrag.bindStackEnd(stackBlank,layerPlacementView);
  function renderLayers(){
    if(revealedDrop!==session.selected)revealedDrop=null;
    const pending=endLayerRename();
    if(pending&&pending.input.value.trim()!==pending.initial){
      $('status').textContent='图层列表已更新，请重新命名';
    }
    const channel=$('layer-channel').value;
    const query=layerSearch.value.trim(),filtering=!!query;
    const rows=materialLayerRows(session.doc.paint.layers,{query,collapsed:session.collapsedFolders,revealId:revealedDrop});
    const stack=$('layers');
    const previous=stack.dataset.projectId===session.doc.id&&stack.dataset.material===(session.doc.source.material??'')
      ?new Map([...stack.children].filter(row=>row.dataset.layerId).map(row=>[row.dataset.layerId,row]))
      :new Map();
    const focused=document.activeElement;
    let replacementFocus=null;
    stack.dataset.projectId=session.doc.id;stack.dataset.material=session.doc.source.material??'';
    const nodes=[];
    for(const entry of rows){
      const row=renderLayer(entry,channel,filtering,rows),old=previous.get(entry.layer.id);
      if(old){
        if(focused?.parentElement===old&&focused.matches('button')){
          replacementFocus=row.querySelector('.'+CSS.escape(focused.classList[0]));
        }
        for(const selector of ['.layer-thumb canvas','.layer-mask canvas']){
          const existing=old.querySelector(selector),replacement=row.querySelector(selector);
          if(!existing||!replacement||existing.dataset.layerPreview!==replacement.dataset.layerPreview)continue;
          const state=existing.parentElement.dataset.thumbnailState;
          if(state)replacement.parentElement.dataset.thumbnailState=state;
          replacement.replaceWith(existing);
        }
      }
      nodes.push(row);
      if(!collapsedEffects.has(entry.layer.id)){
        for(const prop of ['layerEffects','maskEffects']){
          if(prop==='maskEffects'&&!hasLayerMask(entry.layer))continue;
          for(const [index,effect] of [...(entry.layer[prop]||[]).entries()].reverse()){
            nodes.push(renderLayerEffectRow(entry,effect,index,prop));
          }
        }
      }
    }
    stack.replaceChildren(...nodes);
    $('layer-search-empty').hidden=!filtering||rows.length!==0;
    syncLayerSelection();
    replacementFocus?.focus({preventScroll:true});
  }
  // Inline writes are serialized. Build complete channel maps and effect arrays
  // only when the queued command runs, after the previous receipt was applied.
  function queueLayerEdit(id,makePatch){
    const {id:projectId,source:{material}}=session.doc;
    return run(()=>{
      const doc=session.doc;
      const current=doc?.id===projectId&&doc.source.material===material&&doc.paint.layers.find(item=>item.id===id);
      if(!current)throw Error('材质图层已变化，请重新编辑');
      return command([{op:'update',id,patch:makePatch(current)}]);
    },null,{lightweight:true});
  }
  function renderLayerEffectRow({layer:l,depth,visible,lockOwner:owner},effect,index,prop){
    const color=prop==='layerEffects',effects=l[prop];
    const effectId=effectIdAt(effect,index);
    const label=maskEffectName(effect,session.doc.paint.assets);
    const mode=effect.blend||'replace';
    const sub=element('div');
    sub.className='layer-effect-row';
    sub.dataset.effectLayerId=l.id;
    sub.dataset.effectProp=prop;
    sub.dataset.effectId=effectId;
    sub.dataset.effectIndex=String(index);
    sub.style.setProperty('--layer-depth',depth);
    sub.toggleAttribute('data-effect-disabled',!effect.enabled);
    sub.toggleAttribute('data-mask-disabled',!color&&l.maskEnabled===false);
    sub.toggleAttribute('data-inherited-hidden',!l.visible||!visible);
    const branch=element('span');branch.className='layer-effect-branch';branch.setAttribute('aria-hidden','true');
    const select=localButton('',()=>{
      if(session.busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
      void focusLayerEffect(l,effectId,prop);
    });
    select.className='layer-effect-select';
    select.setAttribute('aria-pressed','false');
    const anchorSource=effect.kind==='anchor'?session.doc.paint.layers.find(item=>item.id===effect.source)?.name:null;
    select.title=(color?'图层效果':'蒙版效果')+' · '+label+(anchorSource?' · '+anchorSource:'')+' · 点击编辑参数 · 拖动排序 · Alt 拖动复制';
    const icon=element('span');icon.className='layer-effect-icon';icon.innerHTML=workspaceIcons[color?colorEffectIcon(effect.kind):maskEffectIcon(effect.kind)]||'';
    const name=element('span',anchorSource?label+'　'+anchorSource:label);name.className='layer-effect-name';
    select.append(icon,name);
    const replaceEffect=patch=>current=>{
      const stack=current[prop]||[];
      const target=stack.findIndex((item,i)=>effectIdAt(item,i)===effectId);
      if(target<0||stack[target].kind!==effect.kind)throw Error('效果已变化，请重新编辑');
      const next=stack.slice();
      next[target]={...next[target],...patch(next[target])};
      return {[prop]:next};
    };
    const blendControl=color?element('span',effect.channel?levelLabel(effect.channel):'颜色'):createInlineBlendSelect({
      isBusy:()=>session.busy,
      value:mode,
      choices:maskEffectBlends,
      title:label+'混合模式',
      ariaLabel:label+'混合模式',
      disabled:!!owner,
      onChange:blend=>queueLayerEdit(l.id,replaceEffect(()=>({blend})))
    });
    const opacityControl=createInlineOpacityScrub({
      isBusy:()=>session.busy,
      value:effect.opacity??1,
      title:label+' · 效果不透明度',
      ariaLabel:label+' · 效果不透明度',
      disabled:!!owner,
      onDraft:opacity=>updatePaintDraft(opacity===null?null:{op:'update',id:l.id,patch:replaceEffect(()=>({opacity}))(l)}),
      onCommit:opacity=>queueLayerEdit(l.id,replaceEffect(()=>({opacity})))
    });
    const toggle=localButton('',event=>{
      event.stopPropagation();
      if(owner||session.busy)return;
      void queueLayerEdit(l.id,replaceEffect(item=>({enabled:!item.enabled})));
    });
    toggle.className='layer-effect-visibility';
    toggle.innerHTML=effect.enabled?workspaceIcons.eye:workspaceIcons.hidden;
    toggle.disabled=!!owner;
    toggle.title=(effect.enabled?'停用 ':'启用 ')+label;
    toggle.setAttribute('aria-label',toggle.title);
    if(color)blendControl.className='layer-inline-blend-spacer layer-filter-kind';
    sub.append(branch,select,blendControl,opacityControl,toggle);
    if(!owner)bindEffectDrag({row:sub,handle:select,layer:l,prop,index,
      apply:next=>void run(()=>command([{op:'update',id:l.id,patch:{[prop]:next}}]))});
    return sub;
  }
  function renderLayer({layer:l,depth,visible,lockOwner:owner,open},channel,filtering,rows){
      const folder=l.kind==='group';
      const inheritedLock=!!owner&&owner!==l;
      const hasMask=hasLayerMask(l);
      const channelInactive=!!channel&&!folder&&!l.channels?.[channel];
      const row=element('div');row.className='layer-row';row.dataset.layerId=l.id;
      row.toggleAttribute('data-folder',folder);
      row.toggleAttribute('data-has-mask',hasMask);
      row.style.setProperty('--layer-depth',depth);
      row.toggleAttribute('data-layer-hidden',!l.visible);
      row.toggleAttribute('data-inherited-hidden',l.visible&&!visible);
      row.toggleAttribute('data-channel-inactive',channelInactive);
      row.toggleAttribute('data-locked',!!owner);

      const thumbs=element('div');thumbs.className='layer-thumbs';
      if(folder){
        const collapsed=!open;
        const disclosure=localButton('',()=>{
          if(session.busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
          if(collapsed)session.collapsedFolders.delete(l.id);
          else{
            session.collapsedFolders.add(l.id);
            if(isLayerUnder(layer(),l.id))setSelection([l.id]);
          }
          saveCollapsedFolders();
          render();
        });
        disclosure.className='layer-disclosure';
        disclosure.innerHTML=workspaceIcons.chevron;
        disclosure.setAttribute('aria-label',(collapsed?'展开 ':'收起 ')+l.name);
        disclosure.setAttribute('aria-expanded',String(!collapsed));
        disclosure.disabled=filtering;
        thumbs.append(disclosure);
      }
      const selectRow=event=>selectMaterialLayerById(l.id,event,filtering?rows:null);
      const thumbBtn=localButton('',selectRow);
      thumbBtn.className='layer-thumb-btn';
      thumbBtn.setAttribute('aria-label','选择图层内容 · '+l.name);
      thumbBtn.title='编辑图层内容 · '+l.name;
      const thumbnail=element('span');
      thumbnail.className='layer-thumb';
      if(folder){
        thumbnail.classList.add('folder-thumb');
        thumbnail.toggleAttribute('data-open',open);
        thumbnail.innerHTML=workspaceIcons.folderThumb;
      }else if(channelInactive||!paintChannels.some(key=>l.channels?.[key])){
        thumbnail.classList.add('empty-channel');
        thumbnail.textContent='–';
        thumbBtn.title=(names[channel]||'通道')+'未启用 · '+l.name;
      }else{
        // Route decals and mapped fills through the same isolated PBR pass as strokes.
        const canvas=element('canvas');
        canvas.width=canvas.height=128;
        canvas.dataset.layerPreview=channel;
        canvas.setAttribute('aria-hidden','true');
        thumbnail.append(canvas);
        thumbBtn.removeAttribute('title');
      }
      thumbBtn.append(thumbnail);
      thumbs.append(thumbBtn);

      let maskButton=null;
      if(hasMask){
        maskButton=localButton('',event=>{
          if(session.busy||maskEditor.isOpen()||surfaceTools.isEditing())return;
          if(event.shiftKey){
            if(owner)return;
            void queueLayerEdit(l.id,current=>({maskEnabled:current.maskEnabled===false}));
            return;
          }
          void selectMaskTarget(l,{altKey:event.altKey});
        });
        const maskLabel='绘制蒙版 · '+l.name;
        maskButton.className='layer-mask';
        maskButton.setAttribute('aria-description','Alt 单击查看 · Shift 单击启停 · 拖动移动 · Alt 拖动复制');
        maskButton.draggable=true;
        maskButton.toggleAttribute('data-mask-disabled',l.maskEnabled===false);
        maskButton.toggleAttribute('data-mask-effects',!!l.maskEffects?.length);
        maskButton.setAttribute('aria-label',maskLabel);
        const image=element('canvas');image.width=image.height=128;image.setAttribute('aria-hidden','true');
        maskButton.append(image);
        maskButton.setAttribute('aria-pressed',String(session.paintTarget==='mask'&&session.selected===l.id));
        thumbs.append(maskButton);
      }

      const node=localButton('',selectRow);
      node.className='layer-select';
      node.ondblclick=event=>{if(event.target.closest('.layer-title'))startLayerRename(l.id);};
      node.draggable=!owner;
      const meta=element('span');meta.className='layer-meta';
      const head=element('span');head.className='layer-head';
      const title=element('span',l.name);title.className='layer-title';title.title=l.name;
      head.append(title);
      if(owner){
        const lockBadge=element('span');lockBadge.className='layer-lock-badge';
        lockBadge.innerHTML=workspaceIcons.lock;
        lockBadge.title=inheritedLock?'由「'+owner.name+'」锁定':'图层已锁定（右键可解锁）';
        head.append(lockBadge);
      }
      meta.append(head);
      const submeta=element('span');submeta.className='layer-submeta';
      if(folder){
        const count=layerChildren(session.doc.paint.layers,l.id).length;
        if(count)submeta.append(element('span',count+' 个图层'));
      }else{
        const activeChannels=paintChannels.filter(key=>l.channels?.[key]);
        if(activeChannels.length){
          const pills=element('span');pills.className='layer-channel-pills';
          pills.title='已启用通道：'+activeChannels.map(key=>names[key]).join(' / ');
          for(const key of activeChannels){
            const pill=element('span',channelShortLabels[key]||key[0].toUpperCase());
            pill.className='layer-channel-pill';
            pill.dataset.channel=key;
            if(channel&&channel===key)pill.dataset.activeChannel='';
            pills.append(pill);
          }
          submeta.append(pills);
        }
      }
      if(l.geometryMask?.enabled){
        const badge=element('span','几何');
        badge.className='layer-anchor-badge';
        badge.title='几何蒙版 · '+(l.geometryMask.exclude?'排除 ':'仅包含 ')+l.geometryMask.objects.length+' 个部件';
        submeta.append(badge);
      }
      if(l.instanceId){
        const badge=element('span','实例');
        badge.className='layer-anchor-badge';
        badge.title='共享材质 · '+Object.entries(session.doc.paint.textureSets??{}).filter(([,s])=>s.layers.some(row=>row.instanceId===l.instanceId)).map(([name])=>name).join('、');
        submeta.append(badge);
      }
      if(l.anchorPoint){
        const anchorBadge=element('span','锚点');
        anchorBadge.className='layer-anchor-badge';
        anchorBadge.title='已发布涂装锚点，上方图层可在蒙版中「引用锚点」';
        submeta.append(anchorBadge);
      }
      const maskCount=hasMask?(l.maskEffects?.length||0):0,colorCount=l.layerEffects?.length||0;
      if(maskCount+colorCount){
        const collapsed=collapsedEffects.has(l.id);
        const badge=localButton('',()=>{
          if(collapsed)collapsedEffects.delete(l.id);
          else collapsedEffects.add(l.id);
          saveEffectFolds();
          renderLayers();
          $('layers').querySelector('[data-layer-id="'+CSS.escape(l.id)+'"] .layer-effects-toggle')?.focus({preventScroll:true});
        });
        badge.className='layer-effects-toggle';
        badge.setAttribute('aria-expanded',String(!collapsed));
        badge.title=(collapsed?'展开':'收起')+'效果 · '+[colorCount&&colorCount+' 个图层效果',maskCount&&maskCount+' 个蒙版效果'].filter(Boolean).join(' / ');
        badge.setAttribute('aria-label',badge.title);
        badge.innerHTML=workspaceIcons.chevron;
        badge.append(element('span',String(maskCount+colorCount)));
        thumbs.append(badge);
      }
      if(submeta.childElementCount)meta.append(submeta);
      node.append(meta);
      node.title=channel
        ?(l.channels?.[channel]?names[channel]+'　'+Math.round((l.channelOpacity?.[channel]??1)*100)+'%':names[channel]+'　未启用')
        :'双击名称重命名 · 右键更多操作 · 拖动排序';

      const [blendControl,opacityControl]=layerMixControls(l,channel,{
        locked:!!owner,isBusy:()=>session.busy,
        preview:patch=>updatePaintDraft(patch&&{op:'update',id:l.id,patch}),
        commit:makePatch=>queueLayerEdit(l.id,makePatch)
      });
      const visibility=localButton('',event=>{
        if(event.altKey){toggleLayerIsolation(l);return;}
        clearLayerIsolation();
        void queueLayerEdit(l.id,current=>({visible:!current.visible}));
      });
      visibility.className='layer-visibility';
      visibility.innerHTML=l.visible?workspaceIcons.eye:workspaceIcons.hidden;
      const visibilityLabel=(l.visible?'隐藏 ':'显示 ')+l.name;
      visibility.title=visibilityLabel+' · Alt 点击独显';
      visibility.setAttribute('aria-label',visibilityLabel);

      row.append(thumbs,node,blendControl,opacityControl,visibility);
      materialLayerDrag.bind(node,row,l.id,{...layerPlacementView,...(maskButton?{mask:maskButton}:{})});
      thumbBtn.draggable=node.draggable;
      thumbBtn.ondragstart=node.ondragstart;
      thumbBtn.ondragend=node.ondragend;
      return row;
  }
  function isLayerUnder(layer,folder){
    for(let parent=layer&&layerParent(layer);parent!=null;){
      if(parent===folder)return true;
      const ancestor=session.doc.paint.layers.find(item=>item.id===parent);
      parent=ancestor?layerParent(ancestor):null;
    }
    return false;
  }

  $('layer-channel').onchange=()=>{renderLayers();renderDrawingLayerSettings();};
  const layerSearch=$('layer-search'),layerSearchToggle=$('toggle-layer-search');
  function setLayerSearch(open,interactive=true){
    layerSearch.hidden=!open;
    layerSearchToggle.setAttribute('aria-expanded',String(open));
    if(open){if(interactive)layerSearch.focus({preventScroll:true});return;}
    revealedDrop=null;
    const hadQuery=!!layerSearch.value;
    layerSearch.value='';
    if(interactive){
      if(hadQuery)renderLayers();
      layerSearchToggle.focus({preventScroll:true});
    }
  }
  // Restore this panel after the document's layer rows exist. A filter may also
  // be showing the just-placed layer even when its name does not match.
  function mountLayerList(state){
    const scroller=$('layers').closest('.dock-content');
    let pending=state;
    return {
      sync(){
        if(!pending||!session.doc||!scroller.clientHeight)return;
        const saved=pending;pending=null;
        if(saved.projectId!==session.doc.id)return;
        setLayerSearch(!!saved.searchOpen||!!saved.query,false);
        layerSearch.value=saved.query||'';
        revealedDrop=saved.revealedDrop===session.selected?session.selected:null;
        renderLayers();
        scroller.scrollTop=saved.scroll||0;
      },
      getState:()=>pending??{projectId:session.doc?.id,searchOpen:!layerSearch.hidden,query:layerSearch.value,
        revealedDrop,scroll:scroller.scrollTop}
    };
  }
  layerSearchToggle.onclick=()=>setLayerSearch(layerSearch.hidden);
  layerSearch.oninput=()=>{revealedDrop=null;renderLayers();};
  layerSearch.onkeydown=event=>{
    if(event.key==='Escape'&&!compositionKey(event)){event.preventDefault();setLayerSearch(false);}
  };
  stackBlank.onclick=()=>{setSelection();render();session.areaSystem?.materialSelectionChanged();};
  $('exit-mask-inspection').onclick=clearMaterialInspection;

  const menus=setupMaterialLayerMenus(ctx,{
    inspectedMask,selectNewLayers,revealEffects,focusLayerEffect,selectMaskTarget,toggleLayerIsolation,
    startLayerRename,layerPlacementView,stackBlank
  });

  function restoreEffectFolds(id){
    collapsedEffects.clear();
    try{
      const stored=JSON.parse(localStorage.getItem('arachne-effect-folds-'+id));
      if(Array.isArray(stored))for(const key of stored)if(typeof key==='string')collapsedEffects.add(key);
    }catch{}
  }
  function sync(keepLayerRows){
    if(keepLayerRows&&(!revealedDrop||revealedDrop===session.selected))syncLayerSelection();
    else renderLayers();
  }
  return {
    ...menus,sync,renderLayers,mountLayerList,layerPlacementView,materialLayerDrag,
    isRenaming:()=>!!layerRename,startLayerRename,isLayerUnder,setLayerSearch,restoreEffectFolds,
    selectMaskTarget,clearLayerIsolation,clearMaterialInspection,toggleLayerIsolation,revealEffects,focusLayerEffect,revealPlacedLayer
  };
}
