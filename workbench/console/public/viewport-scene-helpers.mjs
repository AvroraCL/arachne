import * as THREE from 'three';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {renderSceneLightPlan,resolvedLightKind} from './render-lighting.mjs';

const SELECTED_COLOR=0xffa028;
const HOVER_COLOR=0xffcb78;
const LIGHT_COLOR=0xdcc174;
const LIGHT_DISABLED_COLOR=0x6b6b6b;
const CAMERA_ACTIVE_COLOR=0xd5dbe3;
const CAMERA_IDLE_COLOR=0x8d97a4;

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

function makeOriginDot(radius,color,selected){
  const group=new THREE.Group();
  const outer=new THREE.Mesh(
    new THREE.CircleGeometry(radius*(selected?1.35:1.05),16),
    new THREE.MeshBasicMaterial({color:0x171717,transparent:true,opacity:.9,side:THREE.DoubleSide,depthWrite:false})
  );
  outer.renderOrder=5;
  const inner=new THREE.Mesh(
    new THREE.CircleGeometry(radius*(selected?.92:.68),16),
    new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,depthWrite:false})
  );
  inner.position.z=.0002;
  inner.renderOrder=6;
  group.add(outer,inner);
  return group;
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
  const width=selected?2.15:hovered?1.95:1.55;
  const opacity=selected?1:hovered?.98:spec.enabled?.9:.48;
  const scale=Math.max(radius*.095,.065);
  const dash=scale*.55,gap=scale*.42;
  const group=new THREE.Group();
  group.position.fromArray(spec.position);
  group.userData.sceneHelperTarget={kind:'light',id:spec.id};

  // Orient local -Z toward scene center for directional light shapes.
  const oriented=new THREE.Group();
  const dir=new THREE.Vector3().subVectors(center,group.position);
  const dist=Math.max(dir.length(),scale);
  if(dir.lengthSq()>1e-10){
    oriented.lookAt(center.clone().sub(group.position));
    oriented.rotateY(Math.PI);
  }
  group.add(oriented);

  // Billboarded Blender light emblem (faces the viewport camera every frame).
  const billboard=new THREE.Group();
  billboard.userData.isBillboard=true;
  group.add(billboard);

  const dotColor=selected?SELECTED_COLOR:hovered?HOVER_COLOR:spec.enabled?new THREE.Color(spec.color||'#fff6dc').lerp(new THREE.Color(LIGHT_COLOR),.35).getHex():LIGHT_DISABLED_COLOR;
  billboard.add(makeOriginDot(scale*.24,dotColor,selected));

  const innerRingR=scale*.54;
  const outerRingR=scale*.88;
  const innerCircle=circlePoints(innerRingR,28,'xy');
  const outerCircle=circlePoints(outerRingR,32,'xy');

  if(kind==='point'){
    const softR=Math.max(outerRingR*1.12,Math.min(radius*.45,(spec.width||.2)*.5));
    billboard.add(attachPickSegments(makeFatSegments(innerCircle,{color,linewidth:width,opacity}),innerCircle));
    billboard.add(attachPickSegments(makeFatSegments(circlePoints(softR,36,'xy'),{color,linewidth:Math.max(1.25,width-.2),opacity:opacity*.85,dashed:true,dashSize:dash,gapSize:gap}),circlePoints(softR,16,'xy')));
  }else if(kind==='sun'){
    billboard.add(attachPickSegments(makeFatSegments(innerCircle,{color,linewidth:width,opacity}),innerCircle));
    billboard.add(makeFatSegments(outerCircle,{color,linewidth:Math.max(1.25,width-.25),opacity:opacity*.75,dashed:true,dashSize:dash*.75,gapSize:gap*.75}));
    const rays=[];
    for(let i=0;i<8;i++){
      const a=i/8*Math.PI*2,c=Math.cos(a),s=Math.sin(a);
      rays.push(new THREE.Vector3(c*outerRingR*1.12,s*outerRingR*1.12,0),new THREE.Vector3(c*outerRingR*1.68,s*outerRingR*1.68,0));
    }
    billboard.add(attachPickSegments(makeFatSegments(rays,{color,linewidth:width,opacity}),rays));
    const beam=[new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-Math.min(dist*.82,radius*2.0))];
    oriented.add(attachPickSegments(makeFatSegments(beam,{color,linewidth:Math.max(1.3,width-.25),opacity:opacity*.82,dashed:true,dashSize:dash*1.4,gapSize:gap*1.1}),beam));
  }else if(kind==='spot'){
    billboard.add(attachPickSegments(makeFatSegments(innerCircle,{color,linewidth:width,opacity}),innerCircle));
    billboard.add(makeFatSegments(outerCircle,{color,linewidth:Math.max(1.2,width-.3),opacity:opacity*.7,dashed:true,dashSize:dash*.7,gapSize:gap*.7}));
    const angleDeg=spec.spotAngle??45;
    const blend=Math.max(0,Math.min(1,spec.spotBlend??.15));
    const coneLen=Math.min(dist*.62,Math.max(scale*4.2,radius*.82));
    const halfRad=THREE.MathUtils.degToRad(Math.max(2,Math.min(85,angleDeg/2)));
    const baseR=Math.tan(halfRad)*coneLen;
    const conePts=[];
    for(const [sx,sy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      conePts.push(new THREE.Vector3(0,0,0),new THREE.Vector3(sx*baseR,sy*baseR,-coneLen));
    }
    const baseCircle=circlePoints(baseR,40,'xy').map(p=>p.clone().setZ(-coneLen));
    conePts.push(...baseCircle);
    oriented.add(attachPickSegments(makeFatSegments(conePts,{color,linewidth:width,opacity}),conePts));
    if(blend>.02&&blend<.98){
      const innerR=baseR*(1-blend);
      const innerPts=circlePoints(innerR,32,'xy').map(p=>p.clone().setZ(-coneLen));
      oriented.add(makeFatSegments(innerPts,{color,linewidth:Math.max(1.2,width-.4),opacity:opacity*.55,dashed:true,dashSize:dash,gapSize:gap}));
    }
    const axisPts=[new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-coneLen)];
    oriented.add(makeFatSegments(axisPts,{color,linewidth:Math.max(1.2,width-.4),opacity:opacity*.58,dashed:true,dashSize:dash*1.2,gapSize:gap}));
    if(selected||hovered){
      const coneGeo=new THREE.ConeGeometry(baseR,coneLen,32,1,true);
      coneGeo.translate(0,-coneLen/2,0);
      coneGeo.rotateX(Math.PI/2);
      const coneMesh=new THREE.Mesh(coneGeo,new THREE.MeshBasicMaterial({
        color,transparent:true,opacity:selected?.085:.045,side:THREE.DoubleSide,depthWrite:false
      }));
      coneMesh.renderOrder=3;
      oriented.add(coneMesh);
    }
  }else{
    // Blender Area Light: crisp rectangle + dashed normal ray + optional subtle fill on selection.
    const hw=Math.max(scale*.75,(spec.width||scale*3)*.5);
    const hh=Math.max(scale*.75,(spec.height||scale*3)*.5);
    const c=[
      new THREE.Vector3(-hw,-hh,0),new THREE.Vector3(hw,-hh,0),
      new THREE.Vector3(hw,hh,0),new THREE.Vector3(-hw,hh,0)
    ];
    const rectPts=[c[0],c[1],c[1],c[2],c[2],c[3],c[3],c[0]];
    oriented.add(attachPickSegments(makeFatSegments(rectPts,{color,linewidth:width,opacity}),rectPts));
    const normalLen=Math.min(dist*.46,Math.max(scale*3.2,radius*.58));
    const normalPts=[new THREE.Vector3(0,0,0),new THREE.Vector3(0,0,-normalLen)];
    oriented.add(attachPickSegments(makeFatSegments(normalPts,{color,linewidth:Math.max(1.3,width-.25),opacity:opacity*.8,dashed:true,dashSize:dash*1.2,gapSize:gap}),normalPts));
    if(selected||hovered){
      const quad=new THREE.Mesh(
        new THREE.PlaneGeometry(hw*2,hh*2),
        new THREE.MeshBasicMaterial({color,transparent:true,opacity:selected?.09:.05,side:THREE.DoubleSide,depthWrite:false})
      );
      quad.renderOrder=3;
      oriented.add(quad);
    }
  }

  // Blender vertical dashed drop line to floor plane with crisp ground anchor cross.
  const dropY=floorY-group.position.y;
  if(Math.abs(dropY)>scale*.35){
    const dropPts=[new THREE.Vector3(0,0,0),new THREE.Vector3(0,dropY,0)];
    group.add(makeFatSegments(dropPts,{color,linewidth:1.2,opacity:opacity*.45,dashed:true,dashSize:dash*1.25,gapSize:gap*1.1}));
    const tick=scale*.34;
    const crossPts=[
      new THREE.Vector3(-tick,dropY,0),new THREE.Vector3(tick,dropY,0),
      new THREE.Vector3(0,dropY,-tick),new THREE.Vector3(0,dropY,tick)
    ];
    group.add(makeFatSegments(crossPts,{color,linewidth:1.25,opacity:opacity*.55}));
  }

  return group;
}

function buildCameraHelper(camData,radius,{id,activeCamera,selected,hovered,aspect=16/9}){
  if(!camData?.eye||!camData?.target)return null;
  const color=selected?SELECTED_COLOR:hovered?HOVER_COLOR:activeCamera?CAMERA_ACTIVE_COLOR:CAMERA_IDLE_COLOR;
  const width=selected?2.15:hovered?1.95:activeCamera?1.7:1.45;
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
  const len=Math.max(radius*.22,.13);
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

  // Blender origin dot at camera apex (billboarded).
  const dotGroup=new THREE.Group();
  dotGroup.userData.isBillboard=true;
  dotGroup.add(makeOriginDot(len*.085,selected?SELECTED_COLOR:color,selected));
  group.add(dotGroup);

  return group;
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
    const {lighting,renderCamera,bookmarks,activeElement,inCameraView,currentCamera,bounds,aspect=16/9}=args;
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
      activeElement||null,hoveredElement||null,!!inCameraView,
      inCameraView&&currentCamera?currentCamera.eye:null,
      Number(aspect.toFixed(3))
    ]);
    if(nextSig===signature)return false;
    signature=nextSig;
    clear();
    root.visible=visible&&!suppressed;
    if(!visible)return true;

    const addHelper=helper=>{
      if(!helper)return;
      root.add(helper);
      helper.updateWorldMatrix(true,true);
      const target=helper.userData.sceneHelperTarget;
      const pickObjects=[];
      collectPickObjects(helper,pickObjects);
      const origin=helper.position.clone();
      pickEntries.push({target,origin,pickObjects,helper});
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

    let activeBookmark=null;
    for(const entry of (bookmarks||[])){
      if(entry?.camera&&renderCamera&&sameCameraEye(entry.camera,renderCamera)){activeBookmark=entry;break;}
    }

    if(renderCamera&&!activeBookmark&&!(inCameraView&&sameCameraEye(renderCamera,currentCamera))){
      const selected=activeElement?.kind==='camera'&&activeElement.id==='main';
      const hovered=hoveredElement?.kind==='camera'&&hoveredElement.id==='main';
      addHelper(buildCameraHelper(renderCamera,radius,{id:'main',activeCamera:true,selected,hovered,aspect}));
    }

    for(const entry of (bookmarks||[])){
      if(!entry?.camera)continue;
      if(inCameraView&&sameCameraEye(entry.camera,currentCamera))continue;
      const isActive=activeBookmark?.id===entry.id;
      const selected=activeElement?.kind==='camera'&&(activeElement.id===entry.id||(isActive&&activeElement.id==='main'));
      const hovered=hoveredElement?.kind==='camera'&&hoveredElement.id===entry.id;
      addHelper(buildCameraHelper(entry.camera,radius,{id:entry.id,activeCamera:isActive,selected,hovered,aspect}));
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
    for(const node of billboards){
      node.quaternion.copy(camera.quaternion);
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
    let best=null,bestScore=Infinity;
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
        if(score<bestScore){bestScore=score;best=entry.target;}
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
    expandDepthRange,
    pickAtScreen,
    setHovered,
    setVisible(next){visible=!!next;root.visible=visible&&!suppressed;},
    setSuppressed(next){suppressed=!!next;root.visible=visible&&!suppressed;},
    dispose(){clear();scene.remove(root);}
  };
}
