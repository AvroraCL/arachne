import * as T from 'three';
import {markSkinned,poseShading} from './mesh-shading.mjs';
import {applySkinPose,skinBrushLinks,skinBrushInfluences} from './uv-selection-geometry.mjs';
import {rebuildModelGeometry} from './model-edit-steps.mjs';
import {editSkin,skinOf} from './skin-weights.mjs';
import {brushRing} from './character-sculpt.mjs';

// Bind coordinates use the same Z-up space as the object animation tracks.
const axes=new T.Matrix4().makeRotationX(Math.PI/2);
const inverse=axes.clone().invert();
export const zup=p=>[p.x,-p.z,p.y];
const cached=new WeakMap();
export function owner(mesh){
  for(let n=mesh;n;n=n.parent){
    const o=n.userData.original||n;
    if(n.userData.modelingId!=null||o.userData.modelingObject!=null)return o.userData.modelingLabel||n.name;
  }
}
export function bindMeshes(root,target){
  const meshes=[];
  root.updateMatrixWorld(true);
  root.traverse(n=>{if(n.isMesh&&n.geometry.attributes.position&&owner(n)===target)meshes.push(n);});
  if(!meshes.length)throw Error('找不到绑定网格，请重新选择物体');
  return meshes;
}
export function bindingBounds(root,target){
  const bounds=new T.Box3(),p=new T.Vector3();
  for(const mesh of bindMeshes(root,target)){
    const a=mesh.geometry.attributes.position;
    for(let i=0;i<a.count;i++)bounds.expandByPoint(p.fromBufferAttribute(a,i).applyMatrix4(mesh.matrixWorld).applyMatrix4(axes));
  }
  const head=bounds.getCenter(p).toArray(),size=bounds.getSize(p).toArray();
  const i=size.indexOf(Math.max(...size)),tail=head.slice();
  head[i]-=Math.max(.001,size[i]*.5);tail[i]+=Math.max(.001,size[i]*.5);
  return {head,tail};
}
export function attachBindings(pose,clip){
  if(!clip?.bones?.length&&!clip?.shapes?.length)return pose;
  const bones=new Map(clip.bones?.map(b=>[b.id,b])),shapes=new Map(clip.shapes?.map(s=>[s.id,s]));
  return pose.map(p=>{
    const binding=(p.kind==='bone'?bones:p.kind==='shape'?shapes:null)?.get(p.target);
    if(!binding)return p;
    return Object.defineProperty({...p},'binding',{value:binding});
  });
}
// Compare the actual numbers instead of serializing every bone each redraw.
// CPU and GPU keep independent output revisions (pause may follow a GPU pose).
function updatePalette(skin,items,world){
  const {basis,local,transform,previous,matrices,values}=skin;
  const moved=!skin.revision||!basis.equals(world);
  let changed=moved;
  if(moved)basis.copy(world);
  for(let j=0;j<skin.bones.length;j++){
    const {index,end}=skin.bones[j],p=items[index],weight=p.binding.weight??0;
    let dirty=moved||weight!==matrices[18*j+16];
    for(let k=0;k<12;k++){
      const value=p.matrix[k>>2][k%4];
      if(previous[12*j+k]!==value){previous[12*j+k]=value;dirty=true;}
    }
    if(!dirty)continue;
    const [a,b,c]=p.matrix;
    transform.set(a[0],a[1],a[2],a[3],b[0],b[1],b[2],b[3],c[0],c[1],c[2],c[3],0,0,0,1);
    local.copy(world).invert().multiply(inverse).multiply(transform).multiply(axes).multiply(world).toArray(matrices,j*18);
    matrices[j*18+16]=weight;
    matrices[j*18+17]=end;
    changed=true;
  }
  for(let j=0;j<skin.shapes.length;j++){
    const value=items[skin.shapes[j]].values[0];
    if(values[j]!==value){values[j]=value;changed=true;}
  }
  if(changed)skin.revision++;
}
// Build a compact table once per binding. Preserve the order of both bone
// and shape tracks, including explicit zeroes on bones with a default weight.
function compileSkin(items,offset,count,indices){
  // A split mesh shares the binding dictionaries across its primitives.
  // Enumerate their own keys once for this traversal, never across edits.
  function keys(data){
    if(!data)return [];
    const rows=indices.rows??=new Map();
    const found=rows.get(data);
    if(found)return found;
    const keys=Object.keys(data);
    if(keys.length&&keys.length<=indices.remaining){
      rows.set(data,keys);
      indices.remaining-=keys.length;
    }
    return keys;
  }
  const bones=[],shapes=[],weights=[],deltas=[];
  for(const [index,{kind,binding:b,matrix}] of items.entries()){
    if(kind==='bone'&&matrix){
      const start=weights.length;
      for(const k of keys(b.weights)){
        const i=Number(k)-offset;
        if(i<0||i>=count||!Number.isInteger(i))continue;
        const w=b.weights[k];
        if(w==null||(!w&&!b.weight))continue;
        weights.push(i,w);
      }
      if(weights.length>start||b.weight)bones.push({index,end:weights.length/2});
    }else if(kind==='shape'){
      const start=deltas.length;
      for(const k of keys(b.deltas)){
        const i=Number(k)-offset;
        if(i<0||i>=count||!Number.isInteger(i))continue;
        const d=b.deltas[k];
        if(!d)continue;
        deltas.push(i,shapes.length,d[0],d[1],d[2]);
      }
      if(deltas.length>start)shapes.push(index);
    }
  }
  return {offset,count,bones,shapes,refs:items.map(p=>p.binding),active:items.map(p=>!!p.matrix),
    revision:0,basis:new T.Matrix4(),local:new T.Matrix4(),transform:new T.Matrix4(),previous:new Float64Array(bones.length*12),
    matrices:new Float64Array(bones.length*18),weights:Float64Array.from(weights),
    values:new Float64Array(shapes.length),deltas:Float64Array.from(deltas)};
}
function deform(mesh,offset,items,settings,gpu,indices){
  const needNormals=!settings;
  const base=mesh.geometry,position=base.attributes.position;
  let slot=cached.get(mesh);
  const attributes=Object.values(base.attributes);
  if(slot?.base!==base||slot.index!==base.index||slot.indexVersion!==base.index?.version||
      slot.attributes.length!==attributes.length||attributes.some((a,i)=>a!==slot.attributes[i]||
        (a.data?.version??a.version)!==slot.versions[i])){
    if(slot)slot.base.removeEventListener('dispose',slot.dispose);
    slot?.geometry.dispose();
    const geometry=base.clone();
    markSkinned(geometry);
    // A closure here also retains the first skin after rebinding this mesh.
    slot={base,geometry,attributes,index:base.index,indexVersion:base.index?.version,
      versions:attributes.map(a=>a.data?.version??a.version),dispose:geometry.dispose.bind(geometry)};
    cached.set(mesh,slot);
    base.addEventListener('dispose',slot.dispose);
  }
  const {geometry}=slot;
  let skin=slot.skin;
  if(!skin||skin.offset!==offset||skin.count!==position.count||skin.refs.length!==items.length||
      items.some((p,i)=>p.binding!==skin.refs[i]||!!p.matrix!==skin.active[i])){
    skin=slot.skin=compileSkin(items,offset,position.count,indices);
  }
  updatePalette(skin,items,mesh.matrixWorld);
  const preview=gpu?.deform(mesh,skin,settings);
  if(preview)return preview;
  if(skin.cpuRevision===skin.revision){
    if(needNormals&&!skin.hasNormals){
      rebuildModelGeometry(geometry,{normals:true,bounds:false});
      skin.hasNormals=true;
    }
    return geometry;
  }
  applySkinPose(position,geometry.attributes.position,skin);
  rebuildModelGeometry(geometry,{normals:needNormals});
  skin.hasNormals=needNormals;
  skin.cpuRevision=skin.revision;
  return geometry;
}
export function withSkin(root,pose,draw,shading,gpu){
  if(!root||!pose?.some(p=>p.binding)){gpu?.finish();return draw();}
  const byName=new Map(),offsets=new Map(),saved=[];
  // Bound temporary key storage for large rigs. Overflow is still evaluated.
  const indices={remaining:256*1024};
  for(const p of pose)if(p.binding){
    const name=p.binding.object;
    if(!byName.has(name))byName.set(name,[]);
    byName.get(name).push(p);
    for(const [target,binding] of Object.entries(p.binding.bindings||{})){
      if(!byName.has(target))byName.set(target,[]);
      byName.get(target).push({...p,binding});
    }
  }
  root.updateMatrixWorld(true);
  try{
    root.traverse(mesh=>{
      if(!mesh.isMesh)return;
      const name=owner(mesh),items=byName.get(name);
      if(!items)return;
      const offset=offsets.get(name)||0;
      offsets.set(name,offset+mesh.geometry.attributes.position.count);
      if(!items.some(p=>p.kind==='shape'?p.values[0]:p.matrix?.some((r,j)=>r.some((v,i)=>Math.abs(v-Number(i===j))>1e-9))))return;
      saved.push([mesh,mesh.geometry]);mesh.geometry=deform(mesh,offset,items,poseShading(mesh,shading),gpu,indices);
    });
    gpu?.finish();
    gpu=null;
    return draw();
  }finally{
    for(const [mesh,original] of saved)mesh.geometry=original;
    gpu?.finish();
  }
}

// Distribute the remaining influence without writing into locked groups.
export function weightStroke(bones,active,edits,normalize,mirrored,influences){
  // Copy only maps actually changed by the stroke. The preview runs on every drag.
  const next=bones.map(b=>({...b,weights:b.weights??{}})),changed=new Set();
  function set(b,i,value){
    const fallback=b.weight??0;
    if((b.weights[i]??fallback)===value)return;
    if(!changed.has(b)){b.weights={...b.weights};changed.add(b);}
    if(value===fallback)delete b.weights[i];
    else b.weights[i]=value;
  }
  function apply(bone,changes){
    const target=next.find(b=>b.id===bone?.id);
    if(!target||target.weightLocked)throw Error('骨骼权重已锁定');
    const siblings=next.filter(b=>b.object===target.object&&b.id!==target.id);
    const peers=influences?[]:siblings.filter(b=>!b.weightLocked),locked=siblings.filter(b=>b.weightLocked);
    for(const [i,w] of Object.entries(changes)){
      const weight=b=>b.weights[i]??b.weight??0;
      if(!normalize||!siblings.length){set(target,i,w);continue;}
      const available=1-locked.reduce((sum,b)=>sum+weight(b),0);
      if(available< -1e-7)throw Error('锁定的权重总和超过 1');
      const value=Math.max(0,Math.min(w,available));
      set(target,i,value);
      if(influences){
        peers.length=0;
        for(const id of influences(i)){
          const b=next[id];
          if(b!==target&&!b.weightLocked&&b.object===target.object)peers.push(b);
        }
      }
      const total=peers.reduce((sum,b)=>sum+weight(b),0);
      // With no other influence the remainder stays in bind pose (apply_skin_pose).
      if(total>0)for(const b of peers)if(weight(b)>0)set(b,i,Math.max(0,available-value)*(weight(b)/total));
    }
  }
  apply(active,edits);
  if(mirrored)apply(mirrored.bone,mirrored.edits);
  return next;
}

function mirrorIndices(root,object,points,axis){
  const index=new Map(),p=new T.Vector3();
  const key=xyz=>xyz.map(x=>Math.round(x*1e5)).join(',');
  let j=0;
  for(const m of bindMeshes(root,object)){
    const a=m.geometry.attributes.position;
    for(let i=0;i<a.count;i++,j++){
      const k=key(zup(p.fromBufferAttribute(a,i).applyMatrix4(m.matrixWorld)));
      if(!index.has(k))index.set(k,[]);
      index.get(k).push(j);
    }
  }
  return Array.from({length:points.length/3},(_,i)=>{
    const v=zup(p.fromArray(points,3*i));v[axis]*=-1;return index.get(key(v));
  });
}

// Raycast the evaluated pose, but retain bind-space indices for mirrored edits.
// The overlay is installed only during interactive draws, never on export.
export function vertexBrush({root,canvas,getCamera,overlay,posed,update},item,shape,settings){
  const meshes=bindMeshes(root,item.object),offsets=new Map(),attributes=new Map();
  const count=meshes.reduce((n,m)=>n+m.geometry.attributes.position.count,0);
  const points=new Float64Array(count*3),owners=new Uint32Array(count),touched=new Set();
  const world=new T.Vector3();
  let offset=0;
  const edits=structuredClone((shape?item.deltas:item.weights)||{});
  const material=new T.MeshMatcapMaterial({vertexColors:true,side:T.DoubleSide,toneMapped:false});
  for(const [id,mesh] of meshes.entries()){
    const a=mesh.geometry.attributes.position;
    offsets.set(mesh,offset);
    attributes.set(mesh,new T.BufferAttribute(new Float32Array(a.count*3),3));
    owners.fill(id,offset,offset+a.count);
    for(let i=0;i<a.count;i++)world.fromBufferAttribute(a,i).applyMatrix4(mesh.matrixWorld).toArray(points,3*(offset+i));
    offset+=a.count;
  }
  const links=skinBrushLinks(points,meshes);
  function neighbors(i){
    const start=count+links[i];
    return links.subarray(start+1,start+1+links[start]);
  }
  const ring=brushRing(canvas),ray=new T.Raycaster(),v=new T.Vector3(),color=new T.Color();
  const stage=canvas.closest('.editor-viewport-stage')||canvas.parentElement;
  const events=new AbortController();
  let pointer=null,mirrorMap,mirrorKey,indexedBones,influences;
  function weights(bones,other){
    const changes={},mirror={};
    if(other&&!skinOf(other,item.object))other=null;
    if(other&&mirrorKey!==other.id+':'+settings.axis){
      mirrorKey=other.id+':'+settings.axis;
      mirrorMap=mirrorIndices(root,item.object,points,settings.axis);
    }
    for(const i of touched){
      changes[i]=edits[i];
      if(other)for(const j of mirrorMap[i]||[])mirror[j]=edits[i];
    }
    if(other&&touched.size&&!Object.keys(mirror).length)throw Error('找不到对称顶点，请检查镜像轴或关闭镜像');
    return editSkin(bones,item.object,subset=>{
      if(indexedBones!==bones){indexedBones=bones;influences=undefined;}
      // Avoid transposing a large rig for a single click on a few vertices.
      if(influences===undefined&&settings.normalize&&subset.length*touched.size>=350000)
        influences=skinBrushInfluences(subset,count,item.id);
      return weightStroke(subset,item,changes,settings.normalize,other&&{bone:other,edits:mirror},influences);
    });
  }
  function redraw(){
    const result=shape?null:settings.preview(weights);
    const group=result&&skinOf(result.find(b=>b.id===item.id),item.object);
    if(result)update(result);
    let j=0;
    for(const attr of attributes.values()){
      for(let i=0;i<attr.count;i++,j++){
        const w=shape?(edits[j]?1:0):group?.weights?.[j]??edits[j]??item.weight;
        color.setHSL((1-w)*.64,.91,.34+.16*w);
        attr.setXYZ(i,color.r,color.g,color.b);
      }
      attr.needsUpdate=true;
    }
    overlay({attributes,material});
  }
  function paint(e){
    const rect=canvas.getBoundingClientRect(),camera=getCamera();
    ray.setFromCamera(new T.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    const changed=[];
    posed(()=>{
      root.updateMatrixWorld(true);
      const hit=ray.intersectObjects(meshes,false)[0];if(!hit?.face)return;
      const radius=hit.point.distanceTo(hit.point.clone().project(camera).add(new T.Vector3(0,2*settings.radius/rect.height,0)).unproject(camera));
      // Only cross edges on the hit surface, not the opposite lip or eyelid.
      const start=offsets.get(hit.object);
      const seen=new Set([hit.face.a+start,hit.face.b+start,hit.face.c+start]);
      for(const j of seen){
        const mesh=meshes[owners[j]],i=j-offsets.get(mesh);
        v.fromBufferAttribute(mesh.geometry.attributes.position,i).applyMatrix4(mesh.matrixWorld);
        const w=1-v.distanceTo(hit.point)/Math.max(radius,1e-8);
        if(w<=0)continue;
        changed.push([j,w]);for(const n of neighbors(j))seen.add(n);
      }
    });
    if(!changed.length)return;
    const read=j=>edits[j]??item.weight;
    const smooth=!shape&&settings.smooth&&!e.shiftKey;
    const values=smooth?changed.map(([j])=>{
      const adjacent=neighbors(j);
      return adjacent.reduce((s,k)=>s+read(k),0)/adjacent.length;
    }):null;
    changed.forEach(([j,w],k)=>{
      if(shape){
        if(e.shiftKey)delete edits[j];
        else{
          const mesh=meshes[owners[j]],normal=mesh.geometry.attributes.normal;
          if(normal)v.fromBufferAttribute(normal,j-offsets.get(mesh));else v.set(0,1,0);
          edits[j]=v.multiplyScalar(w*settings.amount).toArray();
        }
      }else{
        edits[j]=T.MathUtils.lerp(read(j),e.shiftKey?0:values?.[k]??settings.value,Math.min(1,w*2));
        touched.add(j);
      }
    });
    redraw();
  }
  function handle(e){
    if(e.type==='pointermove'&&e.target===canvas)ring.move(e,settings.radius);
    if(e.type==='pointerdown'){
      if(e.target!==canvas||e.button!==0)return;
      pointer=e.pointerId;canvas.setPointerCapture(pointer);
    }
    if(e.pointerId!==pointer)return;
    e.stopImmediatePropagation();e.preventDefault();
    if(e.type==='pointerdown'||e.type==='pointermove'){
      try{paint(e);}catch(err){pointer=null;settings.error(err);}
    }else pointer=null;
  }
  redraw();
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
    stage.addEventListener(type,handle,{capture:true,signal:events.signal});
  canvas.addEventListener('pointerleave',ring.hide,{signal:events.signal});
  return {edits,weights,close(){events.abort();ring.close();overlay(null);material.dispose();}};
}
