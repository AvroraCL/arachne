import {recipeDialog} from './material-recipe-dialog.mjs';

const labels={color:'漆色',roughness:'粗糙度',metallic:'金属度',height:'高度',opacity:'不透明度',rust:'锈蚀范围',chipping:'磨损程度'};
const distribution=k=>k==='rust'||k==='chipping';

export function parameterTargets(layers,group){
  const children=new Map();
  for(const l of layers){
    if(!children.has(l.parentId))children.set(l.parentId,[]);
    children.get(l.parentId).push(l);
  }
  const targets=[];
  function visit(parent){
    for(const l of children.get(parent)??[]){
      if(l.kind==='group'){visit(l.id);continue;}
      for(const [key,label] of Object.entries(labels)){
        let value;
        if(distribution(key)){
          const effect=l.maskEffects?.find(e=>e.kind===key);
          if(effect)value=1-effect.threshold;
        }else if(key==='opacity')value=l.opacity;
        else if(l.kind==='fill'&&l.channels[key]&&!l.materialId&&!l.maps?.[key]&&!l.documentMaps?.[key])
          value=l.values[key]??.5;
        if(value!==undefined)targets.push({layer:l,key,label,value,name:l.materialControls?.[key]??''});
      }
    }
  }
  visit(group.id);
  return targets;
}

// Bindings live on their layer. Matching labels link parameters across nested folders.
export function parameterOperations(targets,bindings,changes){
  const patches=new Map();
  const patchFor=l=>{
    if(!patches.has(l.id))patches.set(l.id,{});
    return patches.get(l.id);
  };
  for(const t of targets){
    const {layer:l,key}=t;
    const name=(bindings.get(t)??t.name).trim();
    if(t.name!==name){
      const p=patchFor(l);
      p.materialControls??={...l.materialControls};
      if(name)p.materialControls[key]=name;else delete p.materialControls[key];
    }
    if(!name||!changes.has(name))continue;
    const value=changes.get(name),p=patchFor(l);
    if((typeof value==='string')!==(key==='color'))throw Error('颜色和数值请使用不同的参数名');
    if(distribution(key)){
      p.maskEffects=(p.maskEffects??l.maskEffects).map(e=>e.kind===key?{...e,threshold:1-value}:e);
    }else if(key==='opacity')p.opacity=value;
    else (p.values??={...l.values})[key]=value;
  }
  return Array.from(patches,([id,patch])=>({op:'update',id,patch}));
}

export function parameterDialog(layers,group,apply){
  const targets=parameterTargets(layers,group);
  const {body,show,status}=recipeDialog('智能材质参数');
  body.innerHTML=`<div class="paint-form-content" data-controls></div>
    <details><summary>绑定子图层属性</summary>
    <small>填入参数名即可公开，留空取消。同名参数一起调整。绑定随文件夹保存到智能材质。</small>
    <div class="paint-form-content" data-links></div></details>`;
  const fields=body.querySelector('[data-controls]'),links=body.querySelector('[data-links]');
  const bindings=new Map(),changes=new Map();
  function render(){
    fields.replaceChildren();
    const groups=new Map();
    for(const t of targets){
      const name=(bindings.get(t)??t.name).trim();
      if(!name)continue;
      if(!groups.has(name))groups.set(name,[]);
      groups.get(name).push(t);
    }
    for(const [name,group] of groups){
      const first=group[0],isColor=first.key==='color';
      if(group.some(t=>(t.key==='color')!==isColor)){
        fields.textContent='颜色和数值请使用不同的参数名';return false;
      }
      const label=document.createElement('label'),input=document.createElement('input');
      const differing=group.some(t=>t.value!==first.value);
      label.textContent=name+(isColor?'':' %')+(differing?' (多值)':'');
      label.title=group.map(t=>t.layer.name+' / '+t.label).join('\n');
      const value=changes.get(name)??first.value;
      if(isColor){input.type='color';input.value=value;}
      else{input.type='number';input.min=0;input.max=100;input.step='any';input.required=true;input.value=Number((value*100).toFixed(5));}
      input.oninput=()=>changes.set(name,isColor?input.value:input.valueAsNumber/100);
      label.append(input);fields.append(label);
    }
    if(!groups.size)fields.textContent='未绑定参数，可在下方为子图层设置参数名。';
    return true;
  }
  for(const t of targets){
    const label=document.createElement('label'),input=document.createElement('input');
    label.textContent=t.layer.name+' / '+t.label;
    input.maxLength=40;input.value=t.name;input.placeholder=t.label;
    input.oninput=()=>{bindings.set(t,input.value);render();};
    label.append(input);links.append(label);
  }
  body.querySelector('details').open=!targets.some(t=>t.name);
  if(!targets.length)status.textContent='请先向文件夹添加图层。';
  render();
  show(()=>{
    if(!render())return false;
    const ops=parameterOperations(targets,bindings,changes);
    if(ops.length)return apply(ops);
  });
}
