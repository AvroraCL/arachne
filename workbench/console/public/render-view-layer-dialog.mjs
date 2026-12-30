import {renderLimits} from './render-limits.mjs';
import {layerLights,resolveViewLayer} from './render-view-layers.mjs';
import {syncSelectMenu} from './paint-select.mjs';

export function setupViewLayerDialog({project,canOpen,run,command,api,sampleCount,captureRenderSettings}){
  const dialog=document.getElementById('view-layers-dialog'),trigger=document.getElementById('open-view-layers');
  const get=selector=>dialog.querySelector(selector);
  const form=get('form'),error=get('output'),fields=get('[data-fields]');
  const {current,title,samples,material,follow}=form.elements;
  const close=get('[data-close]'),add=get('[data-add]'),remove=get('[data-remove]');
  let origin,layers,index,pending=false,requestId;
  samples.max=renderLimits.maxSamples;
  const stale=()=>origin.id!==project()?.id||origin.revision!==project()?.revision;
  function sync(){
    trigger.disabled=!project()?.paint;
    if(!dialog.open)return;
    close.disabled=pending;
    get('.paint-form-content').inert=pending;
    for(const button of dialog.querySelectorAll('footer button'))
      button.disabled=pending||stale()||(!layers.length&&button.value!=='save');
    if(!pending&&stale())error.textContent='工程已变化，请重新打开视图层。';
  }
  function checks(selector,choices,selected,change){
    const list=get(selector);
    list.replaceChildren();
    const missing=selected.filter(id=>!choices.some(c=>c.id===id));
    for(const item of [...choices,...missing.map(id=>({id,name:'已移除 / '+id}))]){
      const label=document.createElement('label'),box=document.createElement('input');
      box.type='checkbox';box.checked=selected.includes(item.id);
      box.onchange=()=>change(box.checked?[...selected,item.id]:selected.filter(id=>id!==item.id));
      label.append(box,item.name);list.append(label);
    }
  }
  function show(){
    const layer=layers[index],paint=origin.paint;
    current.replaceChildren(...layers.map((l,i)=>new Option(l.name,String(i))));
    current.selectedIndex=index;current.disabled=remove.disabled=fields.hidden=!layer;
    syncSelectMenu(current);
    for(const field of [title,samples,material,follow])field.disabled=!layer;
    sync();
    if(!layer)return;
    title.value=layer.name;samples.value=layer.samples;
    const slots=[origin.source.material,...Object.keys(paint.textureSets??{})];
    material.replaceChildren(new Option('原始材质',''),...slots.map(s=>new Option(s,s)));
    if(layer.material&&!slots.includes(layer.material))material.add(new Option('已移除 / '+layer.material,layer.material));
    material.value=layer.material??'';syncSelectMenu(material);
    checks('[data-collections]',paint.sceneCollections?.collections??[],layer.collections,values=>{
      layer.collections=values;show();
    });
    const lights=layerLights(paint.renderLighting);
    follow.checked=layer.lights===null;
    follow.disabled=!lights.length&&follow.checked;
    get('[data-lights]').hidden=follow.checked;
    checks('[data-lights]',lights,layer.lights??[],values=>{layer.lights=values;show();});
    follow.onchange=()=>{layer.lights=follow.checked?null:lights.map(l=>l.id);show();};
  }
  function create(){
    requestId=crypto.randomUUID();
    let i=1;
    while(layers.some(l=>l.name==='视图层 '+i))i++;
    layers.push({name:'视图层 '+i,samples:sampleCount(),material:null,collections:[],lights:null});
    index=layers.length-1;show();title.select();
  }
  current.onchange=()=>{index=current.selectedIndex;show();};
  title.oninput=()=>{
    layers[index].name=title.value.trim();
    current.options[index].textContent=layers[index].name;syncSelectMenu(current);
  };
  samples.oninput=()=>layers[index].samples=samples.valueAsNumber;
  material.onchange=()=>layers[index].material=material.value||null;
  add.onclick=create;
  remove.onclick=()=>{requestId=crypto.randomUUID();layers.splice(index,1);index=Math.min(index,layers.length-1);show();};
  close.onclick=()=>dialog.close();
  dialog.addEventListener('cancel',e=>{if(pending)e.preventDefault();});
  trigger.onclick=()=>{
    if(!canOpen()||!project())return;
    trigger.closest('details').open=false;
    origin=project();layers=structuredClone(origin.paint.renderViewLayers??[]);index=0;
    requestId=crypto.randomUUID();error.textContent='';
    dialog.showModal();
    if(layers.length)show();else create();
  };
  form.oninput=()=>{requestId=crypto.randomUUID();error.textContent='';};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(pending||stale())return;
    pending=true;sync();
    const mode=e.submitter?.value??'save';
    const draft=structuredClone(layers),names=mode==='one'?[draft[index].name]:draft.map(l=>l.name);
    try{
      // Editing a layer does not require a live camera. For a render,
      // validate and freeze the requested view before saving the draft.
      const settings=mode==='save'?null:captureRenderSettings();
      if(JSON.stringify(draft)!==JSON.stringify(origin.paint.renderViewLayers??[])){
        const revision=origin.revision,id=origin.id;
        if(!await run(()=>command([{op:'renderViewLayers',layers:draft}]),error))return;
        if(project()?.id!==id||project()?.revision!==revision+1)throw Error('工程已变化，请重新打开视图层');
        origin=project();
      }
      if(settings){
        for(const name of names)resolveViewLayer(origin,name);
        const request={revision:origin.revision,requestId,names,settings};
        if(!await run(()=>api('/api/projects/'+origin.id+'/paint/render-layers',request),error))return;
      }
      dialog.close();
      if(mode!=='save')document.getElementById('open-task-monitor').click();
    }catch(e){error.textContent=e.message;}
    finally{pending=false;sync();}
  };
  return {sync};
}
