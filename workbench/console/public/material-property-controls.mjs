import {openMaterialTool} from './material-viewport-tools.mjs';
import {levelsHistogram,levelChannels,anchorChannels} from './material-levels.mjs';
import {instancePeers} from './material-focus.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';
import {maskEffectLabels,maskEffectName,maskEffectBlends,maskEffectBlendLabel,maskEffectLimit,maskGeneratorFields} from './paint-mask-effects.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {propertySection} from './paint-properties.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {scrubNumber} from './studio-fields.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {paintAnchorSources,hasMaterialMask as hasLayerMask} from './paint-layer-tree.mjs';
import {effectIdAt,effectProp,colorFilterKinds,colorAdjustments,scalarChannels,maskGeneratorKinds,layerEffectKinds,filterChannels,createStackEffect} from './material-stack-effects.mjs';

const $=id=>document.getElementById(id);

export function createMaterialPropertyControls(ctx,stack,{liveContext,assetUrl,showAsset}){
  const {
    session,element,localButton,button,api,run,command,updatePaintDraft,layer,lockOwner,
    selectMaterialLayerById,selectedEffectId,saveCollapsedFolders,maskEditor,surfaceTools,uvSelection,
    meshMaps,bindEffectDrag
  }=ctx;
  const {revealEffects,focusLayerEffect,revealPlacedLayer}=stack;
  let propertyDraft=null;
  function clearPropertyDraft(){
    if(!propertyDraft)return;
    propertyDraft=null;
    updatePaintDraft(null);
  }
  function livePropertyField(text,type,value,makePatch,options={},selectedLayer=layer()){
    const operation=value=>({op:'update',id:selectedLayer.id,patch:makePatch(value)});
    return field(text,type,value,null,{...options,previewOperation:operation});
  }
  function field(text,type,value,change,options={}){
    const {dragSpeed,previewOperation,previewMask=false,resetValue,...attributes}=options;
    const label=element('label',type==='number'?'':text),input=element(type==='select'?'select':'input');
    input.setAttribute('aria-label',text);
    if(type==='select')for(const [id,name] of options.choices)input.append(new Option(name,id));
    else {input.type=type;if(type==='number')Object.assign(input,{step:'any',...attributes});}
    if(type==='checkbox')input.checked=value;else input.value=value??'';
    const currentValue=()=>type==='checkbox'?input.checked:type==='number'?input.valueAsNumber:input.value;
    const restoreValue=()=>{
      if(type==='checkbox')input.checked=value;
      else input.value=value??'';
      if(type==='select')syncSelectMenu(input);
    };
    const snapshot=previewOperation?{projectId:session.doc.id,revision:session.doc.revision}:null;
    const isCurrent=()=>session.doc?.id===snapshot.projectId&&session.doc.revision===snapshot.revision&&input.isConnected;
    function previewValue(next){
      const context=session.areaSystem?.materialDraftContext()??liveContext();
      if(!isCurrent()||!context||context.inspectMask&&!previewMask||session.busy||surfaceTools.isEditing()||uvSelection.isTransforming())return;
      if(!input.validity.valid||next===value||type==='number'&&!Number.isFinite(next)){
        if(propertyDraft===input)clearPropertyDraft();
        return;
      }
      propertyDraft=input;
      updatePaintDraft(previewOperation(next));
    }
    const draft=()=>previewValue(currentValue());
    input.onchange=()=>{
      if(snapshot&&(!isCurrent()||uvSelection.isTransforming())){
        restoreValue();
        if(propertyDraft===input)clearPropertyDraft();
        return;
      }
      void run(async()=>{
        const next=currentValue();
        try{
          if(snapshot){
            const {projectId,revision}=snapshot;
            await api('/api/projects/'+projectId+'/paint/commands',{revision,operations:[previewOperation(next)]});
          }else await change(next);
        }catch(error){
          restoreValue();
          if(propertyDraft===input)clearPropertyDraft();
          throw error;
        }
      }).then(ok=>{
        if(!ok&&input.isConnected)restoreValue();
        if(!ok&&propertyDraft===input)clearPropertyDraft();
      });
    };
    if(snapshot){
      if(type==='color'){
        input.beginColorPreview=()=>next=>{
          if(next!==null)previewValue(next);
          else if(propertyDraft===input)clearPropertyDraft();
        };
      }
      input.oninput=draft;
      input.onblur=()=>{if(propertyDraft===input&&!session.busy)clearPropertyDraft();};
      input.onkeydown=event=>{
        if(event.key!=='Escape'||propertyDraft!==input)return;
        event.preventDefault();
        event.stopPropagation();
        input.value=value;
        clearPropertyDraft();
      };
    }
    label.append(input);
    if(type==='number'){
      const caption=element('span',text);
      label.prepend(caption);
      const span=attributes.max-attributes.min;
      if(Number.isFinite(resetValue))input.dataset.scrubDefault=String(resetValue);
      input.dataset.scrubSpeed=String(dragSpeed??(Number.isFinite(span)?Math.min(.05,span/200):.05));
      scrubNumber(caption,input,{
        speed:Number(input.dataset.scrubSpeed),
        canStart:()=>!session.busy&&!surfaceTools.isEditing()&&!maskEditor.isOpen()&&(!snapshot||!uvSelection.isTransforming()),
        onDraft:snapshot?draft:undefined
      });
    }
    if(type==='select')enhanceSelectMenu(input);
    return label;
  }
  $('properties').onsubmit=event=>event.preventDefault();

  const effectAxes=[['z','朝上'],['-z','朝下'],['x','X 正向'],['-x','X 负向'],['y','Y 正向'],['-y','Y 负向']];
  function startMaterialTool(kind,l,prop,index){
    const project=session.doc,slot=session.doc.source.material,target=session.selected,focus=selectedEffectId(),side=session.paintTarget;
    try{
      const componentEdit=kind==='components'||kind==='preflight';
      const blocked=componentEdit&&(lockOwner(l)?'请先解锁图层或所在文件夹':
        l.maskEnabled===false&&hasLayerMask(l)?'请先启用原有蒙版，或在上级文件夹添加保护':
        l.maskStrokeOrder==='after'?'手绘修正在效果之后，请改在上级文件夹添加保护':
        (l.maskEffects?.length??0)>=maskEffectLimit?'蒙版效果已满，请在上级文件夹添加保护':'');
      if(blocked&&kind!=='preflight')throw Error(blocked);
      const viewport=session.areaSystem?.deliveryViewport();
      const view=viewport?.materialToolContext(slot,componentEdit);
      if(!view)throw Error('请先打开三维视口并等待模型载入');
      if(kind==='preflight')view.textureSource=viewport.textureSources?.().get(slot);
      const valid=()=>session.doc===project&&session.doc.source.material===slot&&!session.busy&&target===session.selected&&focus===selectedEffectId()&&side===session.paintTarget;
      const operation=patch=>({op:'update',id:l.id,patch});
      openMaterialTool({kind,view,layer:l,prop,index,valid,project,blocked,
        preview:patch=>updatePaintDraft(patch&&operation(patch)),
        commit:patch=>run(async()=>{
          if(!componentEdit)return command([operation(patch)]);
          if(blocked)throw Error(blocked);
          const data=await patch.png();
          if(session.doc!==project)throw Error('工程已变化，请重新选择连通块');
          return (await api('/api/projects/'+project.id+'/paint/assets',{
            revision:project.revision,name:patch.name,data,placement:{componentMask:l.id}
          })).document;
        })});
    }catch(error){$('status').textContent=error.message;}
  }
  function jumpMaterialLayer(item,slot=session.doc.source.material){
    if(session.busy||!item)return;
    if(slot!==session.doc.source.material&&!session.areaSystem?.revealMaterialLayer(slot,item.id)){
      $('status').textContent='请先完成当前编辑，再切换纹理集';return;
    }
    let parent=item.parentId;
    while(parent){
      if(session.collapsedFolders.delete(parent))saveCollapsedFolders();
      parent=session.doc.paint.layers.find(l=>l.id===parent)?.parentId;
    }
    selectMaterialLayerById(item.id,{});
    revealPlacedLayer(item.id);
  }
  function relationButton(label,action){
    const control=localButton(label,action);
    control.dataset.lockAction='view';control.className='material-relation';
    control.title=label;return control;
  }
  function layerRelationships(form,l,commandTarget){
    const peers=instancePeers(session.doc,l);
    if(peers.length){
      const section=propertySection(form,'instance-links','实例关系',{hint:peers.length+' 个其他纹理集'});
      for(const {slot,item} of peers){
        const row=element('div');row.className='material-link-row';
        row.append(relationButton('定位 '+slot+'　'+item.name,()=>jumpMaterialLayer(item,slot)),
          button('解除 '+slot,()=>commandTarget([{op:'textureSet',name:slot,edit:{op:'detachInstance',id:item.id}}])));
        section.append(row);
      }
      section.append(button('解除当前实例关联',()=>commandTarget([{op:'detachInstance',id:l.id}])));
    }
    const items=session.doc.paint.layers;
    const uses=item=>(item.maskEffects||[]).flatMap((e,i)=>e.kind==='anchor'?[{item,e,i}]:[]);
    const outgoing=uses(l),incoming=l.anchorPoint?items.flatMap(uses).filter(({e})=>e.source===l.id):[];
    if(!outgoing.length&&!l.anchorPoint)return;
    const section=propertySection(form,'anchor-links','锚点引用',{hint:'被引用 '+incoming.length+' 次'});
    const channel=e=>anchorChannels.find(([key])=>key===e.channel)?.[1]||e.channel;
    for(const {e} of outgoing){
      const item=items.find(x=>x.id===e.source);
      if(item)section.append(relationButton('来源 '+item.name+' / '+channel(e),()=>jumpMaterialLayer(item)));
    }
    for(const {item,e,i} of incoming)section.append(relationButton('引用方　'+item.name+' / '+channel(e)+(e.enabled?'':'（已停用）'),()=>{
      jumpMaterialLayer(item);void focusLayerEffect(item,effectIdAt(e,i));
    }));
    if(!incoming.length&&l.anchorPoint)section.append(element('small','暂无图层引用此锚点'));
  }
  function appendMaskEffectParameters(body,effect,label,mode,sources,change,numeric,summary,color,l,index){
    const prop=color?'layerEffects':'maskEffects';
    if(!color)body.append(field(label+'合成','select',mode,blend=>change({blend}),{choices:maskEffectBlends}));
    body.append(numeric('opacity','效果不透明度',{min:0,max:1}));
    if(color&&colorFilterKinds.includes(effect.kind)){
      const channel=effect.channel||'color';
      body.append(field('滤镜通道','select',channel,channel=>change({channel}),{choices:filterChannels(l,channel)}));
    }
    if(effect.kind==='texture'){
      const pictures=Object.values(session.doc.paint.assets).filter(a=>!isSelectionAsset(a));
      const choices=[['checker','棋盘格'],['stripes','条纹'],['dots','圆点'],...pictures.map(a=>['asset:'+a.id,a.name])];
      const current=effect.pattern==='image'?'asset:'+effect.asset:effect.pattern;
      body.append(field('纹理来源','select',current,v=>change(v.startsWith('asset:')?
        {pattern:'image',asset:v.slice(6),scale:effect.pattern==='image'?effect.scale:1}:
        {pattern:v,asset:null}),{choices}),
        field('纹理投影','select',effect.projection,projection=>change({projection}),
          {choices:[['uv','UV'],['xy','平面 XY'],['xz','平面 XZ'],['yz','平面 YZ']]}),
        numeric('scale','重复次数',{min:.01,max:256,dragSpeed:.05}),
        numeric('rotation','旋转 (°)',{min:-360,max:360,dragSpeed:1}),
        numeric('offsetX','横向偏移',{min:-10,max:10,dragSpeed:.005}),
        numeric('offsetY','纵向偏移',{min:-10,max:10,dragSpeed:.005}));
    }else if(effect.kind==='colorId'){
      const chips=element('div');chips.className='material-id-chips';
      for(const hex of effect.colors){
        const chip=localButton('',()=>void run(()=>change({colors:effect.colors.filter(v=>v!==hex)})));
        chip.disabled=effect.colors.length===1;chip.style.backgroundColor=hex;
        chip.title=chip.disabled?hex:'移除 '+hex;chip.setAttribute('aria-label',chip.title);chips.append(chip);
      }
      body.append(chips,localButton('编辑 ID 选色…',()=>meshMaps.open(l,index)),
        numeric('tolerance','ID 容差',{min:0,max:255,step:1,dragSpeed:1}));
    }else if(effect.kind==='compare'){
      const channels=scalarChannels.map(k=>[k,channelSpecs[k].name]);
      body.append(field('下方合成通道','select',effect.input,input=>change({input}),{choices:channels}),
        field('比较方式','select',effect.test,test=>change({test}),{choices:[['greater','大于'],['less','小于'],['near','容差以内']]}),
        field('比较对象','select',effect.against,against=>change({against}),{choices:[['value','固定值'],['mask','当前蒙版'],...channels]}));
      if(effect.against==='value')body.append(numeric('threshold','比较值',{min:0,max:1,dragSpeed:.005}));
      body.append(numeric('tolerance','容差',{min:0,max:1,dragSpeed:.005}),
        numeric('softness','柔和度',{min:0,max:1,dragSpeed:.005}));
    }else if(effect.kind==='fill'){
      body.append(color?field('填充颜色','color',effect.color,color=>change({color})):
        numeric('value','填充灰度',{min:0,max:1,dragSpeed:.01}));
    }else if(effect.kind==='paint'){
      const draw=localButton('视口绘制…',()=>startMaterialTool('paint',l,prop,index));
      draw.disabled=!effect.enabled;
      body.append(draw);
      if(effect.brushes.length)body.append(button('清空 '+effect.brushes.length+' 笔',()=>change({brushes:[]})));
    }else if(effect.kind==='anchor'){
      body.append(field('来源锚点','select',effect.source,source=>change({source}),{choices:sources.map(layer=>[layer.id,layer.name])}),
        field('锚点取样','select',effect.channel,channel=>change({channel}),{choices:anchorChannels}));
      const source=sources.find(item=>item.id===effect.source);
      if(source)body.append(relationButton('定位来源　'+source.name,()=>jumpMaterialLayer(source)));
      if(summary)summary.textContent=sources.find(layer=>layer.id===effect.source)?.name||summary.textContent;
    }else if(effect.kind==='gradientMap'){
      const strip=element('div');
      strip.className='material-gradient-strip';
      strip.style.background='linear-gradient(90deg in srgb-linear,'+effect.shadows+','+effect.midtones+' '+(100*effect.midpoint)+'%,'+effect.highlights+')';
      body.append(strip,field('暗部','color',effect.shadows,shadows=>change({shadows})),
        field('中间色','color',effect.midtones,midtones=>change({midtones})),
        field('亮部','color',effect.highlights,highlights=>change({highlights})),
        numeric('midpoint','中点',{min:.01,max:.99,dragSpeed:.005}),
        button('反转渐变',()=>change({shadows:effect.highlights,highlights:effect.shadows,midpoint:Number((1-effect.midpoint).toFixed(8))})));
    }else if(effect.kind==='replaceColor'){
      body.append(field('源颜色','color',effect.from,from=>change({from})),
        field('目标颜色','color',effect.to,to=>change({to})),
        numeric('tolerance','容差 (%)',{min:0,max:100,dragSpeed:.5}),
        numeric('softness','羽化 (%)',{min:0,max:100,dragSpeed:.5}));
    }else if(effect.kind==='levels'){
      if(color)body.append(field('色阶通道','select',effect.channel||'color',channel=>change({channel}),
        {choices:levelChannels(l,effect.channel||'color')}));
      body.append(levelsHistogram(session.doc,l,prop,index));
      body.append(numeric('black','输入黑点',{min:0,max:effect.white-.0001}),numeric('white','输入白点',{min:effect.black+.0001,max:1}),
        numeric('gamma','中间调',{min:.1,max:5}),
        numeric('outBlack','输出黑点',{min:0,max:1,dragSpeed:.005}),
        numeric('outWhite','输出白点',{min:0,max:1,dragSpeed:.005}),
        button('重置色阶',()=>change({black:0,white:1,gamma:1,outBlack:0,outWhite:1})));
    }else if(['height','facing'].includes(effect.kind)){
      body.append(field(label+'方向','select',effect.axis,axis=>change({axis}),{choices:effectAxes}),
        numeric('center','阈值',{min:0,max:1}),numeric('feather','过渡',{min:.01,max:1}));
    }else if(Object.hasOwn(maskGeneratorFields,effect.kind)){
      for(const {key,label:fieldLabel,choices,min,max,step,dragSpeed} of maskGeneratorFields[effect.kind])
        body.append(choices?field(fieldLabel,'select',effect[key],value=>change({[key]:value}),{choices}):numeric(key,fieldLabel,{min,max,step,dragSpeed}));
    }
  }
  function renderEffectStack(form,l,editTarget,liveField,color=false){
    const prop=color?'layerEffects':'maskEffects',title=color?'图层效果':'蒙版效果';
    const effects=l[prop]||[],stack=element('section'),states=form.propertySections??={};
    const sources=color?[]:paintAnchorSources(session.doc.paint.layers,l).reverse();
    const key=(color?'layerEffects:':'effect:')+session.doc.id+':'+l.id+':',idFor=effectIdAt;
    const stateKey=(effect,index)=>key+idFor(effect,index);
    stack.className='mask-effects';
    stack.setAttribute('aria-label',title+' · '+l.name);
    const header=element('div');header.className='mask-effects-heading';
    header.append(element('strong',title));
    if(effects.length)header.append(element('small','自下而上'));
    stack.append(header);
    function applyEffects(next){
      return editTarget({[prop]:next.map(effect=>{
        if(effect.id)return effect;
        const id=crypto.randomUUID(),i=effects.indexOf(effect);
        if(i>=0&&Object.hasOwn(states,stateKey(effect,i)))states[key+id]=states[stateKey(effect,i)];
        return {...effect,id};
      })});
    }
    if(effects.length<maskEffectLimit){
      const add=field(color?'添加图层效果':'添加效果','select','',kind=>{
        if(!kind)return;
        if(kind==='colorId'){meshMaps.open(l,-1);return;}
        const effect=createStackEffect(kind,l,color,$('layer-channel').value);
        if(maskGeneratorKinds.has(kind)&&!l.mask&&(l.maskBase??1)===0&&!effects.length&&!l.maskStrokes?.length)effect.blend='replace';
        if(kind==='anchor'){
          if(!sources.length)throw Error('先在同一文件夹下方的绘制、贴花或填充层中打开「图层设置 → 发布涂装锚点」');
          Object.assign(effect,{source:sources[0].id,channel:'coverage',blend:'replace'});
        }
        states[key+effect.id]=true;
        revealEffects(l.id);
        if(l.id===session.selected&&effectProp(session.paintTarget)===prop)session.activeEffect={layerId:l.id,effectId:effect.id,prop};
        if(!color&&kind==='paint'&&!hasLayerMask(l))return editTarget({maskEffects:[effect],maskBase:0,maskEnabled:true});
        return applyEffects([...effects,effect]);
      },{choices:[['','添加效果…'],...Object.entries(maskEffectLabels).filter(([kind])=>color?layerEffectKinds(l).includes(kind):!colorAdjustments.includes(kind))]});
      add.classList.add('mask-effects-add');add.firstChild.remove();header.append(add);
    }
    for(const [index,effect] of [...effects.entries()].reverse()){
      const section=element('section'),row=element('div'),body=element('div'),label=maskEffectName(effect,session.doc.paint.assets);
      const state=stateKey(effect,index);
      section.className='mask-effect';row.className='mask-effect-row';body.className='mask-effect-parameters';
      section.dataset.effectId=idFor(effect,index);
      section.toggleAttribute('data-disabled',!effect.enabled);
      const controls=element('div');controls.className='mask-effect-actions';
      const toggle=localButton('',()=>{
        states[state]=body.hidden;updateOpen();
        form.dispatchEvent(new Event('property-section-change'));
      });
      toggle.className='mask-effect-toggle';toggle.dataset.lockAction='view';
      toggle.setAttribute('aria-label','参数 · '+label);
      toggle.innerHTML=workspaceIcons.chevron;
      toggle.append(element('strong',label));
      const mode=effect.blend||'replace',summary=element('small',color?Math.round(effect.opacity*100)+'%':maskEffectBlendLabel(mode));
      summary.className='mask-effect-mode';toggle.append(summary);
      body.setAttribute('role','group');body.setAttribute('aria-label',title+'参数 · '+l.name+' › '+label);
      function updateOpen(){
        const open=states[state]??index===effects.length-1;
        toggle.setAttribute('aria-expanded',String(effect.enabled&&open));
        body.hidden=!effect.enabled||!open;
        section.toggleAttribute('data-open',!body.hidden);
      }
      updateOpen();
      toggle.disabled=!effect.enabled;
      if(!lockOwner(l)){
        const grip=localButton('',()=>{});
        grip.className='mask-effect-grip';grip.innerHTML=workspaceIcons.grip;
        grip.setAttribute('aria-label','拖动排序 · '+label);grip.title='拖动排序 · Alt 拖动复制';
        grip.tabIndex=-1;
        bindEffectDrag({row,handle:grip,layer:l,prop,index,apply:next=>void run(()=>applyEffects(next))});
        row.append(grip);
      }
      row.append(toggle);
      const replaceEffect=patch=>({[prop]:effects.map((item,i)=>i===index?{...item,...patch}:item)});
      const change=patch=>editTarget(replaceEffect(patch));
      const enabled=field('启用'+label,'checkbox',effect.enabled,enabled=>change({enabled}));
      enabled.classList.add('mask-effect-enabled');enabled.firstChild.remove();enabled.title='启用'+label;
      controls.append(enabled);
      function action(name,icon,handler,disabled=false){
        const control=button('',handler);control.className='mask-effect-action';
        control.innerHTML=workspaceIcons[icon];control.title=name;control.setAttribute('aria-label',name);control.disabled=disabled;controls.append(control);
      }
      for(const [delta,text,icon] of [[1,'上移','moveUp'],[-1,'下移','moveDown']]){
        action(text+label,icon,()=>{
          const next=effects.slice();
          [next[index],next[index+delta]]=[next[index+delta],next[index]];
          return applyEffects(next);
        },index+delta<0||index+delta>=effects.length);
      }
      action('复制'+label,'copy',()=>{
        const id=crypto.randomUUID(),next=effects.slice();
        next.splice(index+1,0,{...structuredClone(effect),id});
        states[key+id]=false;
        return applyEffects(next);
      },effects.length>=maskEffectLimit);
      action('删除'+label,'trash',()=>applyEffects(effects.filter((_,i)=>i!==index)));
      row.append(controls);
      const numeric=(key,name,options)=>liveField(name,'number',effect[key]??(key==='outWhite'?1:0),value=>replaceEffect({[key]:value}),{...options,previewMask:!color});
      appendMaskEffectParameters(body,effect,label,mode,sources,change,numeric,summary,color,l,index);
      section.append(row,body);stack.append(section);
    }
    if(!color&&effects.length){
      const order=field('手绘修正','select',l.maskStrokeOrder||'before',maskStrokeOrder=>editTarget({maskStrokeOrder}),
        {choices:[['before','在效果前'],['after','在效果后']]});
      order.classList.add('mask-stroke-order');
      order.title='在效果后应用笔触，可直接遮盖或恢复最终蒙版';
      stack.append(order);
    }
    return stack;
  }
  function propertyMapPicker({label,title,value,choices,icon,onChange}){
    const select=element('select');
    select.setAttribute('aria-label',label);select.title=title;
    for(const [id,name] of choices)select.append(new Option(name,id));
    select.value=value??'';
    const restore=()=>{select.value=value??'';syncSelectMenu(select);};
    select.onchange=()=>{
      if(session.busy){restore();return;}
      void run(async()=>onChange(select.value)).then(ok=>{if(!ok&&select.isConnected)restore();});
    };
    const host=element('span');host.className='property-map-host';host.append(select);
    enhanceSelectMenu(select,{menuClass:'property-map-menu',iconOnly:true,triggerIcon:icon});
    const wrapper=host.firstElementChild;
    wrapper.classList.add('property-map-picker');
    return wrapper;
  }
  function propertySlotCard({assetId=null,documentId=null,channelLabel='',picker=null,onClear=null}){
    const card=element('div');card.className='property-slot-card';
    const asset=assetId?session.doc.paint.assets[assetId]:null;
    const imageDoc=documentId?session.doc.paint.imageDocuments?.[documentId]:null;
    if(asset){
      const control=localButton('',()=>showAsset(assetId,control));
      control.className='property-image-slot';control.dataset.lockAction='view';
      control.setAttribute('aria-label','查看贴图 · '+asset.name);
      control.title=asset.name+'（'+asset.width+' × '+asset.height+'）· 点击查看大图';
      const thumbnail=element('img');thumbnail.className='property-slot-thumb';
      thumbnail.src=assetUrl(assetId);thumbnail.alt='';thumbnail.loading='lazy';
      const text=element('span');text.className='property-slot-info';
      text.append(element('strong',asset.name),element('small',asset.width+' × '+asset.height));
      control.append(thumbnail,text);card.append(control);
    }else if(imageDoc){
      const control=localButton('',()=>session.areaSystem?.openImage(documentId));
      control.className='property-image-slot property-doc-slot';control.dataset.lockAction='view';
      control.setAttribute('aria-label','编辑图像文档 · '+imageDoc.name);
      control.title=imageDoc.name+' · 图像文档，点击打开编辑';
      const badge=element('span');badge.className='property-slot-doc-thumb';badge.innerHTML=workspaceIcons.image;
      const text=element('span');text.className='property-slot-info';
      text.append(element('strong',imageDoc.name),element('small','图像文档　实时绑定'));
      control.append(badge,text);card.append(control);
    }
    const actions=element('div');actions.className='property-slot-actions';
    if(imageDoc&&session.areaSystem){
      const editBtn=localButton('',()=>session.areaSystem.openImage(documentId));
      editBtn.className='property-slot-action';editBtn.dataset.lockAction='view';
      editBtn.innerHTML=workspaceIcons.pen;editBtn.title='编辑图像文档';editBtn.setAttribute('aria-label','编辑图像文档');
      actions.append(editBtn);
    }
    if(picker)actions.append(picker);
    if(onClear){
      const clearBtn=button('',onClear);
      clearBtn.className='property-slot-action property-slot-clear';
      clearBtn.innerHTML=workspaceIcons.close;clearBtn.title='清除'+channelLabel+'贴图，恢复数值';
      clearBtn.setAttribute('aria-label','清除'+channelLabel+'贴图');
      actions.append(clearBtn);
    }
    if(actions.childElementCount)card.append(actions);
    return card;
  }

  return {
    clearPropertyDraft,hasPropertyDraft:()=>!!propertyDraft,
    clearFormDraft(form,scope){if(!scope||form.contains(propertyDraft))clearPropertyDraft();},
    field,livePropertyField,startMaterialTool,layerRelationships,appendMaskEffectParameters,
    renderEffectStack,propertyMapPicker,propertySlotCard
  };
}
