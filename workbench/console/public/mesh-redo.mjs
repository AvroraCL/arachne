import {meshLabels} from './mesh-operation-dialog.mjs';

// A collapsed handle costs no history fetch. Always address the exact step
// returned by the commit, never the last step of a subsequently opened file.
export function createMeshRedo(stage,signal,{origin,request,preview,focus,remember},editTransform){
  let panel,context,cleanup,timer,version=0;
  function reset(){
    version++;clearTimeout(timer);cleanup?.();cleanup=null;
  }
  function close(){
    reset();panel?.remove();panel=context=null;
  }
  function sync(doc){
    if(context&&(context.id!==doc?.id||context.revision!==doc?.revision))close();
  }
  function handle(text){
    close();context=origin();
    panel=document.createElement('details');
    panel.className='mesh-redo';panel.tabIndex=-1;
    panel.setAttribute('aria-label','调整上次操作');
    const title=document.createElement('summary');
    title.textContent=text;title.title='调整上次操作 (F9)';
    panel.append(title);stage.append(panel);
    return panel;
  }
  function transform(kind){
    const current=handle({translate:'移动',rotate:'旋转',scale:'缩放'}[kind]);
    current.querySelector('summary').onclick=e=>{e.preventDefault();close();editTransform();};
  }
  function show(op,result){
    const index=result?.meshStepIndex;
    if(!Number.isInteger(index)||index<0||result.id!==origin()?.id||result.revision!==origin()?.revision)return;
    remember?.(op,result);
    const current=handle(meshLabels[op.type]),at=context;
    const form=document.createElement('form'),status=document.createElement('output');
    const fields=[];
    function number(name,label,min,max,step='any',scale=1){
      const row=document.createElement('label'),input=document.createElement('input');
      input.type='number';input.name=name;input.required=true;input.step=step;
      input.setAttribute('aria-label',label);input.dataset.scrubNumber='';
      input.min=min;input.max=max;input.defaultValue=String(op[name]*scale);
      row.append(label,input);form.append(row);fields.push([input,scale]);
    }
    if(op.type==='loop'){
      number('count','切割次数',1,64,1);number('factor','沿边位置 %',.001,99.999,'any',100);
    }else number('mm',op.type==='extrude'?'距离 mm':'宽度 mm',op.type==='extrude'?-1e7:.000001,1e7);
    if(op.type==='inset')number('depth','深度 mm',-1e7,1e7);
    if(op.type==='bevel'){
      number('segments','段数',1,32,1);number('profile','轮廓',.01,.99);
      const row=document.createElement('label'),check=document.createElement('input');
      check.type='checkbox';check.name='clampOverlap';check.defaultChecked=op.clampOverlap;
      row.append('限制重叠',check);form.append(row);fields.push([check,1]);
    }
    const submit=document.createElement('button');
    submit.type='submit';submit.textContent='应用';submit.className='primary';
    form.append(status,submit);current.append(form);
    const values=()=>({...op,...Object.fromEntries(fields.map(([input,k])=>[input.name,
      input.type==='checkbox'?input.checked:input.valueAsNumber/k]))});
    let saving=false;
    current.ontoggle=()=>{if(!current.open&&current===panel){reset();form.reset();submit.disabled=saving;status.textContent='';}};
    form.oninput=()=>{
      if(saving||current!==panel)return;
      reset();status.textContent='';submit.disabled=true;
      if(!form.checkValidity())return;
      const token=version,operation=values();
      timer=setTimeout(async()=>{
        try{
          const result=await request(at,{operation,index,preview:true});
          if(version===token&&current===panel&&current.open){
            cleanup=preview(operation,result.parts);submit.disabled=false;
          }
        }catch(e){if(version===token)status.textContent='预览失败　'+e.message;}
      },95);
    };
    form.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled||current!==panel)return;
      const operation=values();reset();saving=submit.disabled=true;
      try{
        const saved=await request(at,{index,operation});
        if(!signal.aborted){show(operation,saved);focus();}
      }catch(error){status.textContent=error.message;saving=submit.disabled=false;}
    };
    current.onkeydown=e=>{
      if(e.defaultPrevented)return;
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();current.open=false;focus();}
    };
  }
  stage.addEventListener('pointerdown',e=>{
    if(panel&&!panel.contains(e.target)&&e.button!==1)close();
  },{capture:true,signal});
  signal.addEventListener('abort',close,{once:true});
  return {close,sync,show,transform,available:()=>!!panel,expand(){
    if(!panel)return false;
    if(!panel.querySelector('form'))return false;
    panel.open=true;panel.focus({preventScroll:true});return true;
  }};
}
