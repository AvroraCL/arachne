import {coatLayers} from './uv-selection-geometry.mjs';
import {hasMaterialMask} from './paint-layer-tree.mjs';

export function recipeDialog(title,action='应用'){
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog material-recipe';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=`<form><header><h2></h2></header><div class="paint-form-content"></div>
    <output role="status"></output><footer><button type="button">取消</button>
    <button type="submit" class="primary"></button></footer></form>`;
  dialog.querySelector('h2').textContent=title;
  const ok=dialog.querySelector('[type=submit]'),body=dialog.querySelector('.paint-form-content');
  const status=dialog.querySelector('output'),controller=new AbortController();
  ok.textContent=action;
  dialog.querySelector('[type=button]').onclick=()=>dialog.close();
  dialog.onclose=()=>{controller.abort();dialog.remove();};
  return {dialog,body,status,show(submit){
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();
      if(ok.disabled)return;
      ok.disabled=true;
      try{
        if(await submit(controller.signal)!==false)dialog.close();
      }catch(e){status.textContent=e.message;}
      finally{ok.disabled=false;}
    };
    document.body.append(dialog);dialog.showModal();
  }};
}

export function coatDialog(layer,apply){
  const {body,show}=recipeDialog('蒙版立体边缘','生成关联图层');
  body.innerHTML=`<label>来源<select name="channel"><option value="mask">图层蒙版</option><option value="coverage">底色覆盖</option></select></label>
    <label>边缘宽度<input name="width" type="number" min="1" max="12" value="3" required></label>
    <label>漆层厚度 %<input name="depth" type="number" min="-100" max="100" value="18" required></label>
    <label>边缘凸起 %<input name="rim" type="number" min="-100" max="100" value="48" required></label>
    <label>接触阴影 %<input name="shadow" type="number" min="0" max="100" value="28" required></label>
    <small>负值形成凹陷，填 0 跳过该项。边缘随下方锚点更新，宽度按 1K 贴图像素计算。</small>`;
  const source=body.querySelector('select');
  if(!hasMaterialMask(layer))source.value='coverage';
  show(()=>{
    if(source.value==='mask'&&!hasMaterialMask(layer))throw Error('请先添加图层蒙版');
    if(source.value==='coverage'&&!layer.channels?.color)throw Error('来源图层未启用底色');
    const ops=coatLayers({source:layer.id,channel:source.value,
      ...Object.fromEntries(Array.from(body.querySelectorAll('input'),v=>[v.name,v.valueAsNumber]))});
    for(const {patch} of ops)for(const e of patch.maskEffects??[])e.id=crypto.randomUUID();
    return apply(layer.anchorPoint?ops.slice(1):ops);
  });
}
