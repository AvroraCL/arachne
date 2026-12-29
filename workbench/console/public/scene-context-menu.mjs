import {outlineCollectionSelection,outlineSelectable} from './scene-outline.mjs';
import {positionPopup} from './popup-position.mjs';
import {areaIcons,contextPopover,followMenuPointer} from './area-chrome.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {renamedObjects} from './scene-object-names.mjs';
import {shadingMenu} from './object-shading.mjs';
import {collectionEffectiveFlags,collectionObjectIds,normalizeSceneCollections,nextCollectionName} from './scene-collections.mjs';
import {fitMenuAxis,menuFocusIndex,planSceneOutline} from './uv-selection-geometry.mjs';

const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};

export function createSceneContextMenu({host,project,ctx,renderFlags,changeRendered,selectRows,readScene=()=>project.scene}){
  const menu=el('div','scene-context-menu');menu.popover='auto';menu.setAttribute('role','menu');menu.setAttribute('aria-label','物体操作');host.append(menu);
  followMenuPointer(menu);
  let snapshot=null;
  const {show,close}=contextPopover(menu);
  function current(requireIds=true){
    const scene=readScene();
    if(!scene||project.document?.id!==snapshot?.projectId||scene.binding!==snapshot.binding||scene.dragging||(requireIds&&snapshot.ids.some(id=>!scene.sceneItems.some(item=>item.id===id))))
      throw Error('物体目标已变化，请重新打开菜单');
    return scene;
  }
  function run(action,requireIds=true){Promise.resolve().then(()=>{current(requireIds);return action();}).catch(ctx.error).finally(close);}
  function position(x,y){const r=menu.getBoundingClientRect();positionPopup(menu,fitMenuAxis(x,innerWidth,r.width),fitMenuAxis(y,innerHeight,r.height));}

  function openSimpleRename({titleText,labelText,initial,maxLength=100,onSubmit,submitText='重命名'}){
    menu.replaceChildren();menu.setAttribute('role','dialog');menu.setAttribute('aria-label',titleText);
    const form=el('form','scene-rename-form'),title=el('strong','',titleText),label=el('label','',labelText),input=el('input');
    input.type='text';input.maxLength=maxLength;input.required=true;input.setAttribute('aria-label',labelText);input.value=initial;
    label.append(input);
    const preview=el('output','scene-rename-preview'),actions=el('div','scene-rename-actions'),cancel=el('button','','取消'),save=el('button','',submitText);
    cancel.type='button';cancel.onclick=close;save.type='submit';actions.append(cancel,save);
    form.append(title,label,preview,actions);menu.append(form);
    const update=()=>{const v=input.value.trim();save.disabled=!v;preview.textContent=v?'':'名称不能为空';};
    input.oninput=update;
    form.onsubmit=event=>{event.preventDefault();const name=input.value.trim();if(!name||save.disabled)return;save.disabled=true;run(()=>onSubmit(name));};
    update();position(snapshot.x,snapshot.y);input.focus();input.select();
  }

  function rename(){
    const items=current().sceneItems.map(item=>({...item,sourceName:item.label,label:project.document.paint.objectNames?.[item.label]||item.label})),batch=snapshot.ids.length>1;
    menu.replaceChildren();menu.setAttribute('role','dialog');menu.setAttribute('aria-label',batch?'批量重命名':'重命名物体');
    const form=el('form','scene-rename-form'),title=el('strong','',batch?'批量重命名 · '+snapshot.ids.length+' 个物体':'重命名物体'),label=el('label','',batch?'名称模板':'名称'),input=el('input');
    input.type='text';input.maxLength=200;input.required=true;input.setAttribute('aria-label',batch?'名称模板':'物体名称');input.value=batch?'{name}':items.find(item=>item.id===snapshot.ids[0]).label;label.append(input);
    const hint=el('p','',batch?'用 {name} 保留原名称，{n} 插入序号。':'名称自动保存到工程。'),preview=el('output','scene-rename-preview'),actions=el('div','scene-rename-actions'),cancel=el('button','','取消'),save=el('button','',batch?'重命名全部':'重命名');cancel.type='button';cancel.onclick=close;save.type='submit';actions.append(cancel,save);form.append(title,label,hint,preview,actions);menu.append(form);
    function update(){try{const names=renamedObjects(items,snapshot.ids,input.value);preview.textContent=Object.values(names).slice(0,3).join('、');save.disabled=false;}catch(error){preview.textContent=error.message;save.disabled=true;}}
    input.oninput=update;form.onsubmit=event=>{event.preventDefault();const names=renamedObjects(items,snapshot.ids,input.value),origin={id:snapshot.projectId,revision:snapshot.revision};save.disabled=true;run(()=>project.commands([{op:'renameObjects',names}],origin));};update();position(snapshot.x,snapshot.y);input.focus();input.select();
  }

  function openMove(at,ids){
    const scene=readScene(),doc=project.document;
    if(!doc||!scene?.binding||scene.dragging||!ids?.length)return;
    const names=new Map(scene.sceneItems.map(item=>[item.id,item.label]));
    const sources=ids.map(id=>names.get(id));
    if(sources.some(name=>!name))return;
    close();
    snapshot={ids:[...ids],projectId:doc.id,revision:doc.revision,binding:scene.binding,x:at.clientX,y:at.clientY};
    openAssignPicker(sources);
  }
  function openAssignPicker(sourceNames){
    const {collections,members}=normalizeSceneCollections(project.document?.paint.sceneCollections);
    const origin={id:snapshot.projectId,revision:snapshot.revision};
    const currentCols=new Set(sourceNames.map(n=>members[n]??null));
    const singleCol=currentCols.size===1?[...currentCols][0]:undefined;
    menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','移至集合');
    menu.append(el('div','scene-context-title','移至集合 · '+sourceNames.length+' 个物体'));
    const addRow=(label,icon,action,checked=false,depth=0)=>{
      const b=el('button');b.type='button';b.setAttribute('role','menuitem');b.setAttribute('aria-label',label);
      const glyph=el('span','scene-menu-icon');glyph.innerHTML=workspaceIcons[icon]||areaIcons[icon]||'';
      b.append(glyph,el('span','scene-menu-label',label),el('kbd','',checked?'✓':''));
      if(depth)b.style.paddingInlineStart=(6+Math.min(depth,7)*12)+'px';
      if(action)b.onclick=()=>run(action);
      menu.append(b);
      return b;
    };
    const create=addRow('新建集合','collectionNew');
    create.onclick=()=>openSimpleRename({
      titleText:'新建集合',labelText:'集合名称',initial:nextCollectionName(collections),submitText:'创建并移入',
      onSubmit:name=>project.commands([{op:'sceneCollections',action:'add',name,parentId:null,objects:sourceNames}],origin)
    });
    menu.append(el('hr'));
    function destination(label,collectionId,depth){
      const checked=singleCol===collectionId;
      const row=addRow(label,'collection',()=>checked?undefined:
        project.commands([{op:'sceneCollections',action:'assign',objects:sourceNames,collectionId}],origin),checked,depth);
      row.title=label;
      for(const child of collections)if(child.parentId===collectionId)destination(child.name,child.id,depth+1);
    }
    destination('场景集合（根级）',null,0);
    if(!menu.matches(':popover-open'))menu.showPopover();
    menu.scrollTop=0;position(snapshot.x,snapshot.y);create.focus({preventScroll:true});
  }

  function open(event,target=null,outlineIds=null,outlineActive=null){
    const present=()=>show(event,()=>{
      position(event.clientX,event.clientY);
      menu.querySelector('button:enabled')?.focus();
    });
    event.preventDefault();event.stopPropagation();close();const scene=project.scene;if(!scene||scene.dragging)return;
    const origin={id:project.document.id,revision:project.document.revision};

    function item(label,icon,action,enabled=true,shortcut='',{keepOpen=false,requireIds=true,hint=''}={}){
      const button=el('button');button.type='button';button.setAttribute('role','menuitem');button.setAttribute('aria-label',label);
      if(shortcut)button.setAttribute('aria-keyshortcuts',shortcut);
      button.disabled=!enabled;
      const glyph=el('span','scene-menu-icon');glyph.innerHTML=workspaceIcons[icon]||areaIcons[icon]||'';
      button.append(glyph,el('span','scene-menu-label',label),el('kbd','',hint||shortcut));
      button.onclick=()=>{
        if(keepOpen){try{action();}catch(error){ctx.error(error);close();}}
        else run(action,requireIds);
      };
      menu.append(button);
    }

    // 1. Collection row right-click
    if(target&&typeof target==='object'&&target.kind==='collection'){
      const colData=normalizeSceneCollections(project.document?.paint.sceneCollections);
      const col=colData.collections.find(c=>c.id===target.id);
      if(!col)return;
      const memberIds=collectionObjectIds(colData,col.id,scene.sceneItems);
      snapshot={ids:memberIds,projectId:origin.id,revision:origin.revision,binding:scene.binding,x:event.clientX,y:event.clientY};
      const visible=memberIds.filter(id=>scene.visibility.get(id)==='visible');
      const hidden=memberIds.filter(id=>scene.visibility.get(id)!=='visible');
      const flags=planSceneOutline({action:'context',target:null,selected:memberIds,outline:true,render:renderFlags(),
        items:scene.sceneItems.map(({id,label})=>({id,label,visible:scene.visibility.get(id)==='visible'}))});
      menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','集合操作');
      menu.append(el('div','scene-context-title','集合 · '+col.name));
      item('新建子集合','collectionNew',()=>project.commands([{op:'sceneCollections',action:'add',parentId:col.id}],origin),true,'',{requireIds:false});
      item('重命名集合','text',()=>openSimpleRename({
        titleText:'重命名集合',labelText:'集合名称',initial:col.name,
        onSubmit:name=>project.commands([{op:'sceneCollections',action:'rename',id:col.id,name}],origin)
      }),true,'F2',{keepOpen:true});
      const {excluded}=collectionEffectiveFlags(colData,col.id);
      item('选中集合内物体','marquee',()=>{
        const sel=outlineCollectionSelection(memberIds,current().visibility,excluded);
        if(sel.length)selectRows(sel,sel[0]);
      },!!selectRows&&memberIds.length>0&&!excluded);
      menu.append(el('hr'));
      item('隐藏集合内物体','hidden',()=>current(false).setVisibility(visible,false),visible.length>0,'',{requireIds:false});
      item('显示集合内物体','eye',()=>current(false).setVisibility(hidden,true),hidden.length>0,'',{requireIds:false});
      item('从渲染排除集合','renderCameraOff',()=>changeRendered(memberIds,false,origin),flags.canExclude,'',{requireIds:false});
      item('加入渲染','renderCamera',()=>changeRendered(memberIds,true,origin),flags.canInclude,'',{requireIds:false});
      menu.append(el('hr'));
      item('删除集合','trash',()=>project.commands([{op:'sceneCollections',action:'remove',id:col.id}],origin),true,'',{requireIds:false});
      present();
      return;
    }

    // 2. Scene camera row right-click
    if(target&&typeof target==='object'&&target.kind==='camera'){
      snapshot={ids:[],projectId:origin.id,revision:origin.revision,binding:scene.binding,x:event.clientX,y:event.clientY};
      const inCam=scene.inCameraView?.();
      menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','摄像机操作');
      menu.append(el('div','scene-context-title','主摄像机'));
      item(inCam?'退出相机视图':'进入相机视图','renderCamera',()=>current(false).toggleCamera?.(),true,'小键盘 0',{requireIds:false});
      item('更新相机到当前视角','focus',()=>{
        const camera=current(false).readCamera?.();
        if(camera)return project.commands([{op:'renderCamera',camera}],origin);
      },true,'',{requireIds:false});
      menu.append(el('hr'));
      item('移除摄像机','trash',()=>project.commands([{op:'renderCamera',camera:null}],origin),true,'',{requireIds:false});
      present();
      return;
    }

    // 2b. Bookmark camera row right-click
    if(target&&typeof target==='object'&&target.kind==='bookmarkCamera'){
      const entry=(project.document?.paint.renderBookmarks||[]).find(b=>b.id===target.id);
      if(!entry)return;
      snapshot={ids:[],projectId:origin.id,revision:origin.revision,binding:scene.binding,x:event.clientX,y:event.clientY};
      menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','机位摄像机操作');
      menu.append(el('div','scene-context-title','机位 · '+entry.name));
      item('进入此机位视角','renderCamera',()=>current(false).viewCameraPose?.(entry.camera,false),true,'',{requireIds:false});
      item('设为主摄像机','focus',()=>project.commands([{op:'renderCamera',camera:entry.camera}],origin),true,'',{requireIds:false});
      item('用当前视角更新','focus',()=>{
        const camera=current(false).readCamera?.();
        if(camera)return project.commands([{op:'renderBookmark',action:'update',id:entry.id,patch:{camera}}],origin);
      },true,'',{requireIds:false});
      item('重命名机位','text',()=>openSimpleRename({
        titleText:'重命名机位',labelText:'机位名称',initial:entry.name,maxLength:80,
        onSubmit:name=>project.commands([{op:'renderBookmark',action:'update',id:entry.id,patch:{name}}],origin)
      }),true,'F2',{keepOpen:true});
      menu.append(el('hr'));
      item('删除机位','trash',()=>project.commands([{op:'renderBookmark',action:'remove',id:entry.id}],origin),true,'',{requireIds:false});
      present();
      return;
    }

    // 3. Custom light row right-click
    if(target&&typeof target==='object'&&target.kind==='light'){
      const lighting=project.document?.paint.renderLighting;
      const light=lighting?.preset==='custom'?lighting.lights?.find(l=>l.id===target.id):null;
      if(!light)return;
      snapshot={ids:[],projectId:origin.id,revision:origin.revision,binding:scene.binding,x:event.clientX,y:event.clientY};
      const patchLights=nextLights=>project.commands([{op:'renderLighting',lighting:{...lighting,lights:nextLights}}],origin);
      menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','灯光操作');
      menu.append(el('div','scene-context-title','灯光 · '+light.name));
      item(light.enabled?'停用灯光':'启用灯光',light.enabled?'hidden':'eye',()=>patchLights(lighting.lights.map(l=>l.id===light.id?{...l,enabled:!l.enabled}:l)),true,'',{requireIds:false});
      item('重命名灯光','text',()=>openSimpleRename({
        titleText:'重命名灯光',labelText:'灯光名称',initial:light.name,maxLength:60,
        onSubmit:name=>patchLights(lighting.lights.map(l=>l.id===light.id?{...l,name}:l))
      }),true,'F2',{keepOpen:true});
      menu.append(el('hr'));
      item('删除灯光','trash',()=>patchLights(lighting.lights.filter(l=>l.id!==light.id)),true,'',{requireIds:false});
      present();
      return;
    }

    // 4. Object row or root / blank area right-click
    const id=typeof target==='number'?target:null;
    const {ids,activate,visible,hidden,canExclude,canInclude}=planSceneOutline({action:'context',target:id,
      selected:outlineIds||scene.selectedIds,outline:outlineIds!==null,render:renderFlags(),
      items:scene.sceneItems.map(({id,label})=>({id,label,visible:scene.visibility.get(id)==='visible'}))});
    const selectable=ids.every(key=>outlineSelectable(key,scene.visibility,scene.blockedIds));
    if(activate&&selectable)scene.select(id,false);
    const active=outlineIds===null?scene.activeId:outlineActive;
    snapshot={ids,projectId:origin.id,revision:origin.revision,binding:scene.binding,x:event.clientX,y:event.clientY};
    const sourceNames=ids.map(itemId=>scene.sceneItems.find(entry=>entry.id===itemId)?.label).filter(Boolean);
    menu.replaceChildren();menu.setAttribute('role','menu');menu.setAttribute('aria-label','物体操作');
    menu.append(el('div','scene-context-title',ids.length?'物体 · '+ids.length+' 已选':'场景集合'));

    if(ids.length){
      for(const entry of shadingMenu(project,ids,origin))item(entry.label,entry.icon,entry.run,true,'',{hint:entry.shortcut});
      menu.append(el('hr'));
      item(ids.length>1?'批量重命名':'重命名','text',rename,true,'F2',{keepOpen:true});
      const canEdit=selectable&&!!scene.editObjects&&!project.sceneElement;
      const hint=selectable?'':'含不可选物体';
      item('复制物体','copy',()=>current().editObjects('duplicateObjects',ids,active),canEdit,'Shift+D',{hint});
      if(ids.length>1)item('合并到活动物体','meshObject',()=>current().editObjects('joinObjects',ids,active),canEdit,'Ctrl+J',{hint});
      item('聚焦选中物体','focus',()=>current().frameObjects(ids),true);
      menu.append(el('hr'));
      item('新建集合','collectionNew',()=>project.commands([{op:'sceneCollections',action:'add',parentId:null,objects:sourceNames}],origin),true,'',{requireIds:false});
      item('移至集合','collection',()=>openAssignPicker(sourceNames),true,'M',{keepOpen:true});
      menu.append(el('hr'));
      item('隐藏选中物体','hidden',()=>current().setVisibility(visible,false),visible.length>0);
      item('显示选中物体','eye',()=>current().setVisibility(hidden,true),hidden.length>0);
      item('显示全部物体','eye',()=>current().showAll(),scene.hasHidden);
      menu.append(el('hr'));
      const change=v=>changeRendered(ids,v,origin);
      item('从渲染排除','renderCameraOff',()=>change(false),canExclude);
      item('加入渲染','renderCamera',()=>change(true),canInclude);
      menu.append(el('hr'));
      item('删除所选物体','trash',()=>current().deleteObjects(ids),selectable&&!!scene.deleteObjects,'Delete',{hint});
    }else{
      item('新建集合','collectionNew',()=>project.commands([{op:'sceneCollections',action:'add',parentId:null}],origin),true,'',{requireIds:false});
      menu.append(el('hr'));
      item('显示全部物体','eye',()=>current(false).showAll(),scene.hasHidden,'',{requireIds:false});
    }
    present();
  }
  menu.addEventListener('keydown',event=>{
    event.stopPropagation();
    if(event.isComposing)return;
    if(event.key==='Escape'){event.preventDefault();close();return;}
    if(event.target.closest('input')||!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();const buttons=[...menu.querySelectorAll('button:enabled')],index=buttons.indexOf(document.activeElement);
    buttons[menuFocusIndex(buttons.length,index,event.key,true)]?.focus();
  });
  return {open,openMove,close,dispose(){close();menu.remove();}};
}
