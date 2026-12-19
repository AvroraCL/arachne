import {installProjectionInspector} from './projection-inspector.mjs';
import {newMaskEffect} from './paint-mask-effects.mjs';
import {previewMeshIds} from './uv-selection-geometry.mjs';
import {setSelectValue,syncSelectMenu} from './paint-select.mjs';
import {isSelectionAsset} from './uv-selection-region.mjs';

export function createMeshMapDialog({read,api,refresh,assetUrl}){
  const dialog=document.getElementById('mesh-map-dialog'),form=dialog.querySelector('form');
  const {resolution,idSource,mode,image,pick,only,replaceImage,keepId}=form.elements;
  const bake=form.querySelector('[data-bake]'),apply=form.querySelector('[type=submit]');
  const preview=form.querySelector('img'),status=form.querySelector('output'),pickRow=form.querySelector('[data-pick]');
  const {tolerance}=form.elements,swatches=form.querySelector('[data-swatches]');
  const resultCanvas=form.querySelector('canvas'),ctx=resultCanvas.getContext('2d',{willReadFrequently:true});
  const add=form.querySelector('[data-add-id]'),clear=form.querySelector('[data-clear-id]');
  const colors=new Set();
  let origin,layerId,controller,maps,editing;
  function bakeOptions(){
    const single=only.value&&only.value!=='all';
    form.querySelector('[data-replace-map]').hidden=!single;
    idSource.closest('label').hidden=!!single&&only.value!=='id';
    setSelectValue(replaceImage,'');
    bake.textContent=only.value?'烘焙'+only.selectedOptions[0].text:'烘焙 AO、曲率和 ID';
  }
  only.onchange=bakeOptions;
  function updateMask(){
    const size=resultCanvas.width;
    ctx.fillStyle='#111';ctx.fillRect(0,0,size,size);
    if(!preview.complete||!preview.naturalWidth||resultCanvas.hidden||!colors.size)return;
    const ratio=size/Math.max(preview.naturalWidth,preview.naturalHeight);
    const w=Math.max(1,Math.round(preview.naturalWidth*ratio)),h=Math.max(1,Math.round(preview.naturalHeight*ratio));
    ctx.clearRect(0,0,size,size);
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(preview,Math.floor((size-w)/2),Math.floor((size-h)/2),w,h);
    ctx.putImageData(previewMeshIds(ctx.getImageData(0,0,size,size),[...colors],Number(tolerance.value)),0,0);
  }
  function updateColors(){
    swatches.replaceChildren();
    for(const hex of colors){
      const chip=document.createElement('button');
      chip.type='button';chip.style.backgroundColor=hex;chip.title='移除 '+hex.toUpperCase();
      chip.setAttribute('aria-label',chip.title);
      chip.onclick=()=>{if(!controller){colors.delete(hex);updateColors();}};
      swatches.append(chip);
    }
    apply.disabled=!!controller||!image.value||(mode.value==='id'&&!colors.size);
    clear.disabled=!!controller||!colors.size;
    updateMask();
  }
  function addColor(){
    if(controller)return;
    if(colors.size>=32&&!colors.has(pick.value)){status.textContent='最多可选 32 色';return;}
    colors.add(pick.value);
    updateColors();
  }
  add.onclick=addColor;
  clear.onclick=()=>{colors.clear();updateColors();};
  tolerance.oninput=updateMask;
  preview.onload=updateMask;
  const group=()=>({cavity:'ao',id:'id',texture:'thickness'})[mode.value]||'curvature';
  function showPreview(){
    const id=image.value;
    preview.hidden=!id;
    if(id)preview.src=assetUrl(id);else preview.removeAttribute('src');
    pickRow.hidden=mode.value!=='id';
    preview.toggleAttribute('data-pickable',!pickRow.hidden);
    resultCanvas.hidden=!id||pickRow.hidden;
    colors.clear();updateColors();
    apply.textContent=mode.value==='id'&&keepId.checked?'应用 ID 效果':mode.value==='texture'?'添加纹理填充':'应用到蒙版';
  }
  function chooseMap(){
    const kind=group(),prefix={ao:'环境遮蔽 AO',curvature:'曲率',id:'ID.png',thickness:'厚度.png'};
    const options=[...image.options];
    const preferred=maps[kind]||options.findLast(option=>option.text.includes(prefix[kind]))?.value;
    setSelectValue(image,preferred||'');
    showPreview();
  }
  function listAssets(){
    const assets=Object.values(read().paint.assets).filter(item=>!isSelectionAsset(item));
    image.replaceChildren(new Option('选择工程图片',''),...assets.map(item=>new Option(item.name,item.id)));
    const used=new Set(read().paint.layers.flatMap(l=>[l.mask,...Object.values(l.maps||{}),...(l.maskEffects||[]).map(e=>e.asset)]));
    replaceImage.replaceChildren(new Option('保留现有引用',''),...assets.filter(a=>used.has(a.id)).map(a=>new Option(a.name,a.id)));
    setSelectValue(replaceImage,'');
    chooseMap();
  }
  mode.onchange=chooseMap;image.onchange=showPreview;
  keepId.onchange=()=>{apply.textContent=keepId.checked?'应用 ID 效果':'应用到蒙版';};
  preview.onclick=event=>{
    if(controller||pickRow.hidden||!preview.complete||!preview.naturalWidth)return;
    const rect=preview.getBoundingClientRect(),scale=Math.min(rect.width/preview.naturalWidth,rect.height/preview.naturalHeight);
    const x=Math.floor((event.clientX-rect.left-(rect.width-preview.naturalWidth*scale)/2)/scale);
    const y=Math.floor((event.clientY-rect.top-(rect.height-preview.naturalHeight*scale)/2)/scale);
    if(x<0||y<0||x>=preview.naturalWidth||y>=preview.naturalHeight)return;
    const pixel=document.createElement('canvas');pixel.width=pixel.height=1;
    const ctx=pixel.getContext('2d');ctx.drawImage(preview,x,y,1,1,0,0,1,1);
    const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
    if(!a){status.textContent='这里没有有效的 ID';return;}
    pick.value='#'+[r,g,b].map(n=>n.toString(16).padStart(2,'0')).join('');
    status.textContent='已取样 '+pick.value.toUpperCase();
    addColor();
  };
  async function execute(action,payload){
    if(controller)return;
    if(read().id!==origin.id||read().revision!==origin.revision){
      status.textContent='工程已变化，请重新打开网格贴图';return;
    }
    controller=new AbortController();
    const fields=[only,replaceImage,keepId,resolution,idSource,mode,image,pick,tolerance,add,clear,bake,apply];
    for(const field of fields)field.disabled=true;
    status.textContent=action==='mesh-bake'?'正在烘焙网格贴图…':'正在提取蒙版…';
    try{
      const result=await api('/api/projects/'+origin.id+'/paint/'+action,{revision:origin.revision,...payload},controller.signal);
      await refresh();
      if(read().id!==origin.id||read().revision!==result.revision){status.textContent='工程已变化，请重新打开网格贴图';return;}
      origin.revision=result.revision;
      if(action!=='mesh-bake'){dialog.close();return;}
      maps={...maps,...result.maps};
      const keys=Object.keys(result.maps),key=keys[0];
      if(keys.length===1)setSelectValue(mode,({id:'id',ao:'cavity',curvature:'convex'})[key]||'texture');
      listAssets();
      if(keys.length===1){setSelectValue(image,result.maps[key]);showPreview();}
      status.textContent=payload.replaceImage?'贴图已烘焙并替换引用':keys.length===3?'三张贴图已保存到当前工程':keys.length+' 张贴图已保存';
    }catch(error){
      status.textContent=controller.signal.aborted?'已取消':error.message;
    }finally{
      controller=null;
      for(const field of fields)field.disabled=false;
      if(editing>=0)mode.disabled=keepId.disabled=true;
      updateColors();
    }
  }
  bake.onclick=()=>execute('mesh-bake',{resolution:Number(resolution.value),idSource:idSource.value,
    only:only.value||undefined,replaceImage:replaceImage.value||undefined});
  form.onsubmit=event=>{
    event.preventDefault();
    if(!image.value||apply.disabled)return;
    if(mode.value==='texture'||mode.value==='id'&&keepId.checked){
      const layer=read().paint.layers.find(l=>l.id===layerId);
      if(!layer){status.textContent='目标图层已变化';return;}
      const maskEffects=[...(layer.maskEffects||[])];
      const props=mode.value==='id'?{kind:'colorId',colors:[...colors],tolerance:Number(tolerance.value)}:
        {...newMaskEffect('texture'),pattern:'image',scale:1};
      const index=editing>=0?editing:maskEffects.length;
      maskEffects[index]={id:crypto.randomUUID(),opacity:1,enabled:true,blend:'replace',...maskEffects[index],...props,asset:image.value};
      void execute('commands',{operations:[{op:'update',id:layerId,patch:{maskEnabled:true,maskEffects}}]});
      return;
    }
    void execute('mesh-mask',{image:image.value,layerId,mode:mode.value,...(mode.value==='id'?{colors:[...colors],tolerance:Number(tolerance.value)}:{})});
  };
  const close=()=>{if(controller)controller.abort();else dialog.close();};
  form.querySelector('[data-close]').onclick=close;
  dialog.oncancel=event=>{if(controller){event.preventDefault();close();}};
  return {open(layer,index){
    editing=index;
    origin={id:read().id,revision:read().revision};layerId=layer.id;maps={};
    form.reset();
    mode.disabled=keepId.disabled=index>=0;
    for(const field of [only,resolution,idSource,mode])syncSelectMenu(field);
    form.querySelector('.mesh-bake-settings').hidden=bake.hidden=index>=0;
    bakeOptions();
    if(index!==undefined){setSelectValue(mode,'id');setSelectValue(only,'id');bakeOptions();}
    if(index>=0){
      form.querySelector('[data-replace-map]').hidden=idSource.closest('label').hidden=true;
    }
    listAssets();
    if(index>=0){
      const e=layer.maskEffects[index];
      setSelectValue(image,e.asset);showPreview();
      tolerance.value=e.tolerance;
      for(const hex of e.colors)colors.add(hex);
      updateColors();
    }
    status.textContent='目标图层 · '+layer.name;
    dialog.showModal();
  }};
}

export function bindNormalBakeDialog({read,refresh,assetUrl}){
  const dialog=document.getElementById('normal-bake-dialog'),form=dialog.querySelector('form');
  const projection=installProjectionInspector(dialog,form);
  const {high,cage,pairNames,resolution,front,rear,createLayer}=form.elements;
  const status=form.querySelector('output'),preview=form.querySelector('img'),submit=form.querySelector('[type=submit]');
  const close=form.querySelector('[data-close]');
  let projectId,revision,controller;
  document.getElementById('open-normal-bake').onclick=()=>{
    const doc=read();
    if(!doc)return;
    projectId=doc.id;revision=doc.revision;
    form.reset();projection.reset();syncSelectMenu(resolution);
    form.querySelector('[data-low]').textContent='低模 · '+doc.name+' / '+doc.source.material;
    status.textContent='高模和低模须使用相同的坐标和比例。';
    preview.hidden=true;preview.removeAttribute('src');
    dialog.showModal();
  };
  close.onclick=()=>controller?controller.abort():dialog.close();
  dialog.oncancel=event=>{if(controller){event.preventDefault();controller.abort();}};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(controller)return;
    if(read()?.id!==projectId||read().revision!==revision){status.textContent='工程已变化，请重新打开烘焙窗口';return;}
    if(Number(front.value)+Number(rear.value)===0){status.textContent='向内和向外距离至少一项须大于零';return;}
    const file=high.files[0];
    if(!file)return;
    const params=new URLSearchParams({revision,resolution:resolution.value,front:front.value,rear:rear.value,createLayer:createLayer.checked});
    let body=file;
    if(cage.files[0]){body=new FormData();body.append('model',file);body.append('cage',cage.files[0]);}
    if(pairNames.checked)params.set('pairNames','true');
    if(read().textureSetName)params.set('textureSet',read().textureSetName);
    controller=new AbortController();
    for(const input of [high,cage,pairNames,resolution,front,rear,createLayer,submit])input.disabled=true;
    syncSelectMenu(resolution);
    close.textContent='取消烘焙';status.textContent='正在将高模表面投射到低模 UV…';
    preview.hidden=true;
    try{
      const response=await fetch('/api/projects/'+projectId+'/paint/mesh-normal?'+params,{method:'POST',
        headers:{...(body===file?{'Content-Type':'model/gltf-binary'}:{}),'X-Projection-Corrections':JSON.stringify(projection.spots)},body,signal:controller.signal});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'法线烘焙失败');
      await refresh();
      if(read()?.id!==projectId||read().revision!==result.revision){status.textContent='工程已变化，请重新打开烘焙窗口';return;}
      revision=result.revision;
      await projection.show(result.projectionMap);
      preview.src=assetUrl(result.maps.normal);preview.hidden=false;
      const {hits,valid}=result.coverage;
      status.textContent='命中 '+hits+' / '+valid+' 像素（'+(100*hits/valid).toFixed(1)+'%）· '+(createLayer.checked?'已添加法线填充层':'已保存到工程素材');
    }catch(error){status.textContent=controller.signal.aborted?'已取消烘焙':error.message;}
    finally{
      controller=null;close.textContent='关闭';
      for(const input of [high,cage,pairNames,resolution,front,rear,createLayer,submit])input.disabled=false;
      syncSelectMenu(resolution);
    }
  };
}
