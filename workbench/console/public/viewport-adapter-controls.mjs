import {viewportAdapters,parameters} from './viewport-adapters.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

export function previewControls({parent,viewport,activate}){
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
  parent.append(label,panel);
  enhanceSelectMenu(select);
  let current;
  const settings=new Map();
  select.onchange=()=>{
    const adapter=viewportAdapters.find(a=>a.id===select.value);
    if(!adapter){activate(select.value);return;}
    current=adapter;
    const values=settings.get(adapter.id)??parameters(adapter);
    settings.set(adapter.id,values);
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
  };
  function reset(){
    if(current)viewport.setPreviewAdapter(null);
    current=undefined;
    panel.hidden=true;
  }
  return {
    reset,
    get label(){return current?.label;},
    sync(mode){
      if(mode!=='adapter')reset();
      label.hidden=!['material','path-traced','adapter'].includes(mode);
      panel.hidden=!current;
      const value=current?.id??mode;
      if(select.value!==value&&!label.hidden){select.value=value;syncSelectMenu(select);}
    }
  };
}
