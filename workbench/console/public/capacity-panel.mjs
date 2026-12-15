import {capacityFields,studio} from './studio-runtime.mjs';
import {recommendedCapacity} from './uv-selection-geometry.mjs';

export function capacityPanel(section,addField,changed){
  const panel=document.createElement('details');
  panel.className='capacity-panel';
  section.append(panel);
  panel.innerHTML=`<summary data-en="Project limits">工程容量上限</summary>
    <p class="settings-hint" data-en="Leave blank to use the recommendation. Changes apply to new operations on this device.">留空使用推荐值。保存后对本机后续操作生效。</p>
    <label class="capacity-warning" hidden><input type="checkbox" id="capacity-accept">
      <span data-en="Above the recommendation, the app may freeze or crash. I accept the risk of losing unsaved work.">超出推荐值可能导致卡顿、崩溃。我接受未保存的修改可能丢失的风险。</span></label>
    <div class="capacity-head"><button type="button" data-en="Reset all to auto">全部恢复自动</button>
      <span data-en="Recommended">推荐值</span><span data-en="Custom">自定义</span></div>`;
  const warning=panel.querySelector('.capacity-warning'),accept=warning.querySelector('input');
  const rows=capacityFields.map(field=>{
    const c=addField(panel,field);
    c.required=false;c.dataset.nativeRange="";c.dataset.capacity=field.capacity;
    const recommended=field.capacity==='modelMiB'?recommendedCapacity.modelBytes/1024**2:recommendedCapacity[field.capacity];
    const hint=document.createElement('span');
    hint.className='capacity-recommended';
    hint.textContent=recommended.toLocaleString('en-US');
    c.before(hint);
    c.setAttribute('aria-describedby','capacity-'+field.capacity);
    hint.id='capacity-'+field.capacity;
    c.onchange=()=>{if(+c.value===0)c.value='';};
    return {c,field,recommended};
  });
  let signature='';
  function clear(){accept.checked=false;signature='';}
  function update(saved={}){
    const raised=[];
    for(const {c,field,recommended} of rows){
      const en=studio.locale==='en';
      c.placeholder=en?'Auto':'自动';
      const max=field.range[1].toLocaleString('en-US');
      c.title=en?'Maximum '+max+' • Clear to use auto':'当前最高支持 '+max+'，留空恢复自动';
      c.classList.toggle('above-recommended',+c.value>recommended);
      if(+c.value>recommended&&+c.value!==saved[field.id])raised.push(field.id+'='+c.value);
    }
    const next=raised.join(',');
    if(next!==signature)accept.checked=false;
    signature=next;
    warning.hidden=!next;
  }
  panel.querySelector('button').onclick=()=>{
    for(const {c} of rows)c.value='';
    changed();
  };
  return {clear,update,confirmed(saved){update(saved);return !signature||accept.checked;},
    focus(){panel.open=true;accept.focus();warning.scrollIntoView({block:'center'});}};
}
