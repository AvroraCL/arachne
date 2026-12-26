import * as T from 'three';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {animationFrames} from './paint-delivery-options.mjs';
import {moveJoint} from './character-rig.mjs';
import {drawPose,rigOffsets} from './animation-view.mjs';

function target(root,name){
  if(name==='*')return root;
  let found;
  root.traverse(n=>{
    const o=n.userData.original||n;
    if((n.userData.modelingId!=null||o.userData.modelingObject!=null)&&(o.userData.modelingLabel||n.name)===name)found=n;
  });
  return found;
}
function origin(node,root,bounds){
  if(node===root)return bounds.getCenter(new T.Vector3());
  return node.getWorldPosition(new T.Vector3());
}
export function aimPoint(root,bounds,pose,name){
  const obj=target(root,name);
  if(!obj)return null;
  if(name==='*'){
    // Whole-model rotation and scale pivot around the unposed bounds center.
    const center=origin(root,root,bounds);
    const v=pose.find(p=>p.kind==='object'&&p.target==='*')?.values;
    return v?center.add(new T.Vector3(v[0],v[2],-v[1])):center;
  }
  return drawPose(root,new Map(),bounds,pose,()=>origin(obj,root,bounds));
}

// Wire octahedra in joint space. Reuse the buffer when scrubbing.
function hiddenBone(clip,bone){
  return clip.armatures?.find(a=>a.id===bone.armature)?.collections?.some(c=>c.id===bone.collection&&c.hidden);
}

// The renderer is Y-up. Rest poses and FK channels are stored Z-up.
export function poseBasis(bone,pose){
  const m=pose.find(p=>p.target===bone.parent&&p.kind==='bone')?.matrix;
  const parent=new T.Matrix4().makeRotationX(-Math.PI/2);
  if(m)parent.multiply(new T.Matrix4().set(...m.flat(),0,0,0,1));
  const center=new T.Vector3(...bone.head).applyMatrix4(parent);
  if(bone.local){
    const y=new T.Vector3(...bone.tail).sub(new T.Vector3(...bone.head)).normalize();
    const x=y.clone().cross(Math.abs(y.z)>.999?new T.Vector3(0,1,0):new T.Vector3(0,0,1)).normalize();
    x.applyAxisAngle(y,(bone.roll||0)*Math.PI/180);
    parent.multiply(new T.Matrix4().makeBasis(x,y,x.clone().cross(y)));
  }
  return {center,base:new T.Quaternion().setFromRotationMatrix(parent)};
}

export function rigGuide(){
  const lines=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true,depthTest:false,depthWrite:false,transparent:true}));
  lines.frustumCulled=false;lines.renderOrder=998;
  const segments=[];
  const dots=new T.Points(new T.BufferGeometry(),new T.PointsMaterial({color:0xffbd62,size:10,sizeAttenuation:false,depthTest:false,depthWrite:false}));
  const ends=new T.BufferAttribute(new Float32Array(6),3);
  dots.geometry.setAttribute('position',ends);dots.frustumCulled=false;dots.renderOrder=999;lines.add(dots);
  function draw({clip,current,pose,joints,editRest,offsetFor}){
    dots.visible=false;
    segments.length=0;
    // Grow the guide on demand. A higher project limit should not make a small rig heavier.
    const bones=clip.bones??[];
    const required=Math.max(1,bones.length)*24;
    if((lines.geometry.attributes.position?.count??0)<required){
      lines.geometry.dispose();
      lines.geometry=new T.BufferGeometry();
      const count=T.MathUtils.ceilPowerOfTwo(required);
      for(const name of ['position','color'])
        lines.geometry.setAttribute(name,new T.BufferAttribute(new Float32Array(count*3),3));
    }
    const geo=lines.geometry,{position:positions,color:colors}=geo.attributes;
    const matrices=new Map(pose.filter(p=>p.matrix).map(p=>[p.target,new T.Matrix4().set(...p.matrix.flat(),0,0,0,1)]));
    let index=0;
    for(const b of bones){
      if(hiddenBone(clip,b))continue;
      const matrix=editRest?new T.Matrix4():matrices.get(b.id);
      if(!matrix)continue;
      const point=v=>new T.Vector3(...v).applyMatrix4(matrix);
      const head=point(b.head),tail=point(b.tail),center=head.clone().lerp(tail,.24);
      const axis=tail.clone().sub(head),radius=axis.length()*.105;
      const side=new T.Vector3().crossVectors(axis,Math.abs(axis.z)<.9*axis.length()?new T.Vector3(0,0,1):new T.Vector3(0,1,0)).setLength(radius);
      const up=new T.Vector3().crossVectors(axis,side).setLength(radius);
      const ring=[side,up,side.clone().negate(),up.clone().negate()].map(p=>p.add(center));
      const color=new T.Color(b.id===current.target?0xffb04a:joints?.has(b.id)?0xffda8c:0x9dbde4);
      const offset=offsetFor(b.object);
      for(const p of [head,tail,...ring])p.set(p.x,p.z,-p.y).applyMatrix4(offset);
      segments.push([b.id,head,tail]);
      if(editRest&&current.target===b.id){
        dots.visible=true;ends.setXYZ(0,head.x,head.y,head.z);ends.setXYZ(1,tail.x,tail.y,tail.z);ends.needsUpdate=true;
      }
      ring.forEach((v,i)=>{
        for(const p of [head,v,tail,v,v,ring[(i+1)%4]]){
          positions.setXYZ(index,p.x,p.y,p.z);colors.setXYZ(index++,color.r,color.g,color.b);
        }
      });
    }
    geo.setDrawRange(0,index);positions.needsUpdate=colors.needsUpdate=true;
  }
  function pick(e,camera,canvas){
    const r=canvas.getBoundingClientRect();
    const project=p=>{
      const v=p.clone().project(camera);
      return new T.Vector3((v.x+1)*r.width/2,(1-v.y)*r.height/2,v.z);
    };
    let best=10,id;
    for(const [key,a,b] of segments){
      const u=project(a),v=project(b);
      if(Math.abs(u.z)>1||Math.abs(v.z)>1)continue;
      const dx=v.x-u.x,dy=v.y-u.y,x=e.clientX-r.left-u.x,y=e.clientY-r.top-u.y;
      const f=T.MathUtils.clamp((x*dx+y*dy)/(dx*dx+dy*dy||1),0,1);
      const d=Math.hypot(x-f*dx,y-f*dy);
      if(d<best){best=d;id=key;}
    }
    return id;
  }
  return {lines,draw,pick,dispose(){dots.geometry.dispose();dots.material.dispose();lines.geometry.dispose();lines.material.dispose();}};
}

// Both FK (ZYX) and object (YZX) controls store the middle Euler axis in
// channel 4. Choose the equivalent representation nearest the previous drag
// sample so a small turn does not introduce a full spin in the timeline.
function nearbyRotation(angles,previous){
  const near=(x,i)=>x+360*Math.round((previous[i]-x)/360);
  const a=angles.map(near);
  const b=[a[0]+180,180-a[1],a[2]+180].map(near);
  const dist=t=>Math.hypot(...t.map((x,i)=>x-previous[i]));
  return dist(a)<=dist(b)?a:b;
}

export function motionTools({scene,canvas,getCamera,navigate,request}){
  const group=new T.Group(),pivot=new T.Object3D();
  // Keep control values in rig space. TransformControls converts world
  // dragging through the animated parent, including rotation and scale.
  const attachment=new T.Group(),overlays=new T.Group();
  attachment.matrixAutoUpdate=false;attachment.add(pivot);
  group.userData.modelingDecorations=true;group.add(attachment,overlays);scene.add(group);
  const controls=new TransformControls(getCamera(),canvas);
  controls.setSize(.78);controls.attach(pivot);group.add(controls.getHelper());
  const line=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xffb653,depthTest:false}));
  const rig=rigGuide();
  line.renderOrder=999;overlays.add(line,rig.lines);
  let basis,spec,center,prior,rotation,object,oldClip,oldRoot,oldTarget;
  // Pick on the stage before the viewport's capture-phase box selection.
  const stage=canvas.closest('.editor-viewport-stage')||canvas;
  let drag,showOverlays=true;
  const life=new AbortController();
  function endpoint(e){
    const b=spec.clip.bones?.find(b=>b.id===spec.current.target);
    if(!b||hiddenBone(spec.clip,b))return;
    const rect=canvas.getBoundingClientRect(),camera=getCamera(),offset=spec.offsetFor(b.object);
    for(const end of ['tail','head']){
      const [x,y,z]=b[end],p=new T.Vector3(x,z,-y).applyMatrix4(offset).project(camera);
      const dx=e.clientX-rect.left-(1+p.x)*rect.width/2,dy=e.clientY-rect.top-(1-p.y)*rect.height/2;
      if(Math.hypot(dx,dy)>11||Math.abs(p.z)>1)continue;
      drag={id:e.pointerId,base:spec,b,end,rect,camera,dx,dy,z:p.z,inverse:offset.clone().invert()};
      canvas.setPointerCapture(e.pointerId);canvas.focus({preventScroll:true});return true;
    }
  }
  function endDrag(commit){
    if(!drag)return;
    const {id,base,bones}=drag;drag=null;
    if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
    if(commit&&bones&&spec?.clip===base.clip)base.saveBones(bones);
    if(spec?.offsetFor)rig.draw(spec);
    request();
  }
  const listen={capture:true,signal:life.signal};
  for(const type of ['pointermove','pointerup','lostpointercapture','pointercancel'])stage.addEventListener(type,e=>{
    if(!drag||drag.id!==e.pointerId)return;
    e.stopImmediatePropagation();e.preventDefault();
    if(type!=='pointermove'){endDrag(type==='pointerup');return;}
    const {base,b,end,camera,z,rect,dx,dy}=drag;
    const p=new T.Vector3(2*(e.clientX-dx-rect.left)/rect.width-1,1-2*(e.clientY-dy-rect.top)/rect.height,z).unproject(camera);
    p.applyMatrix4(drag.inverse);
    const bones=moveJoint(base.clip.bones,b.id,end,[p.x,-p.z,p.y]);
    if(bones.some(b=>b.head.every((v,j)=>Math.abs(b.tail[j]-v)<1e-8)))return;
    drag.bones=bones;
    rig.draw({...base,clip:{...base.clip,bones}});request();
  },listen);
  window.addEventListener('keydown',e=>{if(drag&&e.key==='Escape'){endDrag(false);e.preventDefault();}},listen);
  const pick=e=>{
    if(e.target!==canvas||!spec||!group.visible||!overlays.visible||!rig.lines.visible||controls.axis||e.button!==0||e.altKey)return;
    if(spec.editRest&&endpoint(e)){e.stopImmediatePropagation();e.preventDefault();return;}
    const id=rig.pick(e,getCamera(),canvas);
    if(id){e.stopImmediatePropagation();e.preventDefault();spec.pickBone(id,e.shiftKey);}
  };
  stage.addEventListener('pointerdown',pick,true);
  const update=done=>{
    if(!spec||!prior)return;
    const p=pivot.position.clone().sub(center),r=pivot.rotation,s=pivot.scale,k=180/Math.PI;
    let v=[p.x,-p.z,p.y,r.x*k,-r.z*k,r.y*k,s.x,s.z,s.y];
    if(basis){
      const inverse=basis.clone().invert();
      const angles=new T.Euler().setFromQuaternion(inverse.clone().multiply(pivot.quaternion),'ZYX');
      v=[...p.applyQuaternion(inverse).toArray(),angles.x*k,angles.y*k,angles.z*k];
    }
    if(spec.tool==='rotate'){
      rotation=nearbyRotation(v.slice(3,6),rotation);
      v.splice(3,3,...rotation);
    }
    const i={translate:0,rotate:3,scale:6}[spec.tool];
    const next=prior.slice(),indices=[];
    for(let j=i;j<i+3;j++){
      const x=j>=6?Math.max(.0001,v[j]):v[j];
      if(Math.abs(x-prior[j])>1e-7){next[j]=x;indices.push(j);}
    }
    spec.update(next,indices,done);
  };
  controls.addEventListener('dragging-changed',e=>{
    navigate(!e.value);
    if(e.value){prior=spec?.values.slice();rotation=prior?.slice(3,6);}
    else{update(true);prior=null;}
  });
  controls.addEventListener('objectChange',()=>update(false));
  controls.addEventListener('change',request);
  return {
    busy:()=>controls.enabled&&(controls.dragging||!!controls.axis),
    setOverlays(visible){
      showOverlays=visible;
      overlays.visible=visible||!!spec?.editRest;
    },
    sync(next,root,bounds){
      if(controls.dragging){
        // Keep the original drag basis while its draft is displayed. A seek,
        // new selection or revision must not receive the final auto-key.
        if(next&&next.current===spec.current&&next.frame===spec.frame&&next.clip===spec.clip&&
          next.tool===spec.tool&&next.editRest===spec.editRest)return;
        prior=null;controls.dragging=false;controls.axis=null;
      }
      if(drag&&(!next?.editRest||next.clip!==drag.base.clip))endDrag(false);
      spec=next;basis=null;
      // Rest editing needs the orange handles even in a clean preview.
      overlays.visible=showOverlays||!!next?.editRest;
      const {current,clip,values,tool,trail}=spec||{};
      const isObject=current?.kind==='object';
      const isJoint=current?.kind==='bone'||current?.kind==='ik';
      const show=!!root&&!!(isJoint||isObject&&tool||trail&&(isObject||current?.kind==='camera'));
      group.visible=show;
      controls.enabled=false;controls.getHelper().visible=false;
      if(!show){controls.axis=null;return;}
      rig.lines.visible=isJoint;
      attachment.matrix.identity();
      attachment.matrixWorldNeedsUpdate=true;
      if(isJoint){
        spec={...next,offsetFor:rigOffsets(root,bounds,next.pose)};
        line.visible=false;oldClip=null;rig.draw(spec);
        const bone=clip.bones?.find(b=>b.id===current.target);
        if(bone)attachment.matrix.copy(spec.offsetFor(bone.object));
        if(current.kind==='bone'&&!spec.editRest&&bone&&!hiddenBone(clip,bone)&&['translate','rotate'].includes(tool)){
          const frame=poseBasis(bone,spec.pose),d=Math.PI/180;
          basis=frame.base;center=frame.center;
          pivot.position.fromArray(values).applyQuaternion(basis).add(center);
          pivot.quaternion.copy(basis).multiply(new T.Quaternion().setFromEuler(new T.Euler(values[3]*d,values[4]*d,values[5]*d,'ZYX')));
          pivot.scale.setScalar(1);
          controls.camera=getCamera();controls.setMode(tool);controls.setSpace('local');
          controls.enabled=true;controls.getHelper().visible=true;
        }else if(current.kind==='ik'&&tool==='translate'){
          controls.camera=getCamera();controls.setMode('translate');controls.setSpace('world');
          center=new T.Vector3();pivot.position.set(values[0],values[2],-values[1]);
          pivot.rotation.set(0,0,0);pivot.scale.setScalar(1);
          controls.enabled=true;controls.getHelper().visible=true;
        }else controls.axis=null;
        return;
      }
      const id=current.kind+'|'+current.target;
      const refresh=oldTarget!==id||oldRoot!==root||oldClip!==clip;
      if(refresh)object=isObject?target(root,current.target):null;
      if(object&&tool){
        controls.camera=getCamera();controls.setMode(tool);controls.setSpace(tool==='translate'?'world':'local');
        center=origin(object,root,bounds);
        if(object!==root&&next.pose.some(t=>t.kind==='object'&&t.target!==current.target)){
          // The pivot already holds its own relative channels. Inherit only
          // the posed ancestors, including an explicit animation parent.
          const inherited=next.pose.map(t=>t.kind==='object'&&t.target===current.target?
            {...t,values:[0,0,0,0,0,0,1,1,1]}:t);
          attachment.matrix.copy(rigOffsets(root,bounds,inherited)(current.target));
        }
        const v=values,d=Math.PI/180;
        pivot.position.copy(center).add(new T.Vector3(v[0],v[2],-v[1]));
        pivot.rotation.set(v[3]*d,v[5]*d,-v[4]*d,'YZX');
        pivot.scale.set(v[6],v[8],v[7]);
        controls.enabled=true;controls.getHelper().visible=true;
      }
      line.visible=trail;
      if(!trail){oldClip=null;return;}
      if(!refresh)return;
      oldTarget=id;oldRoot=root;oldClip=clip;
      const count=Math.min(96,clip.end-clip.start+1),points=[];
      const frames=animationFrames(clip,clip.start,count,(clip.end-clip.start)/Math.max(1,count-1));
      for(const pose of frames){
        const t=pose.find(o=>o.kind===current.kind&&o.target===current.target);
        if(!t)continue;
        if(isObject&&object){
          const p=origin(object,root,bounds);
          if(t.parent||pose.some(o=>o.kind==='object'&&o.target==='*'&&object!==root))
            points.push(drawPose(root,new Map(),bounds,pose,()=>origin(object,root,bounds)));
          else points.push(p.add(new T.Vector3(t.values[0],t.values[2],-t.values[1])));
        }else if(!isObject)points.push(new T.Vector3().fromArray(t.values));
      }
      line.geometry.dispose();line.geometry=new T.BufferGeometry().setFromPoints(points);
      line.visible=points.length>1;
    },
    dispose(){
      life.abort();endDrag(false);stage.removeEventListener('pointerdown',pick,true);
      navigate(true);rig.dispose();controls.dispose();group.removeFromParent();
      line.geometry.dispose();line.material.dispose();
    }
  };
}
