import {maxUVFeather} from './uv-selection-region.mjs';

// Overlay the canvas grid cell, outside the stage's pointer capture handlers.
export function createSelectionActions({host,enabled,selection,fill,maskSelection,onChange}){
  const bar=document.createElement('div');
  bar.className='document-selection-actions';bar.hidden=true;
  bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','选区操作栏');
  const toggle=document.createElement('label'),check=document.createElement('input');
  check.type='checkbox';check.checked=enabled;
  toggle.append('显示选区操作栏',check);
  check.onchange=()=>{selection().render();onChange();};
  function action(label,title,run){
    const button=document.createElement('button');
    button.type='button';button.textContent=label;button.title=title;button.onclick=run;
    bar.append(button);return button;
  }
  action('反选','反转当前选区',()=>selection().invert());
  const label=document.createElement('label'),input=document.createElement('input');
  Object.assign(input,{type:'number',min:0,max:maxUVFeather,step:1,value:0});
  input.setAttribute('aria-label','羽化半径');
  input.dataset.scrubNumber='';input.dataset.scrubSuffix=' px';input.dataset.scrubSpeed='1';
  input.oninput=()=>{if(input.validity.valid)selection().setFeather(input.valueAsNumber);};
  input.onchange=()=>{input.value=selection().getFeather();onChange();};
  label.append('羽化',input);bar.append(label);
  const paint=action('填充','填充前景色',fill);
  const mask=action('创建蒙版','从选区创建图层蒙版',event=>maskSelection(!event.altKey));
  const hide=action('蒙版隐藏','在蒙版上隐藏选区',()=>maskSelection(false));
  const close=action('×','隐藏操作栏，可在画布视图中重新开启',()=>{check.checked=false;check.onchange();});
  close.setAttribute('aria-label','关闭选区操作栏');
  host.append(bar);
  function update(info){
    bar.hidden=!check.checked||!info;
    if(bar.hidden)return;
    const {points,bounds,state,feather}=info;
    if(document.activeElement!==input&&input.valueAsNumber!==feather)input.value=feather;
    const paintingMask=state.editTarget==='mask';
    paint.disabled=paintingMask?!state.canFillMask:!state.canFillMaterial;
    paint.title=state.pixelWriteReason||(paint.disabled?'请先选择可绘制的图层':paintingMask?'以前景色灰度填充蒙版':'填充前景色');
    const reason=state.pixelWriteReason||(!state.canFillMask?'请先选择可编辑的图层':
      state.hasMask&&!state.maskEnabled?'蒙版已停用，Shift 点击蒙版缩略图可启用':'');
    mask.disabled=hide.disabled=!!reason;
    mask.textContent=state.hasMask?'蒙版显示':'创建蒙版';
    mask.title=reason||(state.hasMask?'用白色在现有蒙版上显示选区':'创建显示选区的图层蒙版');
    hide.title=reason||(state.hasMask?'用黑色在现有蒙版上隐藏选区':'创建隐藏选区的图层蒙版');
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const w=bar.offsetWidth,h=bar.offsetHeight;
    const bottom=Math.max(...ys)+10,top=Math.min(...ys)-10-h;
    const x=(Math.min(...xs)+Math.max(...xs)-w)/2;
    const y=bottom+h<=bounds.height-6?bottom:top>=24?top:bounds.height-h-8;
    bar.style.transform='translate('+Math.round(Math.max(22,Math.min(bounds.width-w-6,x)))+'px,'+
      Math.round(Math.max(22,Math.min(bounds.height-h-6,y)))+'px)';
  }
  return {update,toggle,enabled:()=>check.checked};
}
