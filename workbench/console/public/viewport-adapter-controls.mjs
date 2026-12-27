import {viewportAdapters,parameters,viewportPreset} from './viewport-adapters.mjs';
import {openPresetPanel,presetProviders} from './extension-center.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

export function previewControls({parent,viewport,activate,signal,report}){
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
    panel.replaceChildren();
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
    if(current)viewport.setPreviewAdapter(null);
    current=undefined;
    owner=undefined;
    panel.hidden=true;
  }
  return {
    reset,closePanel,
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
