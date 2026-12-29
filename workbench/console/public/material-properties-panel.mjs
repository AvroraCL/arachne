import {isSelectionAsset} from './uv-selection-region.mjs';
import {compareMaterialMask} from './material-mask-compare.mjs';
import {maskEffectName,maskEffectLimit} from './paint-mask-effects.mjs';
import {paintChannels,channelSpecs,effectiveValues,channelBlendChoices,layerChannelBlend} from './paint-channels.mjs';
import {propertyHeading,propertySection,propertyChannelSwitch,propertyColorValue} from './paint-properties.mjs';
import {projectionIsCurrent} from './paint-surface-state.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {layerParent,layerChildren,paintAnchorSources,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {markingLayer,markKinds} from './marking-layer.mjs';
import {materialLayerDrop} from './material-layer-drag.mjs';
import {effectIdAt,saveEffectEdit,colorEffectIcon,maskEffectIcon,layerEffectKinds} from './material-stack-effects.mjs';
import {createMaterialPropertyControls} from './material-property-controls.mjs';
import {brushChannelKey,materialBrushChannels,readBrushChannels,setBrushChannel} from './material-brush-channels.mjs';

const $=id=>document.getElementById(id);

export function createMaterialProperties(ctx,stack,{
  liveContext,assetUrl,showAsset,syncPropertySaving,edit,paintColors,changePaintColors,maskOptions,
  viewportReady,editTextLayer,groupSelection,duplicateSelection,deliveryViewport,selectWorkArea,beginReprojection
}){
  const {
    session,names,element,localButton,button,api,run,command,refresh,render,
    layer,lockOwner,canAddLayer,setSelection,selectMaterialLayerById,selectedEffectId,
    saveCollapsedFolders,maskEditor,meshMaps,activateSurface,openMarking,materialLayerOperation,addAndSelect
  }=ctx;
  const {selectMaskTarget,renderLayers}=stack;
  const {
    clearPropertyDraft,hasPropertyDraft,clearFormDraft,field,livePropertyField,startMaterialTool,
    layerRelationships,appendMaskEffectParameters,renderEffectStack,propertyMapPicker,propertySlotCard
  }=createMaterialPropertyControls(ctx,stack,{liveContext,assetUrl,showAsset});

  function renderProperties(form=$('properties'),scope=null){
    form.dataset.materialProperties='';syncPropertySaving(form);
    clearFormDraft(form,scope);
    const scoped=scope!==null,l=scoped?session.doc.paint.layers.find(item=>item.id===scope.layerId):layer();
    if(scoped&&(scope.projectId!==session.doc.id||scope.layerId!=null&&!l)){
      form.replaceChildren(element('p','固定的材质图层不可用'));return;
    }
    if(!l){
      const empty=element('div');empty.className='property-empty-state';
      const hasLayers=!!session.doc.paint.layers.length;
      empty.append(element('p',hasLayers?'当前未选中材质图层，可在上方点选一层或新建：':'还没有材质图层，新建一层即可调材质或手绘：'));
      const actions=element('div');actions.className='property-empty-actions';
      const makeBtn=(label,icon,handler)=>{
        const btn=localButton('',handler);
        btn.innerHTML=(workspaceIcons[icon]||'')+'<span>'+label+'</span>';
        btn.disabled=!canAddLayer();
        return btn;
      };
      actions.append(
        makeBtn('新建填充层','fillLayer',()=>void run(()=>addAndSelect(materialLayerOperation('fill')))),
        makeBtn('参数化图形','marking',()=>openMarking()),
        makeBtn('新建绘制层','brush',()=>void run(async()=>{
          const docId=session.doc.id,existing=new Set(session.doc.paint.layers.map(item=>item.id));
          const result=await addAndSelect(materialLayerOperation('paint'));
          const created=result.paint.layers.find(item=>!existing.has(item.id));
          await refresh();
          if(session.doc?.id===docId&&created?.id===session.selected){
            if(session.areaSystem)session.areaSystem.openMaterialPainting();
            else activateSurface('paint');
          }
        }))
      );
      if(hasLayers){
        const top=layerChildren(session.doc.paint.layers,null).at(-1)||session.doc.paint.layers.at(-1);
        const pick=localButton('选中顶层图层',()=>{if(top)selectMaterialLayerById(top.id,{});});
        pick.className='property-empty-secondary';
        actions.append(pick);
      }
      empty.append(actions);
      form.replaceChildren(empty);
      return;
    }
    const revision=session.doc.revision,projectId=session.doc.id;
    const checkTarget=()=>{
      if(!form.isConnected||session.doc?.id!==projectId||session.doc.revision!==revision||scope?.layerId!=null&&!session.doc.paint.layers.some(item=>item.id===scope.layerId))throw Error('属性目标或工程修订已变化，请重新编辑');
    };
    const commandTarget=scoped?operations=>{checkTarget();return api('/api/projects/'+projectId+'/paint/commands',{revision,operations});}:command;
    const editTarget=scoped?patch=>commandTarget([{op:'update',id:l.id,patch}]):edit;
    const liveField=(text,type,value,makePatch,options)=>livePropertyField(text,type,value,makePatch,options,l||null);
    const showActions=()=>{
      const section=propertySection(form,'actions','图层操作',{open:false});
      appendLayerFolderPicker(section,[l],commandTarget);
      section.append(layerActions(l,{issue:commandTarget,add:scoped?(...operations)=>{checkTarget();return addAndSelect(...operations);}:addAndSelect}));
    };
    const ensureSelected=()=>{if(scoped&&l&&(session.selected!==l.id||session.selection.size!==1)){setSelection([l.id]);render();}};
    const values=effectiveValues(l.values||session.doc.paint.base);
    const choices=Object.values(session.doc.paint.assets).filter(asset=>!isSelectionAsset(asset)).map(a=>[a.id,a.name]);
    form.replaceChildren();
    if(!scoped&&session.selection.size>1){
      propertyHeading(form,{name:'已选 '+session.selection.size+' 个图层',type:'多选'});
      const actions=element('div');actions.className='bar';
      for(const visible of [true,false]){
        actions.append(button(visible?'显示所选':'隐藏所选',()=>command([{op:'update',ids:[...session.selection],patch:{visible}}])));
      }
      const group=button('收进新文件夹',groupSelection),duplicate=button('复制所选',duplicateSelection);
      const items=session.doc.paint.layers.filter(item=>session.selection.has(item.id));
      group.disabled=items.some(lockOwner);
      duplicate.disabled=items.some(item=>{const owner=lockOwner(item);return !!owner&&owner!==item;});
      actions.append(group,duplicate);
      const section=propertySection(form,'selection','图层操作');
      appendLayerFolderPicker(section,items,commandTarget);
      section.append(actions);return;
    }
    const maskTarget=(scoped?scope.target:session.paintTarget)==='mask'&&!!l;
    const prop=maskTarget?'maskEffects':'layerEffects';
    const focusedEffectId=scoped?scope.effectId:selectedEffectId();
    const effects=l[prop]||[];
    const focusedEffectIndex=focusedEffectId?effects.findIndex((effect,i)=>effectIdAt(effect,i)===focusedEffectId):-1;
    if(focusedEffectIndex>=0){
      const effect=effects[focusedEffectIndex];
      const label=maskEffectName(effect,session.doc.paint.assets);
      const mode=effect.blend||'replace';
      const sources=maskTarget?paintAnchorSources(session.doc.paint.layers,l).reverse():[];
      propertyHeading(form,{name:label,type:maskTarget?'蒙版效果':'图层效果',icon:maskTarget?maskEffectIcon(effect.kind):colorEffectIcon(effect.kind),scope:undefined});
      const nav=element('div');nav.className='property-effect-bar';
      const back=localButton('',()=>{
        session.activeEffect=null;
        render();session.areaSystem?.materialSelectionChanged();
      });
      back.className='property-effect-back';back.dataset.lockAction='view';
      back.innerHTML=workspaceIcons.return;
      back.append(element('span',maskTarget?'返回蒙版':'返回图层'));
      back.title='返回 '+l.name;
      const replaceEffect=patch=>({[prop]:effects.map((item,i)=>i===focusedEffectIndex?{...item,...patch}:item)});
      const change=patch=>editTarget(replaceEffect(patch));
      const applyEffects=next=>editTarget({[prop]:next});
      const enabledToggle=field('启用','checkbox',effect.enabled,enabled=>change({enabled}));
      enabledToggle.classList.add('property-effect-enabled');
      const ops=element('div');ops.className='property-effect-ops';
      const opBtn=(name,icon,handler,disabled=false)=>{
        const control=button('',handler);control.className='mask-effect-action';
        control.innerHTML=workspaceIcons[icon];control.title=name;control.setAttribute('aria-label',name);control.disabled=disabled;ops.append(control);
      };
      for(const [delta,text,icon] of [[1,'上移','moveUp'],[-1,'下移','moveDown']]){
        opBtn(text+label,icon,()=>{
          const next=effects.slice();
          [next[focusedEffectIndex],next[focusedEffectIndex+delta]]=[next[focusedEffectIndex+delta],next[focusedEffectIndex]];
          return applyEffects(next);
        },focusedEffectIndex+delta<0||focusedEffectIndex+delta>=effects.length);
      }
      opBtn('复制'+label,'copy',()=>{
        const id=crypto.randomUUID(),next=effects.slice();
        next.splice(focusedEffectIndex+1,0,{...structuredClone(effect),id});
        return saveEffectEdit(session,l.id,prop,focusedEffectId,id,()=>applyEffects(next));
      },effects.length>=maskEffectLimit);
      opBtn('删除'+label,'trash',()=>{
        return saveEffectEdit(session,l.id,prop,focusedEffectId,null,
          ()=>applyEffects(effects.filter((_,i)=>i!==focusedEffectIndex)));
      });
      nav.append(back,enabledToggle,ops);
      form.append(nav);
      const section=propertySection(form,'focused-effect',label+'参数',{open:true});
      const numeric=(key,name,options)=>liveField(name,'number',effect[key]??(key==='outWhite'?1:0),value=>replaceEffect({[key]:value}),{...options,previewMask:maskTarget});
      appendMaskEffectParameters(section,effect,label,mode,sources,change,numeric,null,!maskTarget,l,focusedEffectIndex);
      renderPropertyLock(form,l||null,scoped?1:session.selection.size);
      return;
    }
    propertyHeading(form,{name:l.name,
      type:maskTarget?'蒙版':({fill:'填充',paint:'绘制',decal:'投影',group:'文件夹'}[l?.kind]||'填充'),
      icon:maskTarget?'mask':({paint:'brush',decal:'image',group:'fillLayer'}[l?.kind]||'fillLayer'),
      scope:undefined});
    if(!scoped&&hasLayerMask(l)){
      const switcher=element('div');switcher.className='property-layer-targets';
      switcher.dataset.lockAction='view';
      for(const [key,label] of [['material','图层'],['mask','蒙版']]){
        const control=localButton(label,()=>{
          if(key===session.paintTarget||session.busy)return;
          if(key==='mask')void selectMaskTarget(l);
          else selectMaterialLayerById(l.id,{});
        });
        control.setAttribute('aria-pressed',String(key===session.paintTarget));
        switcher.append(control);
      }
      form.querySelector('.property-target').append(switcher);
    }
    const marking=markingLayer(l,session.doc.paint,session.doc.source.material);
    if(marking?.request?.mark){
      const info=marking.request.mark;
      const button=localButton('',()=>{checkTarget();openMarking({layer:l});});
      button.className='marking-edit-action';
      button.disabled=!!lockOwner(l)||!!marking.blocked;
      button.innerHTML=workspaceIcons.marking;
      button.append(element('span','编辑参数化图形'),element('small',markKinds[info.kind]));
      if(marking.blocked)button.title=marking.blocked;
      form.append(button);
    }
    layerRelationships(form,l,commandTarget);
    function preflight(label){
      const control=localButton(label,()=>startMaterialTool('preflight',l));
      control.dataset.lockAction='view';
      return control;
    }
    if(!maskTarget&&session.doc.source.format==='glb'){
      const mask=l.geometryMask;
      const section=propertySection(form,'geometry-mask','几何蒙版',{open:!!mask,
        hint:mask?(mask.enabled?(mask.exclude?'排除 ':'仅包含 ')+mask.objects.length+' 个部件':'已停用'):undefined});
      section.append(localButton('选择模型部件',()=>startMaterialTool('geometry',l)));
      const protect=localButton('连通块保护',()=>startMaterialTool('components',l));
      protect.title='选取物体内部独立部件，叠加可撤销的 UV 蒙版。对文件夹使用可保护其中所有图层。';
      section.append(protect);
      if(l.kind==='fill')section.append(preflight('覆盖预检'));
      if(mask){
        section.append(field('启用几何蒙版','checkbox',mask.enabled,enabled=>editTarget({geometryMask:{...mask,enabled}})),
          field('覆盖范围','select',mask.exclude?'exclude':'include',mode=>editTarget({geometryMask:{...mask,exclude:mode==='exclude'}}),
            {choices:[['include','仅包含所选'],['exclude','排除所选']]}),
          button('移除几何蒙版',()=>editTarget({geometryMask:null})));
      }
    }
    function addMaskProperties(){
      const mask=propertySection(form,maskTarget?'mask-edit':'mask','蒙版',{open:maskTarget,hint:hasLayerMask(l)?'已添加':undefined});
      if(l.mask&&session.doc.paint.assets[l.mask]){
        const maskRow=element('div');maskRow.className='property-channel-slot-row property-mask-slot-row';
        const head=element('div');head.className='property-channel-head';head.title='灰度蒙版 · 线性';
        head.append(element('span','灰度蒙版'),element('small','线性'));
        const picker=propertyMapPicker({
          label:'灰度蒙版',title:'更换灰度蒙版贴图',value:l.mask,choices:[['','无'],...choices],
          icon:workspaceIcons.chevron,onChange:value=>editTarget({mask:value||null})
        });
        maskRow.append(head,propertySlotCard({assetId:l.mask,channelLabel:'灰度蒙版',picker,onClear:()=>editTarget({mask:null})}));
        mask.append(maskRow);
      }else mask.append(field('灰度蒙版','select',l.mask,mask=>editTarget({mask:mask||null}),{choices:[['','无'],...choices]}));
      if(!l.mask){
        const base=l.maskBase??1,choices=[['1','白色（显示）'],['0','黑色（遮盖）']];
        if(base>0&&base<1)choices.unshift([String(base),'灰度 '+Number((base*100).toFixed(3))+'%']);
        mask.append(field('蒙版底色','select',String(base),value=>editTarget({maskBase:Number(value)}),{choices}));
      }
      if(hasLayerMask(l))mask.append(field('使用蒙版','checkbox',l.maskEnabled!==false,maskEnabled=>editTarget({maskEnabled})));
      if(hasLayerMask(l))mask.append(localButton('蒙版对比',()=>compareMaterialMask(session.doc,l)));
      if(l.maskEffects?.length)mask.append(localButton('保存为智能蒙版',()=>session.libraryUI.saveSmart(l.id,'smartMasks')));
      mask.append(localButton('网格贴图',()=>{if(!session.busy)meshMaps.open(l);}));
      mask.append(button('编辑图片蒙版',()=>maskEditor.open(maskOptions(l))));
      mask.append(localButton(session.areaSystem?'在三维视口中绘制蒙版':session.workArea==='drawing'?'在画布上绘制蒙版':'在模型上绘制蒙版',()=>{
        ensureSelected();
        if(session.areaSystem)void selectMaskTarget(l);
        else if(!session.busy&&!maskEditor.isOpen())activateSurface('mask');
      }));
      mask.append(renderEffectStack(form,l,editTarget,liveField));
    }
    if(l?.kind==='group'){
      if(!maskTarget){
        const general=propertySection(form,'folder','文件夹设置');
        const visibility=field('显示文件夹','checkbox',l.visible,visible=>editTarget({visible}));
        visibility.dataset.lockAction='visibility';
        general.append(field('名称','text',l.name,name=>editTarget({name})),visibility,
          liveField('文件夹不透明度','number',l.opacity??1,opacity=>({opacity}),{min:0,max:1,resetValue:1}));
      }
      addMaskProperties();
      showActions();
      renderPropertyLock(form,l||null,scoped?1:session.selection.size);
      return;
    }
    if(l){
      const general=propertySection(form,'layer','图层设置',{open:false});
      if(l.kind!=='group')general.append(field('发布涂装锚点','checkbox',!!l.anchorPoint,anchorPoint=>editTarget({anchorPoint})));
      general.append(field('颜色混合','select',layerChannelBlend(l,'color'),blend=>editTarget({blend}),
        {choices:channelBlendChoices('color')}));
      const visibility=field('可见','checkbox',l.visible,visible=>editTarget({visible}));
      visibility.dataset.lockAction='visibility';
      general.append(field('名称','text',l.name,name=>editTarget({name})),visibility,
        liveField('整层不透明度','number',l.opacity,opacity=>({opacity}),{min:0,max:1,resetValue:1}));
    }
    if(!maskTarget&&(layerEffectKinds(l).length||l.layerEffects?.length)){
      const section=propertySection(form,'color-filters','图层效果',{open:!!l.layerEffects?.length});
      section.append(renderEffectStack(form,l,editTarget,liveField,true));
    }
    if(!maskTarget&&l.kind==='fill'){
      const tiling=l.tiling||{repeat:1,rotation:0,offsetX:0,offsetY:0};
      const projection=l.fillProjection||{mode:'uv',scale:1,rotation:[0,0,0],blend:.5};
      const tri=projection.mode!=='uv';
      const group=propertySection(form,'uv','填充投影',{open:tri||!!l.tiling||!!l.materialId||!!Object.keys(l.maps||{}).length});
      group.append(field('投影方式','select',projection.mode,mode=>editTarget({fillProjection:{...projection,mode}}),
        {choices:[['uv','UV'],['triplanar','三平面'],['cylindrical','圆柱'],['spherical','球形'],['warp','变形']]}));
      if(tri){
        group.append(localButton('视口调整投影',()=>startMaterialTool('projection',l)));
        group.append(liveField('投影缩放','number',projection.scale,scale=>({fillProjection:{...projection,scale}}),
          {min:.03125,max:20,dragSpeed:.01}));
        for(const [i,axis] of ['X','Y','Z'].entries()){
          group.append(liveField('旋转 '+axis+' (°)','number',projection.rotation[i],angle=>({
            fillProjection:{...projection,rotation:projection.rotation.map((v,j)=>i===j?angle:v)}
          }),{min:-360,max:360,dragSpeed:.5}));
        }
        if(projection.mode==='triplanar')group.append(liveField('轴向混合','number',projection.blend,blend=>({fillProjection:{...projection,blend}}),{min:0,max:1,dragSpeed:.01}));
        {
          const offset=projection.offset||[0,0,0];
          for(const [i,axis] of ['X','Y','Z'].entries()){
            if(i===2&&projection.mode==='warp')continue;
            group.append(liveField('偏移 '+axis,'number',offset[i],n=>({fillProjection:{...projection,offset:offset.with(i,n)}}),{min:-5,max:5,dragSpeed:.005}));
          }
          if(projection.mode==='warp'){
            const corners=projection.corners||Array.from({length:4},()=>[0,0]);
            group.append(liveField('弯曲','number',projection.bend??0,bend=>({fillProjection:{...projection,bend}}),{min:-1,max:1,dragSpeed:.005}));
            for(const [i,title] of ['左下','右下','左上','右上'].entries())for(const [j,axis] of ['X','Y'].entries()){
              group.append(liveField(title+' '+axis,'number',corners[i][j],n=>({fillProjection:{...projection,corners:corners.with(i,corners[i].with(j,n))}}),{min:-1,max:1,dragSpeed:.005}));
            }
          }
          group.append(button('重置投影',()=>editTarget({fillProjection:{mode:projection.mode,scale:1,rotation:[0,0,0],blend:.5}})));
        }
      }else group.append(field('重复平铺','checkbox',!!l.tiling,enabled=>editTarget({tiling:enabled?tiling:null})));
      if(!tri&&l.tiling){
        const separate=tiling.repeatY!==undefined;
        group.append(field('独立控制 X / Y','checkbox',separate,enabled=>{
          const {repeatY,...common}=tiling;
          return editTarget({tiling:enabled?{...common,repeatY:tiling.repeat}:common});
        }));
        for(const [key,label,min,max,speed] of [
          ['repeat',separate?'横向重复':'重复次数',.05,32,.035],
          ...(separate?[['repeatY','纵向重复',.05,32,.035]]:[]),
          ['rotation','旋转角度',-360,360,.5],['offsetX','横向偏移',-1,1,.008],['offsetY','纵向偏移',-1,1,.008]
        ])group.append(liveField(label,'number',tiling[key],value=>({tiling:{...tiling,[key]:value}}),{min,max,dragSpeed:speed}));
      }
    }
    const material=maskTarget?null:propertySection(form,'material','材质');
    const channels=element('div');channels.className='property-channel-switches';channels.setAttribute('role','group');channels.setAttribute('aria-label','材质通道');
    material?.append(channels);
    if(material&&session.areaSystem&&l.kind==='paint'&&paintChannels.some(name=>l.channels[name])){
      const key=brushChannelKey(session.doc.id,session.doc.source.material,l.id);
      const selected=materialBrushChannels(l.channels,readBrushChannels(key));
      const brush=element('div');
      brush.className='property-channel-switches';
      brush.setAttribute('role','group');brush.setAttribute('aria-label','笔刷写入通道');
      brush.append(element('span','笔刷写入'));
      for(const name of paintChannels.filter(name=>l.channels[name])){
        const label=element('label'),input=element('input');
        input.type='checkbox';input.checked=selected[name];
        input.dataset.brushChannel=name;input.dataset.brushTarget=key;
        input.setAttribute('aria-label','笔刷写入'+names[name]);
        input.onchange=()=>{
          if(!input.checked&&!brush.querySelector('input:checked')){
            input.checked=true;
            $('status').textContent='请至少保留一个笔刷写入通道';
            return;
          }
          setBrushChannel(key,name,input.checked);
          for(const other of document.querySelectorAll('input[data-brush-channel]')){
            if(other.dataset.brushTarget===key&&other.dataset.brushChannel===name)other.checked=input.checked;
          }
        };
        label.append(input);
        label.title='只影响当前图层的新笔触 · 二维贴图和三维视口共用 · 取样材质使用全部已启用通道';
        brush.append(propertyChannelSwitch(label,names[name]));
      }
      material.append(brush);
    }
    if(!maskTarget&&l?.kind==='fill'){
      const source=element('div');source.className='property-material-source';material.append(source);
      source.append(field('引用材质','select',l.materialId||'',async materialId=>{await editTarget({materialId:materialId||null});if(materialId)session.libraryUI.select('materials',materialId);},
        {choices:[['','独立材质值'],...Object.entries(session.doc.paint.materials||{}).map(([id,m])=>[id,m.name])]}));
      if(l.materialId){
        const linkedMat=session.doc.paint.materials?.[l.materialId];
        const card=element('div');card.className='property-slot-card property-linked-card';
        const openBtn=localButton('',()=>session.libraryUI.select('materials',l.materialId));
        openBtn.className='property-image-slot property-doc-slot';openBtn.dataset.lockAction='view';
        openBtn.title='在节点编辑器中查看或编辑此引用材质';
        const badge=element('span');badge.className='property-slot-doc-thumb';badge.innerHTML=workspaceIcons.material;
        const text=element('span');text.className='property-slot-info';
        text.append(element('strong',linkedMat?.name||'已引用材质'),element('small','点击编辑材质节点'));
        openBtn.append(badge,text);
        const actions=element('div');actions.className='property-slot-actions';
        const editBtn=localButton('',()=>session.libraryUI.select('materials',l.materialId));
        editBtn.className='property-slot-action';editBtn.dataset.lockAction='view';
        editBtn.innerHTML=workspaceIcons.pen;editBtn.title='编辑材质节点';editBtn.setAttribute('aria-label','编辑材质节点');
        const detachBtn=button('',()=>editTarget({materialId:null}));
        detachBtn.className='property-slot-action property-slot-clear';
        detachBtn.innerHTML=workspaceIcons.close;detachBtn.title='断开引用，恢复独立材质值';detachBtn.setAttribute('aria-label','断开引用材质');
        actions.append(editBtn,detachBtn);
        card.append(openBtn,actions);
        source.append(card);
      }
    }
    for(const key of paintChannels){
      if(!material)break;
      const enabled=l.channels[key]===true;
      const toggle=field('启用'+names[key],'checkbox',enabled,value=>editTarget({channels:{...l.channels,[key]:value}}));
      const pill=propertyChannelSwitch(toggle,names[key]);
      pill.title=names[key]+' · Alt 点击独选此通道';
      pill.addEventListener('click',event=>{
        if(!event.altKey)return;
        event.preventDefault();event.stopPropagation();
        if(session.busy||lockOwner(l))return;
        const alreadySolo=paintChannels.every(k=>!!l.channels[k]===(k===key));
        const standard=new Set(['color','metallic','roughness','normal','height']);
        const next=Object.fromEntries(paintChannels.map(k=>[k,alreadySolo?standard.has(k):k===key]));
        void run(()=>editTarget({channels:next}),null,{lightweight:true});
      },true);
      channels.append(pill);
      if(!enabled||l?.materialId)continue;
      const section=element('fieldset');section.className='property-channel';section.dataset.channel=key;
      const spaceFull=channelSpecs[key].srgb?'sRGB':key==='normal'?'OpenGL 切线空间':'线性';
      const spaceShort=channelSpecs[key].srgb?'sRGB':key==='normal'?'切线':'线性';
      section.append(element('legend',names[key]));
      const canAssignMap=l&&!l.materialId&&l.kind!=='paint'&&(key!=='color'||l.kind==='fill');
      const mapAssetId=l?.maps?.[key]||(key==='color'&&l?.kind==='decal'?l.image:null);
      const mapDocId=l?.documentMaps?.[key]||null;
      const hasAssignedSlot=!!(mapAssetId&&session.doc.paint.assets[mapAssetId])||!!(mapDocId&&session.doc.paint.imageDocuments?.[mapDocId]);
      const mapChoices=canAssignMap?[['','使用数值'],...choices,...(l.kind==='fill'?Object.entries(session.doc.paint.imageDocuments??{}).map(([id,d])=>['document:'+id,'图像文档 · '+d.name]):[])]:null;
      const applyMapValue=asset=>{
        const maps={...l.maps},documentMaps={...l.documentMaps};delete maps[key];delete documentMaps[key];
        if(asset.startsWith('document:'))documentMaps[key]=asset.slice(9);else if(asset)maps[key]=asset;
        return editTarget({maps,...(l.kind==='fill'?{documentMaps}:{})});
      };
      if(hasAssignedSlot){
        const row=element('div');row.className='property-channel-slot-row';
        const head=element('div');head.className='property-channel-head';head.title=names[key]+' · '+spaceFull;
        head.append(element('span',names[key]),element('small',spaceShort));
        const currentMapVal=mapDocId?'document:'+mapDocId:l?.maps?.[key]||'';
        const picker=canAssignMap?propertyMapPicker({
          label:names[key]+'贴图',title:'更换'+names[key]+'贴图或图像文档',value:currentMapVal,
          choices:mapChoices,icon:workspaceIcons.chevron,onChange:applyMapValue
        }):null;
        const canClear=canAssignMap&&!(key==='color'&&l?.kind==='decal');
        row.append(head,propertySlotCard({
          assetId:mapDocId?null:mapAssetId,
          documentId:mapDocId,
          channelLabel:names[key],
          picker,
          onClear:canClear?()=>applyMapValue(''):null
        }));
        section.append(row);
      }else{
        const type=channelSpecs[key].type==='color'?'color':'number',range={min:0,max:1,resetValue:channelSpecs[key].value};
        const patch=value=>({values:{...values,[key]:value}});
        let control;
        if(l?.kind==='paint'&&key==='color'&&(session.workArea==='drawing'||session.areaSystem)){
          control=field('前景色',type,paintColors.pair('paint').foreground,
            value=>changePaintColors(()=>paintColors.set('paint','foreground',value),'paint'),range);
          control.querySelector('input').dataset.paintForeground='true';
        }else control=l?.kind==='paint'
          ?field(names[key],type,values[key],value=>editTarget(patch(value)),range)
          :liveField(names[key],type,values[key],patch,range);
        if(control.matches('label:has(input[type=color])'))propertyColorValue(control);
        control.classList.add('property-channel-value');
        const caption=control.querySelector(':scope>span:first-child:not(.workspace-range-field)');
        if(caption)caption.title=names[key]+' · '+spaceFull;
        if(canAssignMap){
          const uniformRow=element('div');uniformRow.className='property-channel-uniform';
          const picker=propertyMapPicker({
            label:names[key]+'贴图',title:'指定'+names[key]+'贴图或图像文档',value:'',
            choices:mapChoices,icon:workspaceIcons.image,onChange:applyMapValue
          });
          uniformRow.append(control,picker);
          section.append(uniformRow);
        }else section.append(control);
      }
      material.append(section);
    }
    if(material&&l?.materialId&&Object.keys(session.doc.paint.imageDocuments??{}).length){
      const bound=Object.keys(l.documentMaps??{}).length;
      const drawings=propertySection(form,'linked-drawings','绘制贴图',{open:bound>0});
      const docs=Object.entries(session.doc.paint.imageDocuments).map(([id,image])=>[id,image.name]);
      for(const key of paintChannels){
        if(!l.channels[key])continue;
        const documentId=l.documentMaps?.[key]||'';
        drawings.append(field(names[key],'select',documentId,id=>{
          const documentMaps={...l.documentMaps};
          if(id)documentMaps[key]=id;else delete documentMaps[key];
          return editTarget({documentMaps});
        },{choices:[['','沿用库材质'],...docs]}));
        if(documentId)drawings.append(localButton('编辑'+names[key]+'贴图',()=>session.areaSystem.openImage(documentId)));
      }
    }
    if(!maskTarget&&(session.areaSystem||session.workArea==='material')&&l.kind==='paint')material.append(localButton('在三维视口中绘制',()=>{
      ensureSelected();
      if(session.areaSystem){session.areaSystem.openMaterialPainting();return;}else if(!selectWorkArea('drawing'))return;
      activateSurface('paint');
    }));
    if(!maskTarget&&l.kind==='decal'){
      const projection=propertySection(form,'projection',l.space==='uv'?'图像变换':'投影');
      if(l.text)projection.append(localButton('编辑文字',()=>editTextLayer(l)));
      else projection.append(field(l.space==='uv'?'画布图片':'贴花 PNG','select',l.image,image=>editTarget({image}),{choices}));
      if(l.projector){
        if(!projectionIsCurrent(session.doc,l))projection.append(element('small','贴花已随模型保留；重新放置可调整位置。'));
        for(const [key,label,min,max] of [['size','投影尺寸',.02,40],['rotation','旋转角度',-36000,36000]])
          projection.append(liveField(label,'number',l.projector[key],value=>({projector:{...l.projector,[key]:value}}),
            {min,max,dragSpeed:key==='rotation'?.5:undefined}));
        const p=l.projector,split=p.frontDepth!=null;
        const depthField=(key,label)=>liveField(label,'number',p[key],value=>({projector:{...p,[key]:value}}),
          {min:.005,max:15,dragSpeed:.001});
        projection.append(field('分开前后深度','checkbox',split,enabled=>{
          const projector={...p};
          if(enabled)projector.frontDepth=p.depth;
          else delete projector.frontDepth;
          return editTarget({projector});
        }));
        if(split)projection.append(depthField('frontDepth','向外深度'));
        projection.append(depthField('depth',split?'向内深度':'前后深度'),
          liveField('最大夹角 (°)','number',p.maxAngle??81.373,value=>({projector:{...p,maxAngle:value}}),
            {min:1,max:90,dragSpeed:.5,resetValue:60}),
          field('遮挡范围','select',p.occlusion??'scene',occlusion=>editTarget({projector:{...p,occlusion}}),
            {choices:[['scene','整个模型'],['volume','仅投影范围内']]}));
        const hint=element('small','减小夹角可避开陡斜面。'+(p.occlusion==='volume'?'向外深度之外的零件不会遮挡贴花。':'前方零件即使在投影范围外也会遮挡贴花。'));
        projection.append(hint);
        if(session.doc.source.format==='glb'&&projectionIsCurrent(session.doc,l))
          projection.append(preflight('投影预检'));
        for(const [index,axis] of ['X','Y','Z'].entries())
          projection.append(liveField('位置 '+axis,'number',Number(l.projector.center[index].toFixed(5)),value=>{
            const center=l.projector.center.slice();center[index]=value;
            return {projector:{...l.projector,center}};
          },{min:-1000,max:1000,dragSpeed:.02}));
        if(session.areaSystem||session.workArea==='material')projection.append(localButton('在模型上重新放置',()=>{
          ensureSelected();
          beginReprojection(l.id);
        }));
        if(session.areaSystem||session.workArea==='material')projection.append(button('投影对齐当前视角',()=>{
          if(session.areaSystem?!session.areaSystem.deliveryViewport():!viewportReady())throw Error('请先打开三维视图');
          const {normal,up}=deliveryViewport().viewFrame();
          return editTarget({projector:{...l.projector,normal,up}});
        }));
      }else for(const [key,range] of Object.entries({
        x:{min:0,max:1},y:{min:0,max:1},scale:{min:.01,max:4},rotation:{dragSpeed:.5}
      })){
        const label=l.space==='uv'?{x:'画布位置 X',y:'画布位置 Y',scale:'图片缩放',rotation:'旋转角度'}[key]:names[key];
        projection.append(liveField(label,'number',l[key],value=>({[key]:value}),range));
      }
    }
    addMaskProperties();
    showActions();
    renderPropertyLock(form,l||null,scoped?1:session.selection.size);
  }
  function renderPropertyLock(form=$('properties'),active=layer(),count=session.selection.size){
    const owner=lockOwner(active);
    if(!owner||count!==1)return;
    const note=element('small',owner===active?'图层已锁定':'由「'+owner.name+'」锁定');
    note.className='property-lock-note';
    form.firstElementChild.after(note);
    for(const control of form.querySelectorAll('button,input,select,textarea')){
      const action=control.closest('[data-lock-action]')?.dataset.lockAction;
      if(!['view','visibility'].includes(action)&&(action!=='duplicate'||owner!==active))control.disabled=true;
    }
  }
  function appendLayerFolderPicker(section,items,issue){
    const layers=session.doc.paint.layers,parent=layerParent(items[0]),ids=items.map(item=>item.id);
    if(items.some(item=>layerParent(item)!==parent||lockOwner(item)))return;
    const choices=[['','顶层']],byId=new Map(layers.map(item=>[item.id,item])),paths=new Map();
    for(const folder of layers.filter(item=>item.kind==='group')){
      const prefix=paths.get(layerParent(folder));
      const path=prefix?prefix+' / '+folder.name:folder.name;
      paths.set(folder.id,path);
      if(folder.id===parent||materialLayerDrop(layers,ids,folder.id,'inside'))choices.push([folder.id,path]);
    }
    if(choices.length===1)return;
    section.append(field('所属文件夹','select',parent||'',async value=>{
      const op=value?materialLayerDrop(layers,ids,value,'inside'):{op:'arrange',ids,parentId:null,placement:'above'};
      if(!op||value===(parent||''))return;
      await issue([op]);
      let expanded=false;
      for(let folder=byId.get(value);folder;folder=byId.get(layerParent(folder))){
        if(session.collapsedFolders.delete(folder.id))expanded=true;
      }
      if(expanded){saveCollapsedFolders();renderLayers();}
    },{choices}));
  }
  function layerActions(l,{issue=command,add=addAndSelect}={}){
    const siblings=layerChildren(session.doc.paint.layers,layerParent(l)),index=siblings.indexOf(l),bar=element('div');
    bar.className='bar';
    for(const [label,delta] of [['上移',1],['下移',-1]]){
      const neighbor=siblings[index+delta];
      const move=button(label,()=>issue([{op:'arrange',id:l.id,parentId:layerParent(l),
        anchorId:neighbor.id,placement:delta>0?'above':'below'}]));
      move.disabled=!neighbor;bar.append(move);
    }
    if(layerParent(l)){
      const parent=session.doc.paint.layers.find(item=>item.id===layerParent(l));
      bar.append(button('移出文件夹',()=>issue([{op:'arrange',id:l.id,parentId:layerParent(parent),
        anchorId:parent.id,placement:'above'}])));
    }
    bar.append(button('收进新文件夹',()=>add({op:'group',id:l.id})));
    const duplicate=button(l.kind==='group'?'复制文件夹':'复制层',()=>add({op:'duplicate',id:l.id}));
    duplicate.dataset.lockAction='duplicate';
    bar.append(duplicate);
    bar.append(button(l.kind==='group'?'解散文件夹':'删除层',()=>issue([{op:'remove',id:l.id}])));
    return bar;
  }

  return {renderProperties,clearPropertyDraft,hasPropertyDraft};
}
