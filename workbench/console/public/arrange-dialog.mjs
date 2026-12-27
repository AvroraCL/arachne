import {workspaceIcons} from './workspace-icons.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';
import {planArrangement} from './uv-selection-geometry.mjs';

const labels={start:'最小边',center:'中心',end:'最大边',space:'边缘等距',centers:'中心等距',fixed:'指定间距'};
const button=(key,value,text)=>`<button type="button" data-${key}="${value}">${text}</button>`;
const format=v=>Number(v.toFixed(3));
function caption(action,axis,uv){
  if(!uv||axis!==1)return labels[action];
  return {start:'顶边',end:'底边'}[action]??labels[action];
}

// UV coordinates are normalized per axis. A manually specified pixel gap
// must remain exact even when the anchor edge is at a fractional pixel.
export function planEditorArrangement({bounds,axis,action,active,cursor,reference,gap,snap,uv=false,uvSize=[4096,4096],uvOrigin=[0,0]}){
  const factor=uv?uvSize[axis]:1000;
  if(!Number.isFinite(factor)||factor<=0)throw Error('贴图尺寸无效');
  const intervals=bounds.map(item=>item[axis]),point=cursor[axis];
  const refs={active:intervals[active],cursor:[point,point],zero:uv?[uvOrigin[axis],uvOrigin[axis]+1]:[0,0]};
  const plan=planArrangement({bounds:intervals,action,reference:refs[reference],
    gap:action==='fixed'?gap/factor:undefined,anchor:active,
    step:snap&&!(uv&&action==='fixed')?1/factor:undefined});
  return {...plan,spacing:plan.spacing==null?null:plan.spacing*factor};
}

// A single transaction displays all preview states from the frozen bounds.
// Editing a gap or switching axes never accumulates previous displacements.
export function showArrangeDialog({host,uv=false,uvSize,uvTile,uvOrigin,kind,bounds,active,cursor,snap,preview,restore,commit,signal,focus}){
  const count=bounds.length;
  if(!count)throw Error('请先选择'+kind);
  const axes=uv?'UV':'XYZ',unit=uv?'px':'mm';
  let axis=uv?0:count===1?2:0,action=count===1&&!uv?'start':count>2?'space':'center';
  let applied=false,pending=false,valid=false;
  const dialog=document.createElement('dialog');
  dialog.className='arrange-dialog';
  dialog.setAttribute('aria-labelledby','arrange-title');
  dialog.innerHTML=`<form>
    <div class="arrange-title"><strong id="arrange-title">对齐与分布</strong><span></span>
      <button type="button" aria-label="关闭">${workspaceIcons.close}</button></div>
    <div class="arrange-row"><b>轴向</b><div class="arrange-options">${[...axes].map((k,i)=>button('axis',i,k)).join('')}</div></div>
    <div class="arrange-row"><b>对齐</b><div class="arrange-options">${['start','center','end'].map(k=>button('action',k,labels[k])).join('')}</div></div>
    <div class="arrange-row"><b>分布</b><div class="arrange-options">${['space','centers','fixed'].map(k=>button('action',k,labels[k])).join('')}</div></div>
    <div class="arrange-row" data-reference><b>参照</b><select name="reference" aria-label="对齐参照">
      <option value="selection">选区边界</option>
      <option value="active">活动${kind}</option>
      <option value="cursor">${uv?'二维':'三维'}游标</option>
      <option value="zero">${uv?'贴图边界':'世界原点'}</option>
    </select></div>
    <label class="arrange-row" data-spacing><b>间距</b><input type="number" name="gap" aria-label="指定间距" step="any" value="${uv?8:10}" data-scrub-number data-scrub-suffix=" ${unit}"></label>
    <output aria-live="polite"></output>
    <div class="arrange-actions"><label><input type="checkbox" name="live" checked>实时预览</label>
    <button type="button" name="cancel">取消</button><button type="submit" class="primary">应用</button></div>
  </form>`;
  const one=s=>dialog.querySelector(s),all=s=>[...dialog.querySelectorAll(s)];
  const form=one('form'),{reference,gap,live,cancel}=form.elements,submit=one('[type=submit]');
  const note=(message,bad=false)=>{one('output').textContent=message;one('output').classList.toggle('is-error',bad);};
  const unitName=' 个'+(kind==='UV 岛'?' ':'')+kind;
  one('.arrange-title span').textContent=count+unitName;
  if(uv&&uvTile>1001)reference.options[3].textContent='瓦片 '+uvTile+' 边界';
  const fixed=Number.isInteger(active)&&active>=0&&active<count;
  reference.options[1].disabled=!fixed||count===1;
  reference.options[0].disabled=count===1;
  if(count===1)reference.value='zero';
  document.body.append(dialog);
  enhanceSelectMenu(reference);
  function position(){
    const r=host.getBoundingClientRect();
    const x=Math.min(window.innerWidth-dialog.offsetWidth-8,r.right-dialog.offsetWidth-15);
    const y=Math.min(window.innerHeight-dialog.offsetHeight-8,r.top+16);
    dialog.style.left=Math.max(8,x)+'px';dialog.style.top=Math.max(8,y)+'px';
  }
  function update(force=false){
    if(pending)return;
    const align=['start','center','end'].includes(action);
    one('[data-reference]').hidden=!align;
    one('[data-spacing]').hidden=action!=='fixed';
    for(const b of all('[data-axis]'))b.setAttribute('aria-pressed',String(Number(b.dataset.axis)===axis));
    for(const b of all('[data-action]')){
      const k=b.dataset.action;
      b.textContent=caption(k,axis,uv);
      b.disabled=k==='fixed'?count<2:k==='space'||k==='centers'?count<3:false;
      b.setAttribute('aria-pressed',String(k===action));
    }
    position();
    valid=false;submit.disabled=true;
    try{
      const plan=planEditorArrangement({bounds,axis,action,active:fixed?active:undefined,cursor,
        reference:align?reference.value:undefined,gap:gap.valueAsNumber,snap,uv,uvSize,uvOrigin});
      if(force||live.checked)preview(axis,plan.moves);else restore();
      const offset=plan.spacing==null?'':(action==='centers'?' · 中心距 ':' · 间距 ')+format(plan.spacing)+' '+unit;
      const anchor=action==='fixed'?(fixed?' · 固定活动项':' · 固定首项'):'';
      note((plan.count?'移动 '+plan.count+unitName:'无需移动')+offset+anchor);
      valid=plan.count>0;submit.disabled=!valid;
    }catch(error){restore();note(error.message,true);}
  }
  for(const b of all('[data-axis]'))b.onclick=()=>{axis=Number(b.dataset.axis);update();};
  for(const b of all('[data-action]'))b.onclick=()=>{action=b.dataset.action;update();};
  reference.onchange=gap.oninput=live.onchange=()=>update();
  // The close event runs on a later task. Restore the preview before the
  // next shortcut can take a new snapshot of these same UV vertices.
  let dismissed=false;
  function close(){
    if(!applied&&!pending&&!dismissed){dismissed=true;restore();}
    dialog.close();
  }
  one('.arrange-title button').onclick=cancel.onclick=()=>{if(!pending)close();};
  dialog.oncancel=e=>{e.preventDefault();if(!pending)close();};
  dialog.onkeydown=e=>{if(e.key!=='Tab')e.stopPropagation();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!valid||pending)return;
    update(true);
    if(!valid)return;
    pending=true;form.inert=true;
    note('正在应用…');
    try{
      await commit();applied=true;dialog.close();
    }catch(error){
      pending=false;restore();form.inert=false;note(error.message,true);
    }
  };
  dialog.onclose=()=>{
    window.removeEventListener('resize',position);
    signal?.removeEventListener('abort',close);
    if(!applied&&!dismissed)restore();
    dialog.remove();if(!signal?.aborted)focus?.();
  };
  signal?.addEventListener('abort',close,{once:true});
  window.addEventListener('resize',position);
  dialog.showModal();update();
}
