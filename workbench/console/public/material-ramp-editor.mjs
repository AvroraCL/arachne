import {editMaterialRamp} from './material-graph-edit.mjs';

const swatches=({low,high,stops})=>[{position:0,color:low},...stops,{position:1,color:high}];

export function materialRampEditor(params,change){
  const editor=document.createElement('div');
  editor.className='shader-ramp-editor';
  editor.innerHTML='<div class="shader-ramp-bar" aria-label="渐变预览"></div><div class="shader-ramp-stops"></div><button type="button" class="shader-ramp-add">添加色标</button>';
  const bar=editor.querySelector('.shader-ramp-bar'),rows=editor.querySelector('.shader-ramp-stops');
  const ramp={low:params.low,high:params.high,stops:params.stops??[]};
  const original=swatches(ramp);
  function preview(patch){
    const colors=swatches(patch).map(stop=>stop.color+' '+(stop.position*100)+'%');
    bar.style.backgroundImage='linear-gradient(to right in srgb-linear,'+colors.join(',')+')';
  }
  function apply(patch,save){
    if(!patch)return;
    preview(patch);
    change(patch,save);
  }
  editor.querySelector('.shader-ramp-add').onclick=()=>apply(editMaterialRamp(ramp,{kind:'add'}),true);
  original.forEach((stop,index)=>{
    const row=document.createElement('div'),swatch=document.createElement('input');
    swatch.type='color';swatch.value=stop.color;
    const name=index===0?'起点':index===original.length-1?'终点':'色标 '+index;
    swatch.setAttribute('aria-label',name+' 颜色');swatch.title=name+' 颜色';
    row.append(swatch);
    const setColor=save=>apply(editMaterialRamp(ramp,{kind:'color',index,color:swatch.value}),save);
    swatch.oninput=()=>setColor(false);
    swatch.onchange=()=>setColor(true);
    if(index===0||index===original.length-1){
      const label=document.createElement('span');label.textContent=name+' · '+(stop.position*100)+'%';row.append(label);
    }else{
      const pos=document.createElement('input');pos.type='number';pos.step='any';
      pos.setAttribute('aria-label',name+' 位置（%）');pos.title='色标位置（%）';pos.value=String(stop.position*100);
      const update=save=>{
        const patch=editMaterialRamp(ramp,{kind:'move',index,position:pos.valueAsNumber/100});
        pos.setCustomValidity(patch?'':'位置须在 0% 和 100% 之间，且不能与其他色标重合');
        if(patch)apply(patch,save);
        else if(save){
          pos.reportValidity();pos.value=String(stop.position*100);pos.setCustomValidity('');apply(ramp,false);
        }
      };
      pos.oninput=()=>update(false);pos.onchange=()=>update(true);
      const unit=document.createElement('span');unit.textContent='%';
      const remove=document.createElement('button');remove.type='button';remove.textContent='−';
      remove.title='移除'+name;remove.setAttribute('aria-label',remove.title);
      remove.onclick=()=>apply(editMaterialRamp(ramp,{kind:'remove',index}),true);
      row.append(pos,unit,remove);
    }
    rows.append(row);
  });
  preview(ramp);
  return editor;
}
