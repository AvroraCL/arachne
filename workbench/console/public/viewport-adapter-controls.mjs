import {viewportAdapters,parameters,viewportPreset} from './viewport-adapters.mjs';
import {openPresetPanel,presetProviders} from './extension-center.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {bindCompareWipe} from './compare-wipe.mjs';

export function previewControls({parent,view,viewport,activate,onCompare,signal,report}){
  const label=document.createElement('label');
  label.className='viewport-display-field';
  const select=document.createElement('select');
  select.setAttribute('aria-label','预览后端');
  select.dataset.flow='viewport.shading.backend';
  select.append(new Option('实时材质','material'),new Option('路径追踪','path-traced'));
  for(const adapter of viewportAdapters)select.append(new Option(adapter.label,adapter.id));
  label.append('预览后端',select);
  const panel=document.createElement('div');
  panel.className='viewport-display-fields';
  panel.hidden=true;
  const presets=document.createElement('div');
  presets.className='viewport-display-fields';
  parent.append(label,panel,presets);
  enhanceSelectMenu(select);
  let current,owner,dialog;
  const compare=document.createElement('label'),enabled=document.createElement('input');
  compare.className='viewport-display-check';
  enabled.type='checkbox';
  enabled.dataset.flow='viewport.shading.compare';
  compare.append(enabled,'左右对照');
  const reference=document.createElement('label'),path=document.createElement('input');
  reference.className='viewport-display-check';
  reference.hidden=true;
  path.type='checkbox';
  path.dataset.flow='viewport.shading.traceReference';
  reference.append(path,'左侧使用路径追踪');
  reference.title='与当前渲染预览对照。编译或暂停追踪时临时显示实时材质';
  const handle=document.createElement('div');
  handle.className='compare-wipe viewport-compare-wipe';
  handle.title='左侧为参考，右侧为校对预览。拖动分隔线，双击居中';
  handle.dataset.flow='viewport.shading.divider';
  const left=document.createElement('span'),right=document.createElement('span');
  left.textContent='实时材质';
  const traceLabel=document.createElement('span');
  traceLabel.textContent='路径追踪';
  traceLabel.className='trace-reference';
  handle.append(left,traceLabel,right);
  let split=.5;
  function updateSplit(value){
    split=value;
    handle.style.left=(value*100)+'%';
    handle.setAttribute('aria-valuenow',String(Math.round(value*100)));
    viewport.setPreviewSplit(enabled.checked?value:undefined);
  }
  const divider=bindCompareWipe(handle,{
    signal,label:'材质对照分隔线',getValue:()=>split,width:()=>view.getBoundingClientRect().width,apply:updateSplit
  });
  function toggleCompare(){
    reference.hidden=!enabled.checked;
    if(enabled.checked)view.append(handle);
    else{divider.reset();handle.remove();}
    updateSplit(split);
  }
  enabled.onchange=()=>{toggleCompare();onCompare();};
  path.onchange=onCompare;
  signal.addEventListener('abort',()=>handle.remove(),{once:true});
  function closePanel(){dialog?.abort();dialog=undefined;}
  function showPresets(){
    const providers=presetProviders();
    if(owner&&!providers.some(p=>p.id===owner.id&&p.digest===owner.digest))activate('material');
    presets.replaceChildren();
    presets.hidden=label.hidden||!providers.length;
    for(const provider of providers){
      const option=document.createElement('button');
      option.type='button';
      option.textContent=provider.manifest.name;
      option.title='插件预设（'+provider.id+'）';
      option.dataset.flow='viewport.preset.'+provider.id;
      option.onclick=()=>{
        try{
          const adapters=viewportAdapters.map(({id,label,fields})=>({id,label,fields}));
          const info={...viewport.previewSlots(),adapters};
          closePanel();
          dialog=new AbortController();
          openPresetPanel(provider,dialog.signal,{info,apply(data){
            const {adapter,values}=viewportPreset(data);
            start(adapter,values,provider);
          }});
        }catch(error){report(error);}
      };
      presets.append(option);
    }
  }
  showPresets();
  window.addEventListener('arachne-extensions',showPresets,{signal});
  signal.addEventListener('abort',closePanel,{once:true});
  const settings=new Map();
  select.onchange=()=>{
    const adapter=viewportAdapters.find(a=>a.id===select.value);
    if(!adapter){activate(select.value);return;}
    const values=settings.get(adapter.id)??parameters(adapter);
    settings.set(adapter.id,values);
    start(adapter,values);
  };
  function start(adapter,values,provider){
    current=adapter;
    owner=provider;
    right.textContent=provider?.manifest.name??adapter.label;
    panel.replaceChildren();
    panel.append(compare,reference);
    for(const {key,label,min,max,step,unit,value} of adapter.fields){
      const row=document.createElement('label'),input=document.createElement('input');
      input.setAttribute('aria-label',label);
      input.dataset.flow='viewport.shading.'+adapter.id+'.'+key;
      if(typeof value==='boolean'){
        row.className='viewport-display-check';
        input.type='checkbox';input.checked=values[key];
        row.append(input,label);
      }else{
        row.className='viewport-display-field';
        Object.assign(input,{type:'range',min,max,step,value:values[key]});
        input.dataset.scrubSuffix=unit??'';
        input.dataset.scrubDefault=String(value);
        row.append(label,input);
      }
      input.oninput=()=>{
        if(current!==adapter)return;
        values[key]=input.type==='checkbox'?input.checked:input.valueAsNumber;
        viewport.setPreviewAdapter(adapter.id,values);
      };
      panel.append(row);
    }
    activate('adapter');
    viewport.setPreviewAdapter(adapter.id,values);
  }
  function reset(){
    path.checked=false;
    if(enabled.checked){enabled.checked=false;toggleCompare();}
    if(current)viewport.setPreviewAdapter(null);
    current=undefined;
    owner=undefined;
    panel.hidden=true;
  }
  return {
    reset,closePanel,
    get tracing(){return enabled.checked&&path.checked;},
    get label(){return owner?.manifest.name??current?.label;},
    sync(mode){
      if(mode!=='adapter')reset();
      label.hidden=!['material','path-traced','adapter'].includes(mode);
      presets.hidden=label.hidden||!presets.childElementCount;
      panel.hidden=!current;
      const value=current?.id??mode;
      if(select.value!==value&&!label.hidden){select.value=value;syncSelectMenu(select);}
    }
  };
}
