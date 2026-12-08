import * as THREE from 'three';
import {renderSceneLightPlan,resolvedLightKind} from './render-lighting.mjs';

const SELECTED_COLOR=0xffb43d;
const LIGHT_COLOR=0xe6c86e;
const LIGHT_DISABLED_COLOR=0x686868;
const CAMERA_ACTIVE_COLOR=0xd8dfe8;
const CAMERA_IDLE_COLOR=0x8893a3;

function lineSegments(points,color,opacity=.92,dashed=false,dashScale=1){
  const geometry=new THREE.BufferGeometry().setFromPoints(points);
  const material=dashed
    ?new THREE.LineDashedMaterial({color,transparent:true,opacity,dashSize:.08*dashScale,gapSize:.055*dashScale,depthWrite:false})
    :new THREE.LineBasicMaterial({color,transparent:true,opacity,depthWrite:false});
  const lines=new THREE.LineSegments(geometry,material);
  if(dashed)lines.computeLineDistances();
  lines.renderOrder=4;
  return lines;
}

function circlePoints(radius,segments=24,plane='xy'){
  const pts=[];
  for(let i=0;i<segments;i++){
    const a0=i/segments*Math.PI*2,a1=(i+1)/segments*Math.PI*2;
    const p=(a)=>plane==='xy'?new THREE.Vector3(Math.cos(a)*radius,Math.sin(a)*radius,0)
      :plane==='xz'?new THREE.Vector3(Math.cos(a)*radius,0,Math.sin(a)*radius)
      :new THREE.Vector3(0,Math.cos(a)*radius,Math.sin(a)*radius);
    pts.push(p(a0),p(a1));
  }
  return pts;
}

function makeHitProxy(radius,info){
  const mesh=new THREE.Mesh(
    new THREE.SphereGeometry(radius,10,8),
    new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false,colorWrite:false})
  );
  mesh.userData.sceneHelperTarget=info;
  return mesh;
}

function buildLightHelper(spec,center,radius,floorY,selected){
  const kind=resolvedLightKind(spec);
  const color=selected?SELECTED_COLOR:spec.enabled?LIGHT_COLOR:LIGHT_DISABLED_COLOR;
  const opacity=selected?1:spec.enabled?.88:.45;
  const scale=Math.max(radius*.12,.08);
  const group=new THREE.Group();
  group.position.fromArray(spec.position);

  // Aim local -Z toward target center (Three.js lookAt aligns +Z; rotate Y by PI so -Z aims at center).
  const oriented=new THREE.Group();
  const dir=new THREE.Vector3().subVectors(center,group.position);
  const dist=Math.max(dir.length(),scale);
  if(dir.lengthSq()>1e-10){
    oriented.lookAt(center.clone().sub(group.position));
    oriented.rotateY(Math.PI);
  }
  group.add(oriented);

  // Center luminous dot.
  const dotColor=selected?SELECTED_COLOR:spec.enabled?new THREE.Color(spec.color||'#ffffff').lerp(new THREE.Color(LIGHT_COLOR),.45).getHex():LIGHT_DISABLED_COLOR;
  const core=new THREE.Mesh(
    new THREE.SphereGeometry(scale*.16,12,10),
    new THREE.MeshBasicMaterial({color:dotColor,depthWrite:false})
  );
  core.renderOrder=5;
  group.add(core);

  if(kind==='point'){
    const r=Math.max(scale*.55,Math.min(radius*.5,(spec.width||.2)*.5));
    group.add(lineSegments(circlePoints(r,24,'xy'),color,opacity,true,scale*2));
    group.add(lineSegments(circlePoints(r,24,'xz'),color,opacity*.7,true,scale*2));
    group.add(lineSegments(circlePoints(r*.55,20,'xy'),color,opacity*.55,false));
  }else if(kind==='sun'){
    const r=scale*.46;
    oriented.add(lineSegments(circlePoints(r,24,'xy'),color,opacity,false));
    const rays=[];
    for(let i=0;i<8;i++){
      const a=i/8*Math.PI*2,c=Math.cos(a),s=Math.sin(a);
      rays.push(new THREE.Vector3(c*r*1.35,s*r*1.35,0),new THREE.Vector3(c*r*2.05,s*r*2.05,0));
    }
    oriented.add(lineSegments(rays,color,opacity,false));
    oriented.add(lineSegments([new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-Math.min(dist*.75,radius*2.2))],color,opacity*.78,true,scale*3));
  }else if(kind==='spot'){
    const angleDeg=spec.spotAngle??45;
    const coneLen=Math.min(dist*.65,Math.max(scale*3.2,radius*.95));
    const halfRad=THREE.MathUtils.degToRad(Math.max(2,Math.min(85,angleDeg/2)));
    const baseR=Math.tan(halfRad)*coneLen;
    const conePts=[];
    for(const [sx,sy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      conePts.push(new THREE.Vector3(0,0,0),new THREE.Vector3(sx*baseR,sy*baseR,-coneLen));
    }
    for(const pt of circlePoints(baseR,32,'xy'))conePts.push(pt.clone().setZ(-coneLen));
    oriented.add(lineSegments(conePts,color,opacity,false));
    oriented.add(lineSegments([new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-coneLen)],color,opacity*.6,true,scale*2.5));
  }else{
    // Area light rectangle matching physical width x height.
    const hw=Math.max(scale*.45,(spec.width||scale*2)*.5);
    const hh=Math.max(scale*.45,(spec.height||scale*2)*.5);
    const c=[
      new THREE.Vector3(-hw,-hh,0),new THREE.Vector3(hw,-hh,0),
      new THREE.Vector3(hw,hh,0),new THREE.Vector3(-hw,hh,0)
    ];
    oriented.add(lineSegments([c[0],c[1],c[1],c[2],c[2],c[3],c[3],c[0]],color,opacity,false));
    oriented.add(lineSegments([c[0],c[2],c[1],c[3]],color,opacity*.32,false));
    oriented.add(lineSegments([new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-Math.min(dist*.5,Math.max(scale*2.4,radius*.65)))],color,opacity*.75,true,scale*2.5));
  }

  // Blender vertical drop line to ground plane for immediate spatial height perception.
  const dropY=floorY-group.position.y;
  if(Math.abs(dropY)>scale*.25){
    group.add(lineSegments([new THREE.Vector3(0,0,0),new THREE.Vector3(0,dropY,0)],color,opacity*.36,true,scale*2.5));
    const tick=scale*.16;
    group.add(lineSegments([
      new THREE.Vector3(-tick,dropY,0),new THREE.Vector3(tick,dropY,0),
      new THREE.Vector3(0,dropY,-tick),new THREE.Vector3(0,dropY,tick)
    ],color,opacity*.4,false));
  }

  const hitRadius=Math.max(scale*.75,kind==='area'?Math.min(radius*.55,Math.max(spec.width||0,spec.height||0)*.35):scale*.75);
  group.add(makeHitProxy(hitRadius,{kind:'light',id:spec.id}));
  return group;
}

function buildCameraHelper(camData,radius,{id,activeCamera,selected,aspect=16/9}){
  if(!camData?.eye||!camData?.target)return null;
  const color=selected?SELECTED_COLOR:activeCamera?CAMERA_ACTIVE_COLOR:CAMERA_IDLE_COLOR;
  const opacity=selected?1:activeCamera?.92:.58;
  const group=new THREE.Group();
  const eye=new THREE.Vector3(...camData.eye);
  const target=new THREE.Vector3(...camData.target);
  const up=new THREE.Vector3(...(camData.up||[0,1,0])).normalize();
  group.position.copy(eye);

  const forward=new THREE.Vector3().subVectors(target,eye);
  if(forward.lengthSq()<1e-10)return null;
  forward.normalize();
  const right=new THREE.Vector3().crossVectors(forward,up);
  if(right.lengthSq()<1e-10)right.set(1,0,0);
  else right.normalize();
  const trueUp=new THREE.Vector3().crossVectors(right,forward).normalize();
  const basis=new THREE.Matrix4().makeBasis(right,trueUp,forward.clone().negate());
  group.quaternion.setFromRotationMatrix(basis);

  const len=Math.max(radius*.36,.18);
  const fovRad=THREE.MathUtils.degToRad(Math.max(12,Math.min(100,camData.fov||38)));
  const hh=Math.max(len*.28,Math.min(len*.9,Math.tan(fovRad/2)*len));
  const hw=hh*Math.max(.5,Math.min(2.4,aspect));
  const apex=new THREE.Vector3(0,0,0);
  const tl=new THREE.Vector3(-hw,hh,-len),tr=new THREE.Vector3(hw,hh,-len);
  const br=new THREE.Vector3(hw,-hh,-len),bl=new THREE.Vector3(-hw,-hh,-len);
  const frustum=[apex,tl,apex,tr,apex,br,apex,bl,tl,tr,tr,br,br,bl,bl,tl];
  group.add(lineSegments(frustum,color,opacity,false));

  // Classic Blender top orientation triangle: solid filled for active camera, hollow for others.
  const triGap=hh*.16,triH=hh*.46,triW=hw*.48;
  const t0=new THREE.Vector3(-triW,hh+triGap,-len);
  const t1=new THREE.Vector3(triW,hh+triGap,-len);
  const t2=new THREE.Vector3(0,hh+triGap+triH,-len);
  if(activeCamera){
    const triGeo=new THREE.BufferGeometry().setFromPoints([t0,t1,t2]);
    const triMat=new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,transparent:true,opacity:selected?.95:.82,depthWrite:false});
    const tri=new THREE.Mesh(triGeo,triMat);
    tri.renderOrder=5;
    group.add(tri);
  }else{
    group.add(lineSegments([t0,t1,t1,t2,t2,t0],color,opacity,false));
  }

  group.add(makeHitProxy(Math.max(len*.55,hw*.75),{kind:'camera',id}));
  return group;
}

function sameCameraEye(a,b){
  if(!a?.eye||!b?.eye)return false;
  return a.eye.every((v,i)=>Math.abs(v-b.eye[i])<1e-4)&&a.target.every((v,i)=>Math.abs(v-b.target[i])<1e-4);
}

export function createViewportSceneHelpers(scene){
  const root=new THREE.Group();
  root.name='__arachne_scene_helpers__';
  root.userData.isSceneHelper=true;
  scene.add(root);
  let visible=true,signature='',hitTargets=[];

  function clear(){
    hitTargets=[];
    root.traverse(obj=>{
      if(obj.geometry)obj.geometry.dispose();
      if(obj.material){
        if(Array.isArray(obj.material))obj.material.forEach(m=>m.dispose());
        else obj.material.dispose();
      }
    });
    root.clear();
  }

  function update({lighting,renderCamera,bookmarks,activeElement,inCameraView,currentCamera,bounds,aspect=16/9}){
    const empty=bounds?.isEmpty?.()!==false;
    const center=empty?new THREE.Vector3():bounds.getCenter(new THREE.Vector3());
    const size=empty?new THREE.Vector3(2,2,2):bounds.getSize(new THREE.Vector3());
    const radius=Math.max(size.length()*.5,.5);
    const floorY=empty?0:bounds.min.y;
    const customLights=lighting?.preset==='custom'&&Array.isArray(lighting.lights)?lighting.lights:[];
    const nextSig=JSON.stringify([
      visible,empty?null:[center.toArray(),radius,floorY],
      lighting?.preset==='custom'?{rotation:lighting.rotation,lightStrength:lighting.lightStrength,lights:customLights}:null,
      renderCamera||null,
      (bookmarks||[]).map(b=>({id:b.id,camera:b.camera})),
      activeElement||null,!!inCameraView,
      inCameraView&&currentCamera?currentCamera.eye:null,
      Number(aspect.toFixed(3))
    ]);
    if(nextSig===signature)return false;
    signature=nextSig;
    clear();
    root.visible=visible;
    if(!visible)return true;

    if(customLights.length){
      const planned=renderSceneLightPlan(lighting,center.toArray(),radius);
      for(const spec of planned){
        const isSel=activeElement?.kind==='light'&&activeElement.id===spec.id;
        const helper=buildLightHelper(spec,center,radius,floorY,isSel);
        root.add(helper);
      }
    }

    if(renderCamera&&!(inCameraView&&sameCameraEye(renderCamera,currentCamera))){
      const isSel=activeElement?.kind==='camera'&&activeElement.id==='main';
      const helper=buildCameraHelper(renderCamera,radius,{id:'main',activeCamera:true,selected:isSel,aspect});
      if(helper)root.add(helper);
    }

    for(const entry of (bookmarks||[])){
      if(!entry?.camera)continue;
      if(renderCamera&&sameCameraEye(entry.camera,renderCamera))continue;
      if(inCameraView&&sameCameraEye(entry.camera,currentCamera))continue;
      const isSel=activeElement?.kind==='camera'&&activeElement.id===entry.id;
      const helper=buildCameraHelper(entry.camera,radius,{id:entry.id,activeCamera:false,selected:isSel,aspect});
      if(helper)root.add(helper);
    }

    root.traverse(obj=>{if(obj.userData?.sceneHelperTarget)hitTargets.push(obj);});
    return true;
  }

  function pick(raycaster){
    if(!visible||!hitTargets.length)return null;
    root.updateMatrixWorld(true);
    const hits=raycaster.intersectObjects(hitTargets,false);
    return hits[0]?.object?.userData?.sceneHelperTarget||null;
  }

  return {
    root,
    update,
    pick,
    setVisible(next){visible=!!next;root.visible=visible;},
    setSuppressed(suppressed){root.visible=!suppressed&&visible;},
    dispose(){clear();scene.remove(root);}
  };
}
