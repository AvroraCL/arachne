import {studio} from './studio-runtime.mjs';
import {createContextActions,chromeButton} from './area-chrome.mjs';
import {snapLabels} from './model-snap-target.mjs';

const fields=[
  ['translate','移动','move',[.001,.005,.01,.05,.1,.25,.5,1],.1,x=>x<.01?x*1000+' mm':x<1?x*100+' cm':'1 m'],
  ['rotate','旋转','rotate',[1,5,10,15,30,45,90],5,x=>x+'°'],
  ['scale','缩放','scale',[.01,.05,.1,.25,.5],.1,x=>x*100+'%']
];

export function snapOptions(saved){
  const options={enabled:saved?.enabled===undefined?studio.snap:saved.enabled===true,target:Object.hasOwn(snapLabels,saved?.target)?saved.target:'increment'};
  for(const [key,,,choices,fallback] of fields)options[key]=choices.includes(saved?.[key])?saved[key]:fallback;
  return options;
}

export function createModelSnapping({saved,onChange,onTarget,error,focus}){
  const state=snapOptions(saved);
  const root=document.createElement('div');root.className='model-snapping';
  const menu=createContextActions('吸附设置',error,'model-command-list');
  function button(label,icon,action){
    const control=document.createElement('button');
    control.type='button';
    if(icon)chromeButton(control,icon,label);
    else control.setAttribute('aria-label',label);
    control.onclick=action;
    root.append(control);return control;
  }
  const magnet=button('增量吸附','magnet',toggle);
  const options=button('吸附设置',null,()=>{
    const rect=options.getBoundingClientRect();
    menu.open({clientX:rect.left,clientY:rect.bottom},'吸附设置',items().slice(1));
  });
  menu.bindTrigger(options);
  function update(){
    magnet.setAttribute('aria-pressed',String(state.enabled));
    const label=snapLabels[state.target]+'吸附';
    magnet.setAttribute('aria-label',label);
    magnet.title=label+' · Shift + Tab · Ctrl 临时切换'+(state.target!=='increment'?' · G 后按 B 指定基点':'');
    options.title='吸附设置 · '+label+' · '+fields.map(([key,,,,,fmt])=>fmt(state[key])).join(' / ');
  }
  function toggleTransform(){
    state.enabled=!state.enabled;update();onChange();
    return state.enabled;
  }
  function toggle(){
    if(magnet.disabled)return;
    toggleTransform();focus();
  }
  function choose(target){
    state.target=target;state.enabled=true;
    if(['vertex','edge','midpoint'].includes(target))onTarget?.();
    update();onChange();focus();
  }
  function items(){
    return [
      {label:(state.enabled?'关闭':'开启')+snapLabels[state.target]+'吸附',icon:'magnet',shortcut:'Shift Tab',keys:'snapping magnet 磁铁 对齐网格',run:toggle},
      ...Object.entries(snapLabels).map(([target,label])=>({
        label:label+'吸附',icon:state.target===target?'snapCheck':'',keys:'snap '+target,run:()=>choose(target)
      })),
      null,
      ...fields.map(([key,label,icon,choices,,fmt])=>({
        label:label+'步长',icon,shortcut:fmt(state[key]),
        children:choices.map(value=>({
          label:fmt(value),icon:value===state[key]?'snapCheck':'',keys:'snap',
          run:()=>{state[key]=value;choose(key==='translate'?'increment':state.target);}
        }))
      }))
    ];
  }
  update();
  return {root,toggle,toggleTransform,items,read:()=>({...state}),close:menu.close,dispose:menu.dispose,
    sync(visible,busy){
      root.hidden=!visible;
      magnet.disabled=options.disabled=busy;
    }};
}
