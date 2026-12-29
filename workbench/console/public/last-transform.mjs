import * as THREE from 'three';
import {numericModelDelta,orientationLabels} from './paint-model-transform.mjs';
import {axisField,formatTransformField} from './workspace-range.mjs';

// Keep the original pivot and axes: after a rotation the object's current
// local basis is no longer the one the operator used.
export function transformValues(delta,{kind,center,basis,angles}){
  // Decomposing a matrix can replace Y=135 with (-180,45,-180) or lose full
  // turns. Preserve authored angles only if they reproduce the actual edit.
  const matches=values=>{
    try{
      const rebuilt=numericModelDelta(kind,values,center,basis);
      return delta.elements.every((value,i)=>Math.abs(rebuilt.elements[i]-value)<1e-7);
    }catch{return false;}
  };
  if(kind==='rotate'&&angles&&matches(angles))return angles;
  const frame=new THREE.Matrix4().makeRotationFromQuaternion(basis);
  const local=frame.clone().transpose().multiply(delta).multiply(frame);
  const values=kind==='translate'?new THREE.Vector3().setFromMatrixPosition(local).toArray():
    kind==='scale'?[local.elements[0],local.elements[5],local.elements[10]]:
    new THREE.Euler().setFromRotationMatrix(local,'XYZ').toArray().slice(0,3).map(THREE.MathUtils.radToDeg);
  // Decline skewed/unsupported transforms instead of silently approximating them.
  return matches(values)?values:null;
}

export function transformPanel(stage,signal,focus){
  let panel;
  function close(){panel?.remove();panel=null;}
  signal.addEventListener('abort',close,{once:true});
  stage.addEventListener('pointerdown',event=>{
    if(panel&&!panel.contains(event.target))close();
  },{capture:true,signal});
  return {close,open(operation){
    close();
    const form=panel=document.createElement('form');
    form.className='last-transform';form.setAttribute('aria-label','调整上次操作');
    const name={translate:'移动',scale:'缩放',rotate:'旋转'}[operation.kind];
    const heading=document.createElement('strong'),cancel=document.createElement('button');
    heading.textContent=name+'　'+orientationLabels[operation.space];
    cancel.type='button';cancel.textContent='×';cancel.setAttribute('aria-label','取消调整');
    const finish=()=>{if(panel===form){close();focus();}};
    cancel.onclick=finish;form.append(heading,cancel);
    const inputs=operation.values.map((value,i)=>{
      const axis='XYZ'[i],input=document.createElement('input');
      input.type='number';input.required=true;input.step='any';
      input.setAttribute('aria-label','调整'+name+' '+axis);
      formatTransformField(input,operation.kind,operation.unit);
      input.value=String(Number(value.toFixed(8)));
      form.append(axisField(axis,input));
      return input;
    });
    const note=document.createElement('output'),apply=document.createElement('button');
    apply.type='submit';apply.className='primary';apply.textContent='应用';
    form.append(note,apply);
    form.onkeydown=e=>{
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();finish();}
    };
    form.onsubmit=async event=>{
      event.preventDefault();if(apply.disabled)return;
      const values=inputs.map(i=>i.valueAsNumber);
      apply.disabled=true;
      try{await operation.replace(values);finish();}
      catch(error){note.textContent=error.message;apply.disabled=false;}
    };
    stage.append(form);
    const input=inputs[0];input.focus({preventScroll:true});input.select();
  }};
}
