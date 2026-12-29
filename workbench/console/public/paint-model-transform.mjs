import * as THREE from 'three';
import {snapLabels} from './model-snap-target.mjs';
import {createModelTransformKernel,modelConstraintGeometry,modelDeltaGeometry,modelPivotGeometry} from './uv-selection-geometry.mjs';

export const worldAxes=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2);
export function modelOrientation(object,orientation='global'){
  if(orientation!=='local'||!object)return worldAxes.clone();
  // glTF node rotations use Y-up; the user's transform axes use Blender Z-up.
  const rotation=new THREE.Quaternion();object.updateWorldMatrix(true,false);
  object.matrixWorld.decompose(new THREE.Vector3(),rotation,new THREE.Vector3());
  return rotation.normalize().multiply(worldAxes);
}

export const modelPivotLabels={median:'中值点',bounds:'边界中心',active:'活动元素',individual:'各自原点',cursor:'三维游标'};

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
export function createModelTransform({tool,pivot,orientation='global',localFrame,camera,rect,pointer,snap}){
  const view=camera.clone();view.updateMatrixWorld(true);
  const state=createModelTransformKernel(tool,view,pivot,rect,pointer,worldAxes,localFrame,orientation==='local',snap?.[tool]);
  const target=tool==='translate'&&snap?.target!=='increment'&&Object.hasOwn(snapLabels,snap?.target)?snap.target:null;
  let enabled=!!snap?.enabled,engaged=enabled;
  const toggle=event=>{
    engaged=enabled!==!!(event.ctrlKey||event.metaKey);
    if(target&&!engaged)state.snap(null);
    return engaged&&!target;
  };
  state.modifiers(false,engaged&&!target);
  return {tool,
    get target(){return target&&engaged&&state.describe().entry==null?target:null;},
    get enteringNumber(){return state.describe().entry!=null;},
    setSnapping(value,event){enabled=value;state.modifiers(event.shiftKey,toggle(event));},
    snap:state.snap,rebase:state.rebase,
    key:event=>state.key(event.key.toLowerCase(),event.shiftKey),
    move:event=>state.move(event.clientX,event.clientY,event.shiftKey,toggle(event)),
    modifiers:event=>state.modifiers(event.shiftKey,toggle(event)),
    result(){
      const matrix=state.result();
      return matrix?new THREE.Matrix4().fromArray(matrix):null;
    },
    describe(){
      const {axis,exclude,local,entry,values,error}=state.describe();
      const orientation=local?'local':'global',axisName=axis===null?null:axisNames[axis];
      const preview=values?.every(Number.isFinite)?(tool==='rotate'?clean(values[0])+'°':values.map(clean).join(', ')):'';
      const detail=toolNames[tool]+' · '+(local?'局部':'全局')+(axisName===null?'':(exclude?' 平面 ':' ')+axisName)
        +(engaged&&entry==null?' · '+(target?snapLabels[target]+'吸附 · B 基点':'吸附'):'')
        +' · '+(entry??preview);
      const angles=tool==='rotate'&&axisName&&values?Array.from(axisNames,a=>a===axisName?values[0]:0):null;
      return {tool,axis:axisName,exclude,orientation,error,angles,
        label:detail+' · '+(error||'空格或 Enter 确认 / Esc 取消')};
    },
    guide:()=>state.guides().map(([axis,x,y,z])=>({axis:axisNames[axis],direction:new THREE.Vector3(x,y,z)})),
    dispose:state.dispose
  };
}
