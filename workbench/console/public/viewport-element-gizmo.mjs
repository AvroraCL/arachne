import * as THREE from 'three';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {axisColors} from './viewport-colors.mjs';
import {worldAxes} from './paint-model-transform.mjs';
import {renderSceneLightPlan,renderLightRanges} from './render-lighting.mjs';

const INV_WORLD_AXES=worldAxes.clone().invert();

function worldToLightRelative(worldPos,center,radius,rotationDeg=0){
  const r=Math.max(radius,.001);
  // Three.js Y-up [x, y, z] -> Blender Z-up [x, -z, y]
  const dx=(worldPos.x-center.x)/r;
  const dy=-(worldPos.z-center.z)/r;
  const dz=(worldPos.y-center.y)/r;
  const rad=-THREE.MathUtils.degToRad(rotationDeg||0);
  const c=Math.cos(rad),s=Math.sin(rad);
  const rx=dx*c-dy*s;
  const ry=dx*s+dy*c;
  const [minP,maxP]=renderLightRanges.position;
  const clamp=v=>Number(Math.max(minP,Math.min(maxP,v)).toFixed(4));
  const out=[clamp(rx),clamp(ry),clamp(dz)];
  if(Math.hypot(...out)<.05)out[2]=.1;
  return out;
}

export function cameraQuaternionFromPose(camData){
  const eye=new THREE.Vector3(...camData.eye);
  const target=new THREE.Vector3(...camData.target);
  const up=new THREE.Vector3(...(camData.up||[0,1,0])).normalize();
  const forward=new THREE.Vector3().subVectors(target,eye);
  if(forward.lengthSq()<1e-10)return new THREE.Quaternion();
  forward.normalize();
  const right=new THREE.Vector3().crossVectors(forward,up);
  if(right.lengthSq()<1e-10)right.set(1,0,0);
  else right.normalize();
  const trueUp=new THREE.Vector3().crossVectors(right,forward).normalize();
  const basis=new THREE.Matrix4().makeBasis(right,trueUp,forward.clone().negate());
  return new THREE.Quaternion().setFromRotationMatrix(basis);
}

export function cameraPoseFromQuaternion(camData,quatThree){
  const eye=new THREE.Vector3(...camData.eye);
  const oldTarget=new THREE.Vector3(...camData.target);
  const dist=Math.max(eye.distanceTo(oldTarget),.05);
  const forward=new THREE.Vector3(0,0,-1).applyQuaternion(quatThree).normalize();
  const up=new THREE.Vector3(0,1,0).applyQuaternion(quatThree).normalize();
  const target=eye.clone().addScaledVector(forward,dist);
  return {
    ...camData,
    eye:eye.toArray().map(v=>Number(v.toFixed(5))),
    target:target.toArray().map(v=>Number(v.toFixed(5))),
    up:up.toArray().map(v=>Number(v.toFixed(5)))
  };
}

export function createElementGizmo({scene,domElement,getCamera,setNavigation,request,onLivePreview,onCommit}){
  const pivot=new THREE.Object3D();
  pivot.name='__arachne_element_gizmo_pivot__';
  pivot.userData.isSceneHelper=true;
  scene.add(pivot);

  let gizmo=null,helper=null,dragging=false,activeSpec=null,draftPayload=null;
  let lastCamera=null,currentMode='translate';

  function ensureGizmo(){
    const cam=getCamera();
    if(!cam)return null;
    if(!gizmo){
      gizmo=new TransformControls(cam,domElement);
      gizmo.setColors(axisColors.X,axisColors.Y,axisColors.Z,'#ffffff');
      gizmo.setSize(.75);
      gizmo.setSpace('local');
      gizmo.setMode(currentMode);
      gizmo.attach(pivot);
      helper=gizmo.getHelper();
      helper.userData.isSceneHelper=true;
      helper.visible=false;
      gizmo.enabled=false;
      scene.add(helper);

      gizmo.addEventListener('dragging-changed',event=>{
        const next=!!event.value;
        if(dragging===next)return;
        dragging=next;
        setNavigation(!dragging);
        if(!dragging&&draftPayload&&activeSpec){
          const commitSpec=activeSpec,commitData=draftPayload;
          draftPayload=null;
          onCommit?.(commitSpec,commitData);
        }
      });

      gizmo.addEventListener('objectChange',()=>{
        if(!dragging||!activeSpec)return;
        if(activeSpec.kind==='light'){
          const relPos=worldToLightRelative(pivot.position,activeSpec.center,activeSpec.radius,activeSpec.rotation);
          draftPayload={position:relPos};
          onLivePreview?.(activeSpec,draftPayload);
        }else if(activeSpec.kind==='camera'){
          if(currentMode==='translate'){
            const oldEye=new THREE.Vector3(...activeSpec.camera.eye);
            const delta=pivot.position.clone().sub(oldEye);
            const nextEye=pivot.position.toArray().map(v=>Number(v.toFixed(5)));
            const nextTarget=new THREE.Vector3(...activeSpec.camera.target).add(delta).toArray().map(v=>Number(v.toFixed(5)));
            draftPayload={camera:{...activeSpec.camera,eye:nextEye,target:nextTarget}};
          }else{
            draftPayload={camera:cameraPoseFromQuaternion(activeSpec.camera,pivot.quaternion.clone())};
          }
          onLivePreview?.(activeSpec,draftPayload);
        }
        request();
      });
    }
    if(lastCamera!==cam){
      lastCamera=cam;
      gizmo.camera=cam;
    }
    return gizmo;
  }

  function sync({visible,mode='translate',activeElement,lighting,renderCamera,bookmarks,bounds,inCameraView}){
    if(dragging)return;
    const ctrl=ensureGizmo();
    if(!ctrl||!helper)return;
    const toolMode=mode==='rotate'?'rotate':'translate';
    if(!visible||!activeElement||inCameraView){
      activeSpec=null;
      ctrl.enabled=false;
      helper.visible=false;
      return;
    }
    const empty=bounds?.isEmpty?.()!==false;
    const center=empty?new THREE.Vector3():bounds.getCenter(new THREE.Vector3());
    const radius=empty?1:Math.max(bounds.getSize(new THREE.Vector3()).length()*.5,.5);

    if(activeElement.kind==='light'&&lighting?.preset==='custom'){
      const planned=renderSceneLightPlan(lighting,center.toArray(),radius);
      const spec=planned.find(l=>l.id===activeElement.id);
      if(!spec){activeSpec=null;ctrl.enabled=false;helper.visible=false;return;}
      currentMode='translate';
      ctrl.setMode('translate');
      pivot.position.fromArray(spec.position);
      pivot.quaternion.copy(worldAxes);
      pivot.scale.setScalar(1);
      pivot.updateMatrixWorld(true);
      activeSpec={kind:'light',id:spec.id,center,radius,rotation:lighting.rotation||0};
      ctrl.enabled=true;
      helper.visible=true;
      return;
    }

    if(activeElement.kind==='camera'){
      let camData=null;
      if(activeElement.id==='main')camData=renderCamera||null;
      else camData=(bookmarks||[]).find(b=>b.id===activeElement.id)?.camera||null;
      if(!camData){activeSpec=null;ctrl.enabled=false;helper.visible=false;return;}
      currentMode=toolMode;
      ctrl.setMode(toolMode);
      pivot.position.fromArray(camData.eye);
      pivot.quaternion.copy(toolMode==='rotate'?cameraQuaternionFromPose(camData):worldAxes);
      pivot.scale.setScalar(1);
      pivot.updateMatrixWorld(true);
      activeSpec={kind:'camera',id:activeElement.id,camera:camData};
      ctrl.enabled=true;
      helper.visible=true;
      return;
    }

    activeSpec=null;
    ctrl.enabled=false;
    helper.visible=false;
  }

  return {
    sync,
    isDragging:()=>dragging,
    isHovered:()=>!!(gizmo?.enabled&&gizmo.axis),
    setCamera(cam){if(gizmo&&cam){lastCamera=cam;gizmo.camera=cam;}},
    dispose(){
      if(gizmo){gizmo.detach();gizmo.dispose();gizmo=null;}
      helper?.removeFromParent();helper=null;
      pivot.removeFromParent();
    }
  };
}
