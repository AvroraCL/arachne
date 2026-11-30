import * as THREE from 'three';
import {createModelPointerGeometry,modelAxisRotationGeometry,modelConstraintGeometry,modelDeltaGeometry,modelPivotGeometry} from './uv-selection-geometry.mjs';

export const worldAxes=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2);
export function modelOrientation(object,orientation='global'){
  if(orientation!=='local'||!object)return worldAxes.clone();
  // glTF node rotations use Y-up; the user's transform axes use Blender Z-up.
  const rotation=new THREE.Quaternion();object.updateWorldMatrix(true,false);
  object.matrixWorld.decompose(new THREE.Vector3(),rotation,new THREE.Vector3());
  return rotation.normalize().multiply(worldAxes);
}

export const modelPivotLabels={median:'中值点',bounds:'边界中心',active:'活动元素',cursor:'三维游标'};

export function modelPivotPoint(points,mode){
  return new THREE.Vector3(...modelPivotGeometry(points,mode==='bounds'));
}

export function numericModelDelta(tool,values,pivot,orientation=worldAxes){
  const valuesAt=modelDeltaGeometry(tool,values,pivot,orientation);
  if(!valuesAt)throw Error('变换数值超出范围，缩放倍数的绝对值至少为 0.01');
  return new THREE.Matrix4().fromArray(valuesAt);
}

const toolNames={translate:'移动',rotate:'旋转',scale:'缩放'},axisNames='XYZ';
const clean=n=>Number(n.toFixed(4)).toString();

export function constraintSegment(camera,center,direction){
  camera.updateMatrixWorld(true);
  const segment=modelConstraintGeometry(camera.projectionMatrix.elements,camera.matrixWorldInverse.elements,center,direction);
  return segment?segment.map(point=>new THREE.Vector3(...point)):null;
}

// A frozen transform frame. All previews are absolute deltas from gesture start.
export function createModelTransform({tool,pivot,orientation='global',localFrame,camera,rect,pointer}){
  const center=pivot.clone(),view=camera.clone();view.updateMatrixWorld(true);
  const global=worldAxes.clone(),local=localFrame.clone(),geometry=createModelPointerGeometry(tool,view,center,rect,pointer);
  const normal=new THREE.Vector3(...geometry.normal);
  let axis=null,exclude=false,stage=0,typed=[null,null,null],component=0,multiple=false,shift=false,ctrl=false;
  let valueLabel='',validation='';
  function frameName(){return stage===2?(orientation==='global'?'local':'global'):orientation;}
  function frame(){return frameName()==='local'?local:global;}
  function worldAxis(index=axis){return new THREE.Vector3(...geometry.axis(frame(),index));}
  function constrained(values,neutral=0){return values.map((n,i)=>axis===null||exclude&&i!==axis||!exclude&&i===axis?n:neutral);}
  function components(){return [0,1,2].filter(i=>axis===null||exclude&&i!==axis||!exclude&&i===axis);}
  function aboutAxis(degrees,direction){
    return new THREE.Matrix4().fromArray(modelAxisRotationGeometry(center,direction,degrees));
  }
  function result(){
    validation='';
    try{
      const indices=components(),entries=typed.slice(0,indices.length),hasNumber=entries.some(n=>n!==null),number=typed[component]===null||typed[component]===''?(tool==='scale'?1:0):Number(typed[component]);
      if(hasNumber&&entries.some(n=>n!==null&&!Number.isFinite(Number(n))))throw Error('继续输入数值，或 Esc 取消');
      let values;
      if(hasNumber){
        if(tool==='rotate'){
          if(Math.abs(number)>36000)throw Error('旋转角度超出范围');
          valueLabel=clean(number)+'°';
          return aboutAxis(number,axis===null?normal:worldAxis());
        }
        if(multiple){values=[0,0,0].map(()=>tool==='scale'?1:0);indices.forEach((index,i)=>{values[index]=typed[i]===null||typed[i]===''?(tool==='scale'?1:0):Number(typed[i]);});}
        else if(tool==='scale')values=constrained([number,number,number],1);
        else {values=[0,0,0];values[indices[0]]=number;}
      }else{
        values=geometry.delta(frame(),axis,exclude,shift,ctrl);
        if(tool==='rotate'){
          valueLabel=clean(values[0])+'°';
          return aboutAxis(values[0],axis===null?normal:worldAxis());
        }
      }
      valueLabel=values.map(clean).join(', ');
      return numericModelDelta(tool,values,center,frame());
    }catch(error){validation=error.message;return null;}
  }
  function key(event){
    const k=event.key.toLowerCase();
    if(['x','y','z'].includes(k)){
      const next=axisNames.indexOf(k.toUpperCase()),planeLock=event.shiftKey&&tool!=='rotate';
      if(axis===next&&exclude===planeLock){stage=(stage+1)%3;if(!stage)axis=null;}
      else{axis=next;exclude=planeLock;stage=1;}
      component=Math.min(component,components().length-1);
      return true;
    }
    if(k==='tab'&&tool!=='rotate'&&components().length>1){const count=components().length;component=(component+(event.shiftKey?count-1:1))%count;multiple=true;typed[component]??='';return true;}
    if(k==='backspace'){if(typed[component]===null)return true;typed[component]=typed[component].slice(0,-1);if(!typed[component])typed[component]=null;return true;}
    if(k==='delete'){typed=[null,null,null];multiple=false;component=0;return true;}
    if(k==='-'||k==='+'){const n=typed[component]??'';typed[component]=k==='+'?n.replace(/^-/,''):n.startsWith('-')?n.slice(1):'-'+n;return true;}
    if(/^\d$/.test(k)||k==='.'||k===','){
      const next=k===','?'.':k,value=typed[component]??'';
      if(next==='.'&&value.includes('.'))return true;
      if(value.length<16)typed[component]=value+next;
      return true;
    }
    return false;
  }
  return {tool,key,result,
    move(event){geometry.move(event.clientX,event.clientY);shift=event.shiftKey;ctrl=event.ctrlKey||event.metaKey;},
    modifiers(event){shift=event.shiftKey;ctrl=event.ctrlKey||event.metaKey;},
    describe(){const entries=typed.slice(0,components().length),numeric=entries.some(n=>n!==null),entry=multiple?entries.map((n,i)=>(i===component?'[':'')+(n??'·')+(i===component?']':'')).join(', '):typed[component];return {tool,axis:axis===null?null:axisNames[axis],exclude,orientation:frameName(),error:validation,
      label:toolNames[tool]+' · '+(frameName()==='local'?'局部':'全局')+(axis===null?'':(exclude?' 平面 ':' ')+axisNames[axis])+' · '+(numeric?(entry??''):valueLabel)+' · Enter 确认 / Esc 取消'};},
    guide(){return axis===null?[]:(exclude?[0,1,2].filter(i=>i!==axis):[axis]).map(i=>({axis:axisNames[i],direction:worldAxis(i)}));}
  };
}
