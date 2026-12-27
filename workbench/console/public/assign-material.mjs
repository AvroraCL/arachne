import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

export async function showAssignMaterial({doc,current,objects,faces,slot,focus,signal,action}){
  const response=await fetch('/api/projects/'+doc.id+'/paint/render-objects',{signal});
  const info=await response.json();
  if(!response.ok)throw Error(info.error||'无法读取材质槽');
  if(signal.aborted)return;
  const slots=info.textureSlots??{},names=[...new Set([...(info.materials??Object.keys(slots)),doc.source.material])].filter(Boolean);
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog assign-material';
  dialog.setAttribute('aria-label','指定材质');
  dialog.innerHTML=`<form>
    <header><h2>指定材质</h2><span></span></header>
    <section>
      <div class="assign-modes"><button type="button" data-mode="existing">已有材质</button>
        <button type="button" data-mode="new">新建材质</button>
        <button type="button" data-mode="copy">独立副本</button></div>
      <label data-scope><span>范围</span><select aria-label="替换范围" name="source"></select></label>
      <label data-existing><span>材质</span><select aria-label="目标材质" name="slot"></select></label>
      <div data-new>
        <label><span>名称</span><input name="label" aria-label="新材质名称" maxlength="180" autocomplete="off"></label>
        <label><span>底色</span><input type="color" name="color" aria-label="新材质底色" value="#b8b8b8"><output></output></label>
      </div>
      <p></p><div role="alert" hidden></div>
      <label data-restart hidden><input type="checkbox" name="restart">使用当前网格作为新起点</label>
    </section>
    <footer class="paint-form-footer"><button type="button" name="cancel">取消</button><button type="submit" class="primary">指定</button></footer>
  </form>`;
  const one=s=>dialog.querySelector(s),form=one('form'),fields=form.elements;
  const {source,color,label,cancel}=fields,target=fields.namedItem('slot'),submit=one('[type=submit]'),error=one('[role=alert]');
  const modes=dialog.querySelectorAll('[data-mode]');
  const scoped=!faces&&current.length>1;
  one('header span').textContent=faces?'已选 '+faces+' 个面':'已选 '+objects+' 个物体';
  one('[data-scope]').hidden=!scoped;
  source.append(new Option('所选物体的全部材质',''));
  for(const name of current)source.append(new Option('仅替换 · '+name,name));
  if(scoped&&slot&&current.includes(slot))source.value=slot;
  const idle=new Set(info.unusedTextureSlots);
  for(const name of names){
    const option=new Option(name,name);
    if(idle.has(name))option.dataset.detail='未指派';
    target.append(option);
  }
  let name='材质',n=1;
  while(names.includes(name))name='材质.'+String(n++).padStart(3,'0');
  label.value=name;
  const alternative=names.find(name=>!current.includes(name));
  target.value=alternative??names[0];
  color.oninput=()=>{one('output').textContent=color.value.toUpperCase();};color.oninput();
  document.body.append(dialog);
  if(scoped)enhanceSelectMenu(source);
  enhanceSelectMenu(target);
  let mode,writing=false;
  function change(next){
    mode=next;
    error.hidden=true;
    for(const b of modes)b.setAttribute('aria-pressed',String(mode===b.dataset.mode));
    one('[data-existing]').hidden=mode!=='existing';one('[data-new]').hidden=mode!=='new';
    submit.textContent=mode==='copy'?'创建副本':mode==='new'?'新建并指定':'指定';
    one('p').textContent={
      existing:'保持 UV 位置，使用目标材质的贴图和图层。修改共用材质会影响所有使用它的物体。',
      new:'新建独立的纯色材质，保留现有 UV。可在纹理集中继续添加图层。',
      copy:'每个物体单独复制材质、图层和节点。副本与原图层解除联动，图像素材与材质库引用仍共用。'
    }[mode];
    if(mode==='new'){label.focus();label.select();}
    if(mode==='existing')syncSelectMenu(target);
  }
  for(const b of modes)b.onclick=()=>change(b.dataset.mode);
  if(scoped)source.onchange=()=>{
    if(source.value&&source.value===target.value){
      target.value=names.find(n=>n!==source.value)??names[0];syncSelectMenu(target);
    }
  };
  const restart=fields.restart;
  restart.onchange=()=>{submit.disabled=!restart.checked;};
  const close=()=>dialog.close();
  cancel.onclick=close;
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  dialog.onkeydown=e=>{if(e.key!=='Tab')e.stopPropagation();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(writing||submit.disabled)return;
    writing=true;form.inert=true;error.hidden=true;
    const options={mode};
    if(scoped&&source.value)options.source=source.value;
    if(mode==='new'){options.name=label.value.trim();options.color=color.value;}
    if(mode==='existing')options.name=target.value;
    try{await action(options,restart.checked);dialog.close();}
    catch(e){
      writing=false;form.inert=false;error.textContent=e.message;error.hidden=false;
      if(e.message.includes('操作栈之后源模型已更新')){
        error.textContent='源模型已从外部更新。继续会保留当前网格，旧的建模步骤将无法单独调整。';
        one('[data-restart]').hidden=false;
        submit.disabled=!restart.checked;
        restart.focus();
      }
    }
  };
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{signal.removeEventListener('abort',close);dialog.remove();if(!signal.aborted)focus();};
  dialog.showModal();change(alternative||current.length>1?'existing':'new');
}
