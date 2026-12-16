import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

// Store only source node numbers. A new node or texture layout invalidates
// the association, and a lower LOD can temporarily omit some of these nodes.
const key=layout=>'arachne.wt-assets.presets.'+layout;
function load(layout){
  try{
    const entries=JSON.parse(localStorage.getItem(key(layout))||'[]');
    return new Map(entries.filter(([name,ids])=>typeof name==='string'&&name.trim()&&name.length<=40&&
      Array.isArray(ids)&&ids.length&&ids.every(n=>Number.isSafeInteger(n)&&n>=0)));
  }catch{return new Map();}
}

export function vehiclePresets(root,tr,changed){
  const panel=document.createElement('div');
  panel.className='vehicle-presets';panel.hidden=true;
  panel.innerHTML='<div><span></span><select></select><button type="button"></button></div>'+
    '<div hidden><small></small><button type="button"></button><button type="button"></button><button type="button"></button></div>'+
    '<div hidden><input maxlength="40"><button type="button"></button><button type="button"></button></div>';
  root.prepend(panel);
  const [header,tools,form]=panel.children,[label,select,edit]=header.children;
  const [info,undo,save,remove]=tools.children,[input,confirm,cancel]=form.children;
  select.setAttribute('aria-label',label.textContent=tr('外观预设','Appearance'));
  undo.textContent=tr('撤销','Undo');
  save.textContent=tr('另存为','Save as');
  remove.textContent=tr('删除','Delete');
  confirm.textContent=tr('保存','Save');
  cancel.textContent=tr('取消','Cancel');
  input.setAttribute('aria-label',input.placeholder=tr('预设名称','Preset name'));
  enhanceSelectMenu(select);
  let layout,saved,active='',hidden=new Set(),available=new Set();
  const original=tr('原始外观','Original'),custom=tr('自定义','Custom');
  function render(){
    const options=[new Option(original,'')];
    for(const name of saved.keys())options.push(new Option(name,'saved:'+name));
    if(active==='custom')options.push(new Option(custom,'custom'));
    select.replaceChildren(...options);select.value=active;syncSelectMenu(select);
    edit.textContent=tools.hidden?tr('编辑','Edit'):tr('完成','Done');
    edit.setAttribute('aria-pressed',String(!tools.hidden));
    undo.disabled=save.disabled=!hidden.size;
    remove.hidden=!active.startsWith('saved:');
    const count=visibleMask().length;
    info.textContent=hidden.size>count?tr('已隐藏 '+count+' / '+hidden.size,count+' / '+hidden.size+' hidden'):
      count?tr('已隐藏 '+count+' 个',count+' hidden'):tr('点击模型隐藏物体','Click to hide objects');
    info.title=tr('在预览中点击物体即可隐藏，撤销可逐个恢复','Click an object to hide it. Undo restores the last one.');
  }
  function visibleMask(){return [...hidden].filter(id=>available.has(id));}
  function apply(value){
    active=value;
    if(value!=='custom')hidden=new Set(saved.get(value.slice(6)));
    form.hidden=true;render();changed();
  }
  function store(next){
    try{
      if(next.size)localStorage.setItem(key(layout),JSON.stringify([...next]));
      else localStorage.removeItem(key(layout));
      saved=next;return true;
    }catch{info.textContent=tr('无法保存本地预设','Local storage unavailable');return false;}
  }
  select.onchange=()=>apply(select.value);
  edit.onclick=()=>{tools.hidden=!tools.hidden;form.hidden=true;render();changed();};
  undo.onclick=()=>{
    hidden.delete([...hidden].at(-1));
    apply(hidden.size?'custom':'');
  };
  save.onclick=()=>{
    form.hidden=false;input.value='';input.setCustomValidity('');input.focus();
  };
  cancel.onclick=()=>{form.hidden=true;save.focus();};
  input.oninput=()=>input.setCustomValidity('');
  input.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing)return;
    if(e.key==='Enter'){e.preventDefault();confirm.click();}
    if(e.key==='Escape'){e.preventDefault();cancel.click();}
  };
  confirm.onclick=()=>{
    const name=input.value.trim();
    if(!name||[original,custom].includes(name)||saved.has(name)){
      input.setCustomValidity(tr('请输入未使用的名称','Enter a unique name'));input.reportValidity();return;
    }
    if(store(new Map(saved).set(name,[...hidden]))){
      tools.hidden=true;apply('saved:'+name);
    }
  };
  remove.onclick=()=>{
    const name=active.slice(6),next=new Map(saved);
    if(!next.delete(name)||!window.confirm(tr('删除外观预设「'+name+'」？','Delete preset “'+name+'”?')))return;
    if(store(next))apply('');
  };
  function reset(){
    panel.hidden=tools.hidden=form.hidden=true;
    layout=undefined;active='';hidden=new Set();available=new Set();
  }
  return {
    reset,
    lockEditing(value){edit.disabled=value;},
    editing:()=>!tools.hidden,
    attach(index){
      if(!index.preset){reset();return;}
      if(index.preset!==layout){
        reset();layout=index.preset;saved=load(layout);
      }
      available=index.nodes;panel.hidden=false;render();
    },
    mask:visibleMask,
    pick(id){
      if(panel.hidden||tools.hidden)return false;
      if(!form.hidden||!available.has(id))return true;
      if(visibleMask().length+1>=available.size){
        info.textContent=tr('至少保留一个物体','Keep one object');return true;
      }
      hidden.add(id);apply('custom');return true;
    },
    selection(groups,only){
      const hiddenNodes=only?[...available].filter(id=>!only.has(id)):visibleMask();
      if(hiddenNodes.length)return {layout,groups:[{hiddenNodes},...groups]};
    }
  };
}
