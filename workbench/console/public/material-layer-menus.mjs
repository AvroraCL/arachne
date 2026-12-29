import {editDrawingMask} from './uv-selection-geometry.mjs';
import {parameterDialog} from './material-parameters.mjs';
import {coatDialog} from './material-recipe-dialog.mjs';
import {instanceTargets} from './material-focus.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {compositionKey} from './text-input.mjs';
import {maskEffectLabels,maskEffectName,maskEffectLimit,newMaskEffect} from './paint-mask-effects.mjs';
import {createContextActions} from './area-chrome.mjs';
import {layerParent,paintAnchorSources,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {markingLayer} from './marking-layer.mjs';
import {effectIdAt,effectProp,colorFilterKinds,maskGeneratorKinds,colorEffectIcon,maskEffectIcon,layerEffectKinds,createStackEffect} from './material-stack-effects.mjs';

const $=id=>document.getElementById(id);

export function setupMaterialLayerMenus(ctx,{
  inspectedMask,selectNewLayers,revealEffects,focusLayerEffect,selectMaskTarget,toggleLayerIsolation,
  startLayerRename,layerPlacementView,stackBlank
}){
  const {
    session,layer,lockOwner,canAddLayer,setSelection,selectedEffectId,command,run,render,refresh,
    maskEditor,surfaceTools,uvSelection,meshMaps,activateSurface,openMarking,materialLayerOperation,addAndSelect,duplicateSelection
  }=ctx;
  let copiedMaskSource=null;
  const smartMaskPresets=[
    ...['chipping','rust','oil','dust'].map(kind=>({
      id:kind,label:maskEffectLabels[kind],title:'可调整分布、细节和随机种子',
      build:()=>[{...newMaskEffect(kind),id:crypto.randomUUID(),blend:'replace'}]
    })),
    ...[['convex','浮雕磨损'],['concave','凹槽积灰']].map(([edge,label])=>({
      id:'relief-'+edge,label,title:'合并网格折角与下层高度、法线细节',
      build:()=>[
        {...newMaskEffect('edgeWear'),id:crypto.randomUUID(),edge,blend:'replace'},
        {...newMaskEffect('microRelief'),id:crypto.randomUUID(),edge,blend:'max'},
        {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:42,opacity:.45,blend:'multiply'}
      ]
    })),
    {id:'edgeChipping',label:'边缘掉漆',title:'凸边磨损 + 色阶锐化',build:()=>[
      {...newMaskEffect('edgeWear'),id:crypto.randomUUID(),edge:'convex',angle:22,width:2.5,softness:.45,blend:'replace'},
      {...newMaskEffect('levels'),id:crypto.randomUUID(),black:.2,white:.78,gamma:1}
    ]},
    {id:'cavityDirt',label:'缝隙积垢',title:'凹边积垢 + 表面噪声打散',build:()=>[
      {...newMaskEffect('edgeWear'),id:crypto.randomUUID(),edge:'concave',angle:18,width:4.5,softness:.7,blend:'replace'},
      {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:42,threshold:.42,softness:.4,blend:'multiply',opacity:.85}
    ]},
    {id:'topDust',label:'顶部积灰',title:'朝上表面 + 表面噪声',build:()=>[
      {...newMaskEffect('facing'),id:crypto.randomUUID(),axis:'z',center:.62,feather:.28,blend:'replace'},
      {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:32,threshold:.45,softness:.45,blend:'multiply',opacity:.75}
    ]},
    {id:'bottomGrime',label:'底部泥渍',title:'底部渐变 + 表面噪声',build:()=>[
      {...newMaskEffect('height'),id:crypto.randomUUID(),axis:'-z',center:.32,feather:.28,blend:'replace'},
      {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:28,threshold:.44,softness:.4,blend:'multiply',opacity:.85}
    ]},
    {id:'surfaceMottle',label:'表面斑驳',title:'表面噪声 + 色阶对比',build:()=>[
      {...newMaskEffect('surfaceNoise'),id:crypto.randomUUID(),scale:24,threshold:.48,softness:.35,blend:'replace'},
      {...newMaskEffect('levels'),id:crypto.randomUUID(),black:.24,white:.76,gamma:1}
    ]}
  ];
  function availableCopiedMask(target){
    if(!copiedMaskSource||copiedMaskSource.projectId!==session.doc?.id||!target||copiedMaskSource.layerId===target.id)return null;
    const source=session.doc.paint.layers.find(l=>l.id===copiedMaskSource.layerId);
    return source&&hasLayerMask(source)?source:null;
  }
  function copyLayerMask(item){
    if(!session.doc||!item||!hasLayerMask(item))return;
    copiedMaskSource={projectId:session.doc.id,layerId:item.id,name:item.name};
    $('status').textContent='已复制「'+item.name+'」的蒙版';
  }
  async function pasteLayerMask(item,origin){
    const source=availableCopiedMask(item);
    if(!source||!item||lockOwner(item))return;
    if(await run(()=>command([{op:'transferMask',id:item.id,sourceId:source.id,copy:true}]))&&(!origin||session.doc?.id===origin.id)){
      revealEffects(item.id);
      const current=session.doc.paint.layers.find(l=>l.id===item.id);
      if(current)await selectMaskTarget(current);
    }
  }
  async function applySmartMaskPreset(item,preset,origin){
    if(!item||lockOwner(item))return;
    const effects=preset.build();
    const patch={maskEnabled:true,maskBase:0,mask:null,maskEffects:effects};
    const ops=hasLayerMask(item)?[{op:'removeMask',id:item.id},{op:'update',id:item.id,patch}]:[{op:'update',id:item.id,patch}];
    if(await run(()=>command(ops))&&(!origin||session.doc?.id===origin.id)){
      revealEffects(item.id);
      const current=session.doc.paint.layers.find(l=>l.id===item.id);
      if(current)await focusLayerEffect(current,effects[0].id);
    }
  }
  function smartMaskMenuItems(item,editable,guard,origin){
    return smartMaskPresets.map(preset=>({
      label:preset.label,
      icon:'wand',
      title:preset.title,
      enabled:editable,
      run:guard(()=>applySmartMaskPreset(item,preset,origin))
    }));
  }
  const materialMaskMenu=createContextActions('蒙版操作',error=>void run(()=>{throw error;}));
  materialMaskMenu.bindTrigger($('add-layer-mask'));
  $('add-layer-mask').onclick=event=>{
    const item=session.selection.size===1?layer():null;
    if(!session.doc||!item||session.busy||lockOwner(item)||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    if(event.altKey){void selectMaskTarget(item,{maskBase:0});return;}
    const origin={id:session.doc.id,revision:session.doc.revision};
    const guard=action=>()=>{if(session.doc?.id!==origin.id||session.doc.revision!==origin.revision||session.busy)throw Error('工程已更新，请重新打开蒙版菜单');return action();};
    const edit=(label,icon,action,enabled=true)=>({label,icon,enabled,run:guard(()=>run(action))});
    const act=(label,icon,action,enabled=true)=>({label,icon,enabled,run:guard(action)});
    const hasMask=hasLayerMask(item);
    const copied=availableCopiedMask(item);
    const addMaskWith=value=>async()=>{
      if(await run(()=>command([{op:'update',id:item.id,patch:{maskEnabled:true,maskBase:value}}]))&&session.doc?.id===origin.id){
        const current=session.doc.paint.layers.find(l=>l.id===item.id);
        if(current)await selectMaskTarget(current);
      }
    };
    const smartSub={label:'智能蒙版预设',icon:'wand',enabled:true,children:smartMaskMenuItems(item,true,guard,origin)};
    const actions=hasMask?[
      act('编辑蒙版','mask',()=>selectMaskTarget(item)),
      act('反相蒙版','maskInvert',()=>invertLayerMask(item,origin)),
      act('清空为黑色蒙版','maskClear',()=>clearLayerMask(item,0)),
      act('清空为白色蒙版','maskClear',()=>clearLayerMask(item,1)),
      edit(item.maskEnabled===false?'启用蒙版':'停用蒙版','mask',()=>command([{op:'update',id:item.id,patch:{maskEnabled:item.maskEnabled===false}}])),
      null,
      smartSub,
      act('保存为智能蒙版','wand',()=>session.libraryUI.saveSmart(item.id,'smartMasks'),!!item.maskEffects?.length),
      {label:'复制蒙版',icon:'copy',enabled:true,run:()=>copyLayerMask(item)},
      ...(copied?[act('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(item,origin))]:[]),
      null,
      edit('删除蒙版','trash',()=>command([{op:'removeMask',id:item.id}]))
    ]:[
      act('添加黑色蒙版','mask',addMaskWith(0)),
      act('添加白色蒙版','mask',addMaskWith(1)),
      null,
      smartSub,
      {label:'添加蒙版生成器 / 效果',icon:'wand',enabled:(item.maskEffects?.length||0)<maskEffectLimit,children:maskEffectMenuItems(item,true,guard,origin)},
      ...(copied?[null,act('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(item,origin))]:[])
    ];
    materialMaskMenu.open(event,hasMask?'蒙版操作':'添加蒙版',actions,{anchor:$('add-layer-mask')});
  };
  async function addQuickMaskEffect(item,kind,origin){
    if(!item||lockOwner(item))return;
    if(kind==='colorId'){meshMaps.open(item,-1);return;}
    const effects=item.maskEffects||[];
    if(effects.length>=maskEffectLimit)throw Error('单个图层最多添加 '+maskEffectLimit+' 个蒙版效果');
    const hadMask=hasLayerMask(item);
    const isGenerator=maskGeneratorKinds.has(kind);
    const effect={...newMaskEffect(kind),id:crypto.randomUUID()};
    if(kind==='anchor'){
      const sources=paintAnchorSources(session.doc.paint.layers,item).reverse();
      if(!sources.length)throw Error('先在同一文件夹下方的绘制、贴花或填充层中打开「图层设置 → 发布涂装锚点」');
      Object.assign(effect,{source:sources[0].id,channel:'coverage',blend:'replace'});
    }
    const blankBlack=!hadMask?(isGenerator||kind==='anchor'):(!item.mask&&(item.maskBase??1)===0&&!effects.length&&!item.maskStrokes?.length);
    if(isGenerator&&blankBlack)effect.blend='replace';
    const patch={maskEffects:[...effects,effect]};
    if(!hadMask){
      patch.maskEnabled=true;
      patch.maskBase=(isGenerator||kind==='anchor'||kind==='paint')?0:1;
    }else if(item.maskEnabled===false){
      patch.maskEnabled=true;
    }
    if(await run(()=>command([{op:'update',id:item.id,patch}]))&&(!origin||session.doc?.id===origin.id)){
      revealEffects(item.id);
      const current=session.doc.paint.layers.find(layer=>layer.id===item.id);
      if(current)await focusLayerEffect(current,effect.id);
    }
  }
  async function invertLayerMask(item,origin){
    if(!item||!hasLayerMask(item)||lockOwner(item))return;
    const effects=item.maskEffects||[];
    const pureSolid=!item.mask&&!effects.length&&!item.maskStrokes?.length;
    if(pureSolid){
      // A uniform mask can be any shade of gray. Use the same Rust inversion as image layers.
      const {target}=editDrawingMask({action:'invertMask',exists:true,base:item.maskBase??1});
      await run(()=>command([{op:'update',id:item.id,patch:{...target.patch,maskEnabled:true}}]));
      return;
    }
    if(effects.length>=maskEffectLimit)throw Error('单个图层最多添加 '+maskEffectLimit+' 个蒙版效果');
    const effect={...newMaskEffect('invert'),id:crypto.randomUUID()};
    if(await run(()=>command([{op:'update',id:item.id,patch:{maskEffects:[...effects,effect],maskEnabled:true}}]))&&(!origin||session.doc?.id===origin.id)){
      const current=session.doc.paint.layers.find(layer=>layer.id===item.id);
      if(current)await focusLayerEffect(current,effect.id);
    }
  }
  function clearLayerMask(item,maskBase=item?.maskBase??0){
    if(!item||!hasLayerMask(item)||lockOwner(item))return;
    return run(()=>command([{op:'removeMask',id:item.id},{op:'update',id:item.id,patch:{maskEnabled:true,maskBase}}]));
  }
  function deleteMaterialLayers(ids){
    if(!session.doc||!ids.length)return;
    const items=session.doc.paint.layers.filter(layer=>ids.includes(layer.id));
    if(!items.length||items.some(lockOwner))return;
    return run(()=>command([{op:'remove',ids}]));
  }
  function hiddenSelection(view,ids){
    if(!view?.filterText().trim())return '';
    const shown=view.visibleLayerIds();
    const count=ids.filter(id=>!shown.has(id)).length;
    return count?'有 '+count+' 个所选图层未显示，清除搜索后再删除':'';
  }
  function deleteCurrentMaterialTarget(view=layerPlacementView){
    if(!session.doc||session.busy||!session.selection.size||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    const warning=hiddenSelection(view,[...session.selection]);
    if(warning){$('status').textContent=warning;return;}
    const active=session.selection.size===1?layer():null;
    if(active&&!lockOwner(active)){
      if(selectedEffectId()){
        const prop=effectProp(session.paintTarget),effects=active[prop]||[];
        const idx=effects.findIndex((effect,i)=>effectIdAt(effect,i)===selectedEffectId());
        if(idx<0)return;
        session.activeEffect=null;
        return run(()=>command([{op:'update',id:active.id,patch:{[prop]:effects.filter((_,i)=>i!==idx)}}]));
      }
      if(session.paintTarget==='mask'&&hasLayerMask(active)){
        session.activeEffect=null;
        return run(()=>command([{op:'removeMask',id:active.id}]));
      }
    }
    return deleteMaterialLayers([...session.selection]);
  }
  $('delete-material-layer').onclick=()=>{void deleteCurrentMaterialTarget();};
  function focusedTarget(control){
    // Visibility and disclosure controls keep focus without changing the selection.
    // A filtered-out selection must never receive their keyboard commands.
    if(selectedEffectId())return control.matches('.layer-effect-select[aria-pressed=true]');
    const row=control.closest('.layer-row');
    if(!row||!session.selection.has(row.dataset.layerId))return false;
    return session.paintTarget==='mask'?control.matches('.layer-mask[aria-pressed=true]'):
      control.matches('.layer-select,.layer-thumb-btn');
  }
  $('layers').addEventListener('keydown',event=>{
    if(event.key==='F2'){
      if(event.defaultPrevented||compositionKey(event)||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||
         event.target.closest('input,select,textarea,.custom-select,[contenteditable]'))return;
      if(session.selection.size===1&&focusedTarget(event.target)&&startLayerRename(session.selected)){
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    handleDeleteKey(event,focusedTarget(event.target));
  });
  function handleDeleteKey(event,canDelete=true,view=layerPlacementView){
    if(event.key!=='Delete'&&event.key!=='Backspace')return;
    if(event.defaultPrevented||compositionKey(event)||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||
       event.target.closest('input,select,textarea,.custom-select,[contenteditable]'))return;
    event.preventDefault();event.stopPropagation();
    if(canDelete&&!event.repeat)void deleteCurrentMaterialTarget(view);
  }
  // Additional material editors are mounted outside the primary layer tree.
  document.addEventListener('keydown',event=>{
    if(event.target.matches?.('[data-material-layer-id] .editor-layer-name[aria-pressed=true]'))handleDeleteKey(event,true,session.areaSystem?.layerPlacementView());
  });

  const materialLayerMenu=createContextActions('材质图层操作',error=>void run(()=>{throw error;}));
  const materialEffectMenu=createContextActions('添加蒙版效果',error=>void run(()=>{throw error;}));
  materialEffectMenu.bindTrigger($('add-layer-effect'));
  function colorFilterMenu(item,editable,guard){
    const filters=item.layerEffects||[],kinds=layerEffectKinds(item);
    return {label:'添加图层效果',icon:'adjustment',enabled:editable&&!!kinds.length&&filters.length<maskEffectLimit,
      children:kinds.map(kind=>({label:maskEffectLabels[kind],icon:colorEffectIcon(kind),
        run:guard(async()=>{
          const effect=createStackEffect(kind,item,true,$('layer-channel').value),projectId=session.doc.id;
          const saved=await run(()=>command([{op:'update',id:item.id,patch:{layerEffects:[...filters,effect]}}]));
          if(saved&&session.doc?.id===projectId)await focusLayerEffect(session.doc.paint.layers.find(l=>l.id===item.id),effect.id,'layerEffects');
        })
      }))};
  }
  function maskEffectMenuItems(item,editable,guard,origin){
    const atLimit=(item.maskEffects?.length||0)>=maskEffectLimit;
    const sources=paintAnchorSources(session.doc.paint.layers,item).reverse();
    const make=kind=>{
      const needsAnchor=kind==='anchor'&&!sources.length;
      return {
        label:maskEffectLabels[kind]||kind,
        icon:maskEffectIcon(kind),
        enabled:editable&&!atLimit&&!needsAnchor,
        title:needsAnchor?'先在同一文件夹下方的绘制、贴花或填充层中打开「发布涂装锚点」':undefined,
        run:guard(()=>addQuickMaskEffect(item,kind,origin))
      };
    };
    return [
      make('fill'),make('texture'),make('paint'),make('colorId'),make('compare'),null,
      ...['chipping','rust','oil','dust'].map(make),
      null,
      make('edgeWear'),
      make('microRelief'),
      make('surfaceNoise'),
      make('height'),
      make('facing'),
      null,
      {label:'蒙版滤镜',icon:'adjustment',enabled:editable&&!atLimit,children:[...colorFilterKinds,'outline'].map(make)},
      make('levels'),
      make('invert'),
      make('anchor')
    ];
  }
  $('add-layer-effect').onclick=event=>{
    const item=session.selection.size===1?layer():null;
    if(!session.doc||!item||session.busy||lockOwner(item)||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    const origin={id:session.doc.id,revision:session.doc.revision};
    const guard=action=>()=>{if(session.doc?.id!==origin.id||session.doc.revision!==origin.revision||session.busy)throw Error('工程已更新，请重新打开效果菜单');return action();};
    const items=[...maskEffectMenuItems(item,true,guard,origin)];
    if(item.kind!=='group'){
      items.unshift(colorFilterMenu(item,true,guard),null);
      items.push(null,{
        label:item.anchorPoint?'取消发布锚点':'添加锚点（供上方蒙版引用）',
        icon:'chain',
        enabled:true,
        run:guard(()=>run(()=>command([{op:'update',id:item.id,patch:{anchorPoint:!item.anchorPoint}}])))
      });
    }
    materialEffectMenu.open(event,'添加效果',items,{anchor:$('add-layer-effect')});
  };
  function openLayerEffectMenu(event,layerId,effectId,prop){
    const item=session.doc?.paint.layers.find(layer=>layer.id===layerId);
    const effects=item?.[prop]||[],color=prop==='layerEffects';
    const index=effects.findIndex((effect,i)=>(effect.id||'legacy-'+i)===effectId);
    const effect=index>=0?effects[index]:null;
    if(!item||!effect||session.busy||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return;
    event.preventDefault();event.stopPropagation();
    const origin={id:session.doc.id,revision:session.doc.revision};
    const editable=!lockOwner(item);
    const guard=action=>()=>{if(session.doc?.id!==origin.id||session.doc.revision!==origin.revision||session.busy)throw Error('工程已更新，请重新打开效果菜单');return action();};
    const edit=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(()=>run(action))});
    const label=maskEffectName(effect,session.doc.paint.assets);
    const applyEffects=next=>command([{op:'update',id:item.id,patch:{[prop]:next}}]);
    materialLayerMenu.open(event,(color?'图层效果 ':'蒙版效果 ')+label,[
      {label:'编辑参数',icon:color?'adjustment':maskEffectIcon(effect.kind),enabled:true,run:guard(()=>focusLayerEffect(item,effectId,prop))},
      edit(effect.enabled?'停用效果':'启用效果',effect.enabled?'hidden':'eye',
        ()=>applyEffects(effects.map((it,i)=>i===index?{...it,enabled:!it.enabled}:it)),editable),
      null,
      edit('上移效果','moveUp',()=>{
        const next=effects.slice();[next[index],next[index+1]]=[next[index+1],next[index]];
        return applyEffects(next);
      },editable&&index+1<effects.length),
      edit('下移效果','moveDown',()=>{
        const next=effects.slice();[next[index],next[index-1]]=[next[index-1],next[index]];
        return applyEffects(next);
      },editable&&index-1>=0),
      edit('复制效果','copy',()=>{
        const copyId=crypto.randomUUID(),next=effects.slice();
        next.splice(index+1,0,{...structuredClone(effect),id:copyId});
        return applyEffects(next);
      },editable&&effects.length<maskEffectLimit),
      null,
      color?colorFilterMenu(item,editable,guard):{label:'添加蒙版生成器 / 效果',icon:'wand',enabled:editable&&effects.length<maskEffectLimit,children:maskEffectMenuItems(item,editable,guard,origin)},
      null,
      edit('删除效果','trash',()=>{
        if(session.activeEffect?.layerId===item.id&&session.activeEffect.prop===prop&&session.activeEffect.effectId===effectId)session.activeEffect=null;
        return applyEffects(effects.filter((_,i)=>i!==index));
      },editable)
    ]);
  }
  function openMaterialLayerMenu(event,id,rename=startLayerRename,view=layerPlacementView){
    if(!session.doc||session.busy||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming()||event.target.closest('input,select'))return;
    const item=id&&session.doc.paint.layers.find(layer=>layer.id===id);
    if(id&&!item)return;
    const target=event.target.closest('.layer-mask')?'mask':event.target.closest('.layer-thumb-btn')?'material':undefined;
    event.preventDefault();event.stopPropagation();
    if(item&&!session.selection.has(id)){setSelection([id]);render(true);session.areaSystem?.materialSelectionChanged();}
    const title=!item?'新建材质图层':session.selection.size===1?item.name:session.selection.size+' 个图层';
    materialLayerMenu.open(event,title,materialLayerActions(item,rename,view,target));
  }
  function materialLayerCommands(rename,view){
    if(!session.doc||session.busy||maskEditor.isOpen()||surfaceTools.isEditing()||uvSelection.isTransforming())return [];
    const item=session.doc.paint.layers.find(row=>session.selection.has(row.id));
    const selection=item?materialLayerActions(item,rename,view):[];
    if(session.selection.size===1&&item&&hasLayerMask(item)){
      for(const label of ['添加黑色蒙版','添加白色蒙版']){
        selection.push({label,enabled:false,reason:'已有蒙版，转到现有蒙版',prepare:()=>selectMaskTarget(item)});
      }
    }
    return [['材质图层',materialLayerActions(null,rename,view)],['所选图层',selection]];
  }
  function materialLayerActions(item,rename=startLayerRename,view=layerPlacementView,paintTarget=session.paintTarget){
    const origin={id:session.doc.id,revision:session.doc.revision};
    const guard=action=>()=>{if(session.doc?.id!==origin.id||session.doc.revision!==origin.revision||session.busy)throw Error('工程已更新，请重新打开图层菜单');return action();};
    const edit=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(()=>run(action))});
    if(!item){
      const canAdd=canAddLayer();
      const createLayer=kind=>selectNewLayers([materialLayerOperation(kind)],view);
      return [
        edit('新建填充层','fillLayer',()=>createLayer('fill'),canAdd),
        {label:'新建参数化图形',icon:'marking',enabled:canAdd,run:guard(()=>openMarking())},
        edit('新建材质绘制层','brush',async()=>{
          const docId=session.doc.id,existing=new Set(session.doc.paint.layers.map(l=>l.id));
          const result=await createLayer('paint');
          const created=result.paint.layers.find(l=>!existing.has(l.id));
          await refresh();
          if(session.doc?.id===docId&&created?.id===session.selected){
            if(session.areaSystem)session.areaSystem.openMaterialPainting();
            else activateSurface('paint');
          }
        },canAdd),
        edit('新建文件夹','folder',()=>createLayer('group'),canAdd)
      ];
    }
    const ids=[...session.selection],items=session.doc.paint.layers.filter(layer=>ids.includes(layer.id)),single=items.length===1?items[0]:null;
    const name=(label,icon,action,enabled=true,shortcut='')=>({label,icon,enabled,shortcut,run:guard(action)});
    const editable=!!single&&!lockOwner(single),canGroup=items.every(layer=>!lockOwner(layer)&&layerParent(layer)===layerParent(item));
    const canCopy=items.every(layer=>{const owner=lockOwner(layer);return !owner||owner===layer;});
    const canDelete=items.every(layer=>!lockOwner(layer));
    const copy=single&&session.areaSystem?.drawingCopyAction(single,paintTarget);
    const actions=[name('重命名','text',()=>rename(single.id),editable,'F2'),
      edit(items.length>1?'复制所选图层':'复制图层','copy',()=>duplicateSelection(ids),canCopy,menuShortcut('Mod+D')),
      ...(copy?[{...name('在绘制工作区编辑副本','image',copy.run,copy.enabled),
        title:copy.title,reason:copy.enabled?undefined:copy.title}]:[]),
      edit('收进新文件夹','collection',()=>addAndSelect({op:'group',ids}),canGroup,menuShortcut('Mod+G')),null,
      edit('隐藏所选图层','hidden',()=>command([{op:'update',ids,patch:{visible:false}}]),items.some(layer=>layer.visible)),
      edit('显示所选图层','eye',()=>command([{op:'update',ids,patch:{visible:true}}]),items.some(layer=>!layer.visible))];
    if(single){
      const target=markingLayer(single,session.doc.paint,session.doc.source.material);
      if(target)actions.unshift(name(target.convert?'转换为参数化图形':'编辑参数化图形','marking',
        ()=>openMarking({layer:single}),editable&&!target.blocked));
      actions.push(name(session.isolatedLayerId===single.id?'退出图层独显':'独显图层','eye',()=>toggleLayerIsolation(single),true,menuShortcut('Alt+点击眼睛')));
      const owner=lockOwner(single),inheritedLock=!!owner&&owner!==single;
      actions.push(edit(single.locked?'解锁图层':'锁定图层',single.locked?'unlock':'lock',
        ()=>command([{op:'update',id:single.id,patch:{locked:!single.locked}}]),!inheritedLock));
    }
    const applyRecipe=ops=>guard(()=>run(()=>command(ops)))();
    if(single&&['fill','paint','decal'].includes(single.kind))
      actions.push(name('蒙版立体边缘','mask',()=>coatDialog(single,applyRecipe),editable&&canAddLayer()));
    if(single?.kind==='group')actions.push(null,
      name('智能材质参数','material',()=>parameterDialog(session.doc.paint.layers,single,applyRecipe),editable),
      name('保存为智能材质','material',()=>{
      session.areaSystem?.areas.openEditor('library');
      return session.libraryUI.saveSmart(single.id);
    }));
    if(single){
      actions.push(null);
      if(single.kind==='fill'||single.kind==='group'){
        const slots=instanceTargets(session.doc,single);
        const create=name=>({op:'textureSet',name,edit:{op:'instance',sourceSet:session.doc.source.material,id:single.id}});
        const targets=slots.map(name=>edit(name,'material',()=>command([create(name)]),editable));
        if(slots.length>1)targets.push(null,edit('全部其他纹理集','chain',()=>command(slots.map(create)),editable));
        actions.push({label:'实例化到纹理集',icon:'chain',enabled:editable&&!!slots.length,children:targets});
      }
      if(single.instanceId)actions.push(edit('解除实例关联','chain',()=>command([{op:'detachInstance',id:single.id}]),editable));
      if(single.kind!=='group')actions.push(
        colorFilterMenu(single,editable,guard),
        edit(single.anchorPoint?'取消发布锚点':'添加锚点（供上方引用）','chain',
          ()=>command([{op:'update',id:single.id,patch:{anchorPoint:!single.anchorPoint}}]),editable)
      );
      const copied=availableCopiedMask(single);
      const effectSubmenu={label:'添加蒙版生成器 / 效果',icon:'wand',enabled:editable&&(single.maskEffects?.length||0)<maskEffectLimit,children:maskEffectMenuItems(single,editable,guard,origin)};
      const smartSubmenu={label:'智能蒙版预设',icon:'wand',enabled:editable,children:smartMaskMenuItems(single,editable,guard,origin)};
      if(hasLayerMask(single))actions.push(
        effectSubmenu,
        smartSubmenu,
        name('保存为智能蒙版','wand',()=>session.libraryUI.saveSmart(single.id,'smartMasks'),!!single.maskEffects?.length),
        name('编辑蒙版','mask',()=>selectMaskTarget(single)),
        name(inspectedMask()?.id===single.id?'退出蒙版查看':'查看蒙版','mask',()=>selectMaskTarget(single,{altKey:true}),true,menuShortcut('Alt+点击缩略图')),
        name('反相蒙版','maskInvert',()=>invertLayerMask(single,origin),editable),
        name('清空蒙版','maskClear',()=>clearLayerMask(single,single.maskBase??0),editable),
        edit(single.maskEnabled===false?'启用蒙版':'停用蒙版','mask',()=>command([{op:'update',id:single.id,patch:{maskEnabled:single.maskEnabled===false}}]),editable),
        {label:'复制蒙版',icon:'copy',enabled:true,run:()=>copyLayerMask(single)},
        ...(copied?[name('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(single,origin),editable)]:[]),
        edit('删除蒙版','trash',()=>command([{op:'removeMask',id:single.id}]),editable));
      else{
        for(const [label,value] of [['添加黑色蒙版',0],['添加白色蒙版',1]])actions.push(name(label,'mask',async()=>{
          if(await run(()=>command([{op:'update',id:single.id,patch:{maskEnabled:true,maskBase:value}}]))&&session.doc?.id===origin.id){const current=session.doc.paint.layers.find(layer=>layer.id===single.id);if(current)await selectMaskTarget(current);}
        },editable));
        actions.push(smartSubmenu,effectSubmenu);
        if(copied)actions.push(name('粘贴蒙版（来自「'+copied.name+'」）','paste',()=>pasteLayerMask(single,origin),editable));
      }
    }
    const warning=hiddenSelection(view,ids);
    const remove=edit(single?.kind==='group'?'解散文件夹':(items.length>1?'删除所选图层':'删除图层'),'trash',
      ()=>command([{op:'remove',ids}]),canDelete&&!warning,'Delete');
    if(warning)remove.title=remove.reason=warning;
    actions.push(null,remove);
    return actions;
  }
  $('layers').addEventListener('contextmenu',event=>{
    const effectRow=event.target.closest('.layer-effect-row');
    if(effectRow){openLayerEffectMenu(event,effectRow.dataset.effectLayerId,effectRow.dataset.effectId,effectRow.dataset.effectProp);return;}
    openMaterialLayerMenu(event,event.target.closest('[data-layer-id]')?.dataset.layerId||null);
  });
  stackBlank?.addEventListener('contextmenu',event=>openMaterialLayerMenu(event,null));

  return {openMaterialLayerMenu,materialLayerCommands};
}
