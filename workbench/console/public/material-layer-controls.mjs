import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {channelSpecs,channelBlendChoices,layerChannelBlend} from './paint-channels.mjs';

export function createInlineBlendSelect({value,choices,title,ariaLabel,disabled,isBusy,onChange}){
  const select=document.createElement('select');
  select.toggleAttribute('data-layer-locked',disabled);
  select.setAttribute('aria-label',ariaLabel);
  select.title=title;
  for(const [key,label] of choices)select.append(new Option(label,key));
  select.value=value;
  select.disabled=disabled||isBusy();
  const container=document.createDocumentFragment();
  container.append(select);
  enhanceSelectMenu(select);
  const wrapper=select.parentElement;
  wrapper.classList.add('layer-inline-blend');
  const stop=event=>event.stopPropagation();
  wrapper.addEventListener('pointerdown',stop);
  wrapper.addEventListener('click',stop);
  wrapper.addEventListener('dblclick',stop);
  select.onchange=event=>{
    event.stopPropagation();
    if(!disabled&&!isBusy())void onChange(select.value);
  };
  wrapper.addEventListener('wheel',event=>{
    if(disabled||isBusy()||!wrapper.contains(document.activeElement))return;
    event.preventDefault();event.stopPropagation();
    const next=Math.max(0,Math.min(select.options.length-1,select.selectedIndex+(event.deltaY>0?1:-1)));
    if(next!==select.selectedIndex){select.selectedIndex=next;syncSelectMenu(select);void onChange(select.value);}
  },{passive:false});
  return wrapper;
}
export function createInlineOpacityScrub({value,title,ariaLabel,disabled,isBusy,onDraft,onCommit}){
  const control=document.createElement('span'),input=document.createElement('input');
  control.className='workspace-range-field layer-inline-opacity';
  input.type='range';input.min='0';input.max='100';input.step='1';
  input.value=String(Math.round((value??1)*100));input.toggleAttribute('data-layer-locked',disabled);input.disabled=disabled||isBusy();
  input.title=title;input.setAttribute('aria-label',ariaLabel);
  input.oninput=()=>{if(!isBusy())onDraft?.(input.valueAsNumber/100);};
  input.onchange=()=>{
    onDraft?.(null);
    if(!isBusy())void onCommit(input.valueAsNumber/100);
  };
  input.addEventListener('workspace-range-cancel',()=>onDraft?.(null));
  control.append(input);
  return control;
}

export function layerMixControls(l,channel,{locked,isBusy,preview,commit}){
  const folder=l.kind==='group';
  const channelInactive=!!channel&&!folder&&!l.channels?.[channel];
  const blendChannel=channel||'color';
  let blendControl;
  if(folder){
    blendControl=document.createElement('span');blendControl.textContent='穿透';
    blendControl.className='layer-inline-blend-spacer';
    blendControl.title='文件夹穿透混合';
  }else{
    const modeKey=layerChannelBlend(l,blendChannel);
    blendControl=createInlineBlendSelect({
      value:modeKey,
      choices:channelBlendChoices(blendChannel),
      title:channelSpecs[blendChannel].name+'混合模式'+(channelInactive?' · 未启用':''),
      ariaLabel:l.name+' · '+channelSpecs[blendChannel].name+'混合模式',
      isBusy,disabled:locked||channelInactive,
      onChange:blend=>commit(channel&&channel!=='color'?{channelBlend:{...l.channelBlend,[channel]:blend}}:{blend})
    });
  }

  const opacityValue=channel&&!folder?(l.channelOpacity?.[channel]??1):(l.opacity??1);
  const opacityPatch=opacity=>channel&&!folder?{channelOpacity:{...l.channelOpacity,[channel]:opacity}}:{opacity};
  const opacityControl=createInlineOpacityScrub({
    value:opacityValue,
    title:(channel&&!folder?channelSpecs[channel].name+'不透明度':'不透明度')+(channelInactive?' · 未启用':''),
    ariaLabel:l.name+' · '+(channel&&!folder?channelSpecs[channel].name+'不透明度':'不透明度'),
    isBusy,disabled:locked||channelInactive,
    onDraft:opacity=>preview(opacity===null?null:opacityPatch(opacity)),
    onCommit:opacity=>commit(opacityPatch(opacity))
  });

  return [blendControl,opacityControl];
}
