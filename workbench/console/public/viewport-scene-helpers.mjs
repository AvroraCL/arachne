import * as THREE from 'three';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {renderSceneLightPlan,resolvedLightKind} from './render-lighting.mjs';

const SELECTED_COLOR=0xffa028;
const HOVER_COLOR=0xffcb78;
const LIGHT_COLOR=0x161616;
const LIGHT_DISABLED_COLOR=0x6b6b6b;
const CAMERA_ACTIVE_COLOR=0x141414;
const CAMERA_IDLE_COLOR=0x242424;

function makeFatSegments(points,{color,linewidth=1.6,opacity=.94,dashed=false,dashSize=.08,gapSize=.055}={}){
  const positions=[];
  for(const p of points)positions.push(p.x,p.y,p.z);
  const geometry=new LineSegmentsGeometry();
  geometry.setPositions(positions);
  const material=new LineMaterial({
    color,
    linewidth,
    transparent:opacity<1,
    opacity,
    dashed,
    dashSize,
    gapSize,
    dashScale:1,
    toneMapped:false,
    depthWrite:false,
    resolution:new THREE.Vector2(1280,720)
  });
  const lines=new LineSegments2(geometry,material);
  if(dashed)lines.computeLineDistances();
  lines.renderOrder=4;
  lines.userData.isLine2=true;
  return lines;
}

function circlePoints(radius,segments=32,plane='xy'){
  const pts=[];
  for(let i=0;i<segments;i++){
    const a0=i/segments*Math.PI*2,a1=(i+1)/segments*Math.PI*2;
    const p=a=>plane==='xy'?new THREE.Vector3(Math.cos(a)*radius,Math.sin(a)*radius,0)
      :plane==='xz'?new THREE.Vector3(Math.cos(a)*radius,0,Math.sin(a)*radius)
      :new THREE.Vector3(0,Math.cos(a)*radius,Math.sin(a)*radius);
    pts.push(p(a0),p(a1));
  }
  return pts;
}

// Icon vertices are in CSS pixels. Only the emitter shape lives in world units.
function makeScreenIcon(color,selected,kind){
  const icon=new THREE.Group();
  icon.userData.isBillboard=true;
  const points=[];
  if(kind){
    for(const [radius,count] of [[9,12],[12,16]]){
      const circle=circlePoints(radius,count*2);
      for(let i=0;i<circle.length;i+=4)points.push(circle[i],circle[i+1]);
    }
    if(kind==='sun'){
      for(let i=0;i<8;i++){
        const a=i*Math.PI/4,p=new THREE.Vector3(Math.cos(a),Math.sin(a),0);
        points.push(p.clone().multiplyScalar(14),p.multiplyScalar(19));
      }
    }
    icon.add(makeFatSegments(points,{color,linewidth:selected?1.5:1,opacity:.93}));
  }
  const dot=new THREE.Mesh(new THREE.CircleGeometry(selected?3:2,16),
    new THREE.MeshBasicMaterial({color,toneMapped:false,depthWrite:false,transparent:true}));
  dot.renderOrder=5;
  icon.add(dot);
  return icon;
}

function collectPickObjects(object,out){
  if(object.userData?.pickSegments)out.push(object);
  for(const child of object.children)collectPickObjects(child,out);
}

function attachPickSegments(object,points){
  const pairs=[];
  for(let i=0;i+1<points.length;i+=2)pairs.push([points[i].clone(),points[i+1].clone()]);
  object.userData.pickSegments=pairs;
  return object;
}

function buildLightHelper(spec,center,radius,floorY,{selected,hovered}){
  const kind=resolvedLightKind(spec);
  const color=selected?SELECTED_COLOR:hovered?HOVER_COLOR:spec.enabled?LIGHT_COLOR:LIGHT_DISABLED_COLOR;
  const linewidth=selected?1.65:hovered?1.4:1;
  const opacity=spec.enabled||selected||hovered ? .95 : .52;
  const group=new THREE.Group();
  group.position.fromArray(spec.position);
  group.userData.sceneHelperTarget={kind:'light',id:spec.id};
  group.add(makeScreenIcon(color,selected,kind));

  // Match the renderer's light.lookAt(center), including the vertical case.
  const oriented=new THREE.Group();
  oriented.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(group.position,center,oriented.up));
  group.add(oriented);
  const dist=group.position.distanceTo(center);
  const span=Math.max(.0001,Math.min(radius,dist||radius));
  const line=(points,options={})=>makeFatSegments(points,{color,linewidth,opacity,...options});
  const shape=points=>oriented.add(attachPickSegments(line(points),points));
  const guide={linewidth:1,opacity:opacity*.66,dashed:true,dashSize:span*.014,gapSize:span*.013};
  const axis=length=>[new THREE.Vector3(),new THREE.Vector3(0,0,-length)];

  if(kind==='area'){
    const x=spec.width/2,y=spec.height/2;
    const a=new THREE.Vector3(-x,-y,0),b=new THREE.Vector3(x,-y,0);
    const c=new THREE.Vector3(x,y,0),d=new THREE.Vector3(-x,y,0);
    shape([a,b,b,c,c,d,d,a]);
  }else if(kind==='spot'){
    const length=span*.62;
    const angle=THREE.MathUtils.clamp(spec.spotAngle??45,1,175);
    const r=Math.tan(THREE.MathUtils.degToRad(angle/2))*length;
    const ring=radius=>circlePoints(radius,48).map(p=>p.setZ(-length));
    const edges=ring(r);
    for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]]){
      edges.push(new THREE.Vector3(),new THREE.Vector3(x*r,y*r,-length));
    }
    shape(edges);
    const blend=spec.spotBlend??.15;
    if(blend>0&&blend<1)oriented.add(line(ring(length*Math.tan(THREE.MathUtils.degToRad(angle/2)*(1-blend))),guide));
  }
  if(kind!=='point'&&dist>0){
    // Distinguish the aiming axis from the ground construction line. Neither
    // is a hit target: clicking the subject must not pick a distant light.
    const length=kind==='spot'?span*.62:span*.42;
    const tip=axis(length);
    oriented.add(line(tip,{linewidth:1,opacity:opacity*.86}));
    if(length<dist)oriented.add(line([tip[1],axis(dist)[1]],{...guide,color:0x37689e}));
  }
  const dropY=floorY-group.position.y;
  if(Math.abs(dropY)>span*.01){
    group.add(line([new THREE.Vector3(),new THREE.Vector3(0,dropY,0)],{...guide,opacity:opacity*.38}));
  }
  return group;
}

function buildCameraHelper(camData,radius,{id,activeCamera,selected,hovered,aspect=16/9}){
  if(!camData?.eye||!camData?.target)return null;
  const color=selected?SELECTED_COLOR:hovered?HOVER_COLOR:activeCamera?CAMERA_ACTIVE_COLOR:CAMERA_IDLE_COLOR;
  const width=selected?1.7:hovered?1.45:activeCamera?1.25:1;
  const opacity=selected?1:hovered?.98:activeCamera?.94:.72;
  const group=new THREE.Group();
  const eye=new THREE.Vector3(...camData.eye);
  const target=new THREE.Vector3(...camData.target);
  const up=new THREE.Vector3(...(camData.up||[0,1,0])).normalize();
  group.position.copy(eye);
  group.userData.sceneHelperTarget={kind:'camera',id};

  const forward=new THREE.Vector3().subVectors(target,eye);
  if(forward.lengthSq()<1e-10)return null;
  forward.normalize();
  const right=new THREE.Vector3().crossVectors(forward,up);
  if(right.lengthSq()<1e-10)right.set(1,0,0);
  else right.normalize();
  const trueUp=new THREE.Vector3().crossVectors(right,forward).normalize();
  const basis=new THREE.Matrix4().makeBasis(right,trueUp,forward.clone().negate());
  group.quaternion.setFromRotationMatrix(basis);

  // Compact Blender-proportioned camera pyramid (clean, never bloated).
  const len=Math.min(radius*.22,eye.distanceTo(target)*.15);
  const clampedAspect=Math.max(.65,Math.min(2.1,aspect));
  const hh=len*.44;
  const hw=hh*clampedAspect;
  const apex=new THREE.Vector3(0,0,0);
  const tl=new THREE.Vector3(-hw,hh,-len),tr=new THREE.Vector3(hw,hh,-len);
  const br=new THREE.Vector3(hw,-hh,-len),bl=new THREE.Vector3(-hw,-hh,-len);
  const frustum=[apex,tl,apex,tr,apex,br,apex,bl,tl,tr,tr,br,br,bl,bl,tl];
  group.add(attachPickSegments(makeFatSegments(frustum,{color,linewidth:width,opacity}),frustum));

  // Classic Blender top orientation triangle: tightly seated above top edge.
  const triGap=hh*.12,triH=hh*.42,triW=hw*.62;
  const t0=new THREE.Vector3(-triW,hh+triGap,-len);
  const t1=new THREE.Vector3(triW,hh+triGap,-len);
  const t2=new THREE.Vector3(0,hh+triGap+triH,-len);
  const triEdges=[t0,t1,t1,t2,t2,t0];
  group.add(attachPickSegments(makeFatSegments(triEdges,{color,linewidth:width,opacity}),triEdges));
  if(activeCamera){
    const triGeo=new THREE.BufferGeometry().setFromPoints([t0,t1,t2]);
    const triMat=new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,transparent:true,opacity:selected?.95:.85,depthWrite:false});
    const tri=new THREE.Mesh(triGeo,triMat);
    tri.renderOrder=5;
    group.add(tri);
  }

  if(selected||hovered)group.add(makeScreenIcon(color,selected));

  return group;
}

// Frame the helper around its transform pivot, excluding the long guide
// lines to the ground and subject. This also works with overlays hidden.
export function sceneElementFrameBounds({activeElement,lighting,renderCamera,bookmarks},bounds){
  if(!activeElement)return null;
  const empty=bounds?.isEmpty?.()!==false;
  const radius=empty?1:Math.max(bounds.getSize(new THREE.Vector3()).length()*.5,1e-5);
  let position,half=radius*.28;
  if(activeElement.kind==='camera'){
    const camera=activeElement.id==='main'?renderCamera:bookmarks?.find(b=>b.id===activeElement.id)?.camera;
    position=camera?.eye;
  }else if(activeElement.kind==='light'&&lighting?.preset==='custom'){
    const center=empty?new THREE.Vector3():bounds.getCenter(new THREE.Vector3());
    const light=renderSceneLightPlan(lighting,center.toArray(),radius).find(l=>l.id===activeElement.id);
    position=light?.position;
    if(light&&resolvedLightKind(light)==='area')half=Math.max(half,Math.hypot(light.width,light.height)*.5);
  }
  return position?new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...position),new THREE.Vector3().setScalar(2*half)):null;
}

function sameCameraEye(a,b){
  if(!a?.eye||!b?.eye)return false;
  return a.eye.every((v,i)=>Math.abs(v-b.eye[i])<1e-4)&&a.target.every((v,i)=>Math.abs(v-b.target[i])<1e-4);
}

function pointToSegmentDistSq(px,py,ax,ay,bx,by){
  const dx=bx-ax,dy=by-ay,lenSq=dx*dx+dy*dy;
  if(lenSq<1e-9)return (px-ax)**2+(py-ay)**2;
  const t=Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/lenSq));
  const cx=ax+dx*t,cy=ay+dy*t;
  return (px-cx)**2+(py-cy)**2;
}

export function createViewportSceneHelpers(scene){
  const root=new THREE.Group();
  root.name='__arachne_scene_helpers__';
  root.userData.isSceneHelper=true;
  scene.add(root);
  let visible=true,suppressed=false,signature='',lastArgs=null,hoveredElement=null;
  let lineMaterials=[],billboards=[],pickEntries=[],helperPoints=[];
  const resolution=new THREE.Vector2(1280,720);
  const scratchA=new THREE.Vector3(),scratchB=new THREE.Vector3(),scratchCam=new THREE.Vector3();

  function clear(){
    lineMaterials=[];billboards=[];pickEntries=[];helperPoints=[];
    root.traverse(obj=>{
      if(obj.geometry)obj.geometry.dispose();
      if(obj.material){
        if(Array.isArray(obj.material))obj.material.forEach(m=>m.dispose());
        else obj.material.dispose();
      }
    });
    root.clear();
  }

  function rebuild(args){
    const {lighting,renderCamera,bookmarks,activeBookmarkId,activeElement,inCameraView,currentCamera,bounds,aspect=16/9}=args;
    const empty=bounds?.isEmpty?.()!==false;
    const center=empty?new THREE.Vector3():bounds.getCenter(new THREE.Vector3());
    const radius=empty?1:Math.max(bounds.getSize(new THREE.Vector3()).length()*.5,1e-5);
    const floorY=empty?0:bounds.min.y;
    const customLights=lighting?.preset==='custom'&&Array.isArray(lighting.lights)?lighting.lights:[];
    const nextSig=JSON.stringify([
      visible,empty?null:[center.toArray(),radius,floorY],
      lighting?.preset==='custom'?{rotation:lighting.rotation,lightStrength:lighting.lightStrength,lights:customLights}:null,
      renderCamera||null,activeBookmarkId,
      (bookmarks||[]).map(b=>({id:b.id,camera:b.camera})),
      activeElement||null,hoveredElement||null,!!inCameraView,
      inCameraView&&currentCamera?[currentCamera.eye,currentCamera.target]:null,
      Number(aspect.toFixed(3))
    ]);
    if(nextSig===signature)return false;
    signature=nextSig;
    clear();
    root.visible=visible&&!suppressed;
    if(!visible)return true;

    const addHelper=(helper,priority=0)=>{
      if(!helper)return;
      root.add(helper);
      helper.updateWorldMatrix(true,true);
      const target=helper.userData.sceneHelperTarget;
      const pickObjects=[];
      collectPickObjects(helper,pickObjects);
      const origin=helper.position.clone();
      pickEntries.push({target,origin,pickObjects,helper,priority});
      helperPoints.push(origin);
      for(const obj of pickObjects){
        const mat=obj.matrixWorld;
        for(const [a,b] of obj.userData.pickSegments){
          helperPoints.push(a.clone().applyMatrix4(mat),b.clone().applyMatrix4(mat));
        }
      }
    };

    if(customLights.length){
      const planned=renderSceneLightPlan(lighting,center.toArray(),radius);
      for(const spec of planned){
        const selected=activeElement?.kind==='light'&&activeElement.id===spec.id;
        const hovered=hoveredElement?.kind==='light'&&hoveredElement.id===spec.id;
        addHelper(buildLightHelper(spec,center,radius,floorY,{selected,hovered}));
      }
    }

    // Eye and target are enough to hide a helper from its own view, but not
    // to identify a shot. Pinned lighting, depth of field and lens can differ.
    if(renderCamera&&!activeBookmarkId&&!(inCameraView&&sameCameraEye(renderCamera,currentCamera))){
      const selected=activeElement?.kind==='camera'&&activeElement.id==='main';
      const hovered=hoveredElement?.kind==='camera'&&hoveredElement.id==='main';
      addHelper(buildCameraHelper(renderCamera,radius,{id:'main',activeCamera:true,selected,hovered,aspect}),selected?2:1);
    }

    for(const entry of (bookmarks||[])){
      if(!entry?.camera)continue;
      if(inCameraView&&sameCameraEye(entry.camera,currentCamera))continue;
      const isActive=activeBookmarkId===entry.id;
      const selected=activeElement?.kind==='camera'&&(activeElement.id===entry.id||(isActive&&activeElement.id==='main'));
      const hovered=hoveredElement?.kind==='camera'&&hoveredElement.id===entry.id;
      addHelper(buildCameraHelper(entry.camera,radius,{id:entry.id,activeCamera:isActive,selected,hovered,aspect}),selected?2:isActive?1:0);
    }

    root.traverse(obj=>{
      if(obj.userData?.isLine2&&obj.material)lineMaterials.push(obj.material);
      if(obj.userData?.isBillboard)billboards.push(obj);
    });
    for(const mat of lineMaterials)mat.resolution.copy(resolution);
    return true;
  }

  function update(args){
    lastArgs=args;
    return rebuild(args);
  }

  function prepareFrame(camera,width,height){
    if(!visible||suppressed||!camera)return;
    if(width>0&&height>0&&(resolution.x!==width||resolution.y!==height)){
      resolution.set(width,height);
      for(const mat of lineMaterials)mat.resolution.copy(resolution);
    }
    if(!billboards.length||height<=0)return;
    camera.updateWorldMatrix(true,false);
    const px=2/(height*camera.projectionMatrix.elements[5]);
    const rotation=camera.getWorldQuaternion(new THREE.Quaternion());
    for(const node of billboards){
      const parent=node.parent;
      const depth=-scratchA.copy(parent.position).applyMatrix4(camera.matrixWorldInverse).z;
      node.scale.setScalar(px*(camera.isOrthographicCamera?1:Math.max(depth,camera.near)));
      node.quaternion.copy(parent.quaternion).invert().multiply(rotation);
    }
  }

  // Expand viewport near/far planes to encompass all visible light/camera helpers so they never clip.
  function expandDepthRange(camera,forward,near,far){
    if(!visible||suppressed||!helperPoints.length)return null;
    let minD=Infinity,maxD=-Infinity;
    for(const pt of helperPoints){
      const d=scratchA.subVectors(pt,camera.position).dot(forward);
      if(d<minD)minD=d;
      if(d>maxD)maxD=d;
    }
    if(!Number.isFinite(minD)||!Number.isFinite(maxD))return null;
    const span=Math.max(maxD-minD,1);
    let nextNear=near,nextFar=far;
    if(maxD>0){
      nextFar=Math.max(far,maxD+span*.25+1);
      if(camera.isOrthographicCamera){
        nextNear=Math.min(near,minD-span*.25-1);
      }else if(minD>0){
        nextNear=Math.min(near,Math.max(.005,minD*.35));
      }else{
        // A helper crosses near/behind the eye: pull near plane gently closer without hurting depth precision.
        nextNear=Math.min(near,Math.max(.005,nextFar/20000));
      }
    }
    return {near:nextNear,far:nextFar};
  }

  // Screen-space wireframe & center proximity picking (authentic Blender 12px tolerance).
  function pickAtScreen(clientX,clientY,rect,camera){
    if(!visible||suppressed||!pickEntries.length||!camera||!rect.width||!rect.height)return null;
    const px=clientX-rect.left,py=clientY-rect.top;
    const thresholdSq=13*13;
    camera.updateMatrixWorld();
    root.updateMatrixWorld(true);
    const camForward=camera.getWorldDirection(scratchCam);
    let best=null,bestScore=Infinity,bestPriority=0;
    const worldA=new THREE.Vector3(),worldB=new THREE.Vector3(),projB=new THREE.Vector3();

    const projectToPx=(worldPt,out)=>{
      const depth=scratchA.subVectors(worldPt,camera.position).dot(camForward);
      if(!camera.isOrthographicCamera&&depth<=0)return null;
      out.copy(worldPt).project(camera);
      if(out.z<-1||out.z>1)return null;
      return [(out.x+1)*rect.width*.5,(1-out.y)*rect.height*.5,depth];
    };

    for(const entry of pickEntries){
      let minDistSq=Infinity,minDepth=Infinity;
      const originPx=projectToPx(entry.origin,scratchB);
      if(originPx){
        const dSq=(px-originPx[0])**2+(py-originPx[1])**2;
        if(dSq<minDistSq){minDistSq=dSq;minDepth=originPx[2];}
      }
      for(const obj of entry.pickObjects){
        const mat=obj.matrixWorld;
        for(const [a,b] of obj.userData.pickSegments){
          worldA.copy(a).applyMatrix4(mat);
          worldB.copy(b).applyMatrix4(mat);
          const pa=projectToPx(worldA,scratchB);
          if(!pa)continue;
          const pb=projectToPx(worldB,projB);
          if(!pb)continue;
          const dSq=pointToSegmentDistSq(px,py,pa[0],pa[1],pb[0],pb[1]);
          if(dSq<minDistSq){
            minDistSq=dSq;
            minDepth=(pa[2]+pb[2])*.5;
          }
        }
      }
      if(minDistSq<=thresholdSq){
        const score=minDistSq+Math.max(0,minDepth)*.15;
        if(score<bestScore||score===bestScore&&entry.priority>bestPriority){
          bestScore=score;best=entry.target;bestPriority=entry.priority;
        }
      }
    }
    return best;
  }

  function setHovered(next){
    const normalized=next?{kind:next.kind,id:next.id}:null;
    if(JSON.stringify(hoveredElement)===JSON.stringify(normalized))return false;
    hoveredElement=normalized;
    if(lastArgs)return rebuild(lastArgs);
    return false;
  }

  return {
    root,
    update,
    prepareFrame,
    expandBounds(box){
      if(visible&&!suppressed)for(const point of helperPoints)box.expandByPoint(point);
    },
    expandDepthRange,
    pickAtScreen,
    setHovered,
    setVisible(next){visible=!!next;root.visible=visible&&!suppressed;},
    setSuppressed(next){suppressed=!!next;root.visible=visible&&!suppressed;},
    dispose(){clear();scene.remove(root);}
  };
}
