import {projectDocument} from './material-focus.mjs';
import {paintChannels,textureLabel} from './paint-channels.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {textureLayout} from './texture-layout.mjs';
import {exportTiles} from './texture-output.mjs';
import {textureContext} from './texture-plugins.mjs';
import {activeExtension} from './extension-center.mjs';
import {savedProtections} from './wt-protection-settings.mjs';
import {vehicleTargets} from './vehicle-texture-source.mjs';

// Project-only tools. No game directory, native command or second viewport.
export function mountVehicleTools({body,signal},project,bridge,viewport){
  body.innerHTML=`<details class="vehicle-tools" open><summary>当前纹理集</summary>
    <div class="vehicle-fields">
      <select aria-label="涂装纹理集"></select>
      <button type="button" data-pick>使用选中物体的材质</button>
      <div class="vehicle-source">颜色图<span></span></div>
      <div class="vehicle-source">N 图<span></span></div>
      <small></small>
    </div></details>
    <details class="vehicle-tools" open><summary>导出当前纹理集</summary>
    <div class="vehicle-fields">
      <div class="vehicle-export"><select aria-label="涂装贴图通道"></select>
        <button type="button" data-png>导出 PNG</button></div>
      <button type="button" data-protect hidden>原始贴图保护</button>
      <button type="button" data-skin>导出涂装包 ZIP</button>
      <small></small>
      <button type="button" data-cancel hidden>取消导出</button>
      <output role="status"></output>
    </div></details>`;
  const [slots,channel]=body.querySelectorAll('select');
  const [color,normal]=body.querySelectorAll('.vehicle-source span');
  const [info,note]=body.querySelectorAll('small');
  const find=q=>body.querySelector(q);
  const pick=find('[data-pick]'),png=find('[data-png]'),skin=find('[data-skin]');
  const cancel=find('[data-cancel]'),status=find('output');
  for(const id of paintChannels)channel.add(new Option(textureLabel(id),id));
  [slots,channel].forEach(n=>enhanceSelectMenu(n));
  const read=()=>projectDocument(project.document);
  const current=()=>project.document?.source.material;
  let model,lookup,available={},task,slot,users;
  const protect=find('[data-protect]');
  protect.onclick=async()=>{
    if(task||bridge.busy()){status.textContent='请先完成当前操作';return;}
    try{
      const plugin=await import('./wt-protect.mjs');
      if(!signal.aborted&&activeExtension('wt-protect'))plugin.open({id:'wt-protect',label:'原始贴图保护',project,signal,sources:viewport.textureSources()});
    }catch(error){status.textContent=error.message;}
  };
  function showProtection(){
    protect.hidden=!activeExtension('wt-protect');
    protect.disabled=!!task;
    if(protect.hidden)return;
    try{
      const on=savedProtections(read().id).some(r=>r.slot===slot);
      protect.textContent=on?'原始贴图保护 · 已设置':'原始贴图保护';
    }catch(e){status.textContent=e.message;}
  }
  window.addEventListener('wt-protection-change',showProtection,{signal});
  function source(field,name,loaded){
    field.textContent=name?(loaded?name:name+'（未加载）'):'未关联';
    field.title=field.textContent;
  }
  async function loadSlots(doc){
    lookup?.abort();
    lookup=new AbortController();
    const request=AbortSignal.any([signal,lookup.signal]);
    available={};
    slots.replaceChildren(new Option(current(),current()));
    slots.disabled=true;syncSelectMenu(slots);
    try{
      if(doc.source.format==='glb'){
        const res=await fetch('/api/projects/'+doc.id+'/paint/render-objects',{signal:request});
        const result=await res.json();
        request.throwIfAborted();
        if(!res.ok)throw Error(result.error);
        available=result.textureSlots;
      }else available={[doc.source.material]:{base:doc.paint.base}};
      slots.replaceChildren(...Object.keys(available).map(name=>new Option(name,name)));
      sync();
    }catch(e){if(!request.aborted)status.textContent=e.message;}
  }
  function sync(){
    const doc=read();
    if(!doc||signal.aborted)return;
    const key=JSON.stringify([doc.id,doc.source.reviewSource,doc.source.files?.[doc.source.reviewSource]]);
    if(slot!==current()||model!==key){
      task?.controller.abort();status.textContent='';slot=current();
    }
    if(model!==key){model=key;void loadSlots(doc);}
    if(slots.value!==slot)slots.value=slot;
    slots.disabled=!!task||slots.length<2;syncSelectMenu(slots);
    const ref=viewport.textureSources().get(slot);
    showProtection();
    source(color,ref?.colorFrom,ref?.colorLoaded);
    source(normal,ref?.normalFrom,ref?.normalLoaded);
    const {size,tiles}=textureLayout(doc,slot);
    users=viewport.materialUsers().get(slot);
    let dimensions='',error='';
    if(ref?.colorLoaded)try{
      const [c,n]=vehicleTargets(ref,ref.normalLoaded);
      dimensions='颜色 '+ref.colorSize.join(' × ')+' → '+c.join(' × ')+
        (ref.normalLoaded?'\nN 图 '+ref.normalSize.join(' × ')+' → '+n.join(' × '):'');
    }catch(e){error=e.message;}
    info.style.whiteSpace='pre-line';
    info.textContent=(dimensions||(!ref?.colorLoaded?'工程 '+size+' × '+size:''))+
      (users?.length?'\n'+users.length+' 个物体':'');
    const reason=!activeExtension('wt-skin')?'请先启用战雷涂装导出插件':
      !ref?.colorLoaded?'未关联原始颜色图，可单独导出 PNG':
      tiles.length?'请先合并 UDIM 瓦片':error;
    note.textContent=reason||(ref.normalLoaded?'颜色和 N 图 DDS + BLK':'仅颜色 DDS + BLK');
    skin.disabled=!!reason||!!task;png.disabled=pick.disabled=channel.disabled=!!task;
    syncSelectMenu(channel);cancel.hidden=!task;
  }
  function select(name){
    if(!name)status.textContent='请先在视口中选择物体';
    else if(!Object.hasOwn(available,name))status.textContent='该材质没有可用的纹理集';
    else if(project.selectTextureSet(name,undefined,undefined,available[name])===false)status.textContent='请先结束当前编辑';
    else status.textContent='';
    sync();
  }
  slots.onchange=()=>select(slots.value);
  pick.onclick=()=>{
    const scene=project.scene,picked=viewport.pickedSurface();
    if(picked?.projectId===read().id)return select(picked.name);
    const obj=scene?.projectId===read().id&&scene.activeId!=null?scene.inspectObject(scene.activeId):null;
    select(obj?.materialSlot||obj?.materials[0]?.name);
  };
  async function output(bundle){
    if(task||bridge.busy()){status.textContent='请先完成当前操作';return;}
    task={controller:new AbortController(),bundle};
    const abort=AbortSignal.any([task.controller.signal,signal]);
    const name=current(),id=read().id;
    sync();
    try{
      await bridge.flushMaterialChanges();
      abort.throwIfAborted();
      if(read()?.id!==id||current()!==name)throw Error('纹理集已切换');
      const doc=read();
      task.revision=doc.revision;
      const ref=viewport.textureSources().get(name);
      const {size,tiles}=textureLayout(doc,name);
      if(!bundle){
        const targets=ref?.colorLoaded&&!tiles.length?vehicleTargets(ref,ref.normalLoaded):null;
        const useNormal=['normal','metallic','roughness'].includes(channel.value);
        const target=targets?.[useNormal?1:0];
        await exportTiles(doc,name,channel.value,abort,text=>status.textContent=text,target);
        window.dispatchEvent(new Event('texture-cache-change'));
        status.textContent='贴图已导出';
        return;
      }
      const context=textureContext({read,slot:name,signal:abort});
      if(!activeExtension('wt-skin')||!ref?.colorLoaded||tiles.length)throw Error('请检查当前纹理集和导出插件');
      const {exportSourceSkin}=await import('./chromove-skin.mjs');
      await exportSourceSkin(context,ref,size,status,doc);
    }catch(e){if(!signal.aborted)status.textContent=abort.aborted?'导出已取消':e.message;}
    finally{task=null;sync();}
  }
  png.onclick=()=>output(false);skin.onclick=()=>output(true);cancel.onclick=()=>task?.controller.abort();
  const stop=project.subscribe(({kind})=>{
    if(kind==='project'&&task?.revision!=null&&task.revision!==read()?.revision)task.controller.abort();
    if(kind==='project'||kind==='textureSelection'||kind==='scene'&&users!==viewport.materialUsers().get(current()))sync();
  });
  signal.addEventListener('abort',stop,{once:true});
  window.addEventListener('arachne-extensions',()=>{if(task?.bundle&&!activeExtension('wt-skin'))task.controller.abort();sync();},{signal});
  sync();
}
