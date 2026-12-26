// Source animation is local to each joint's rest frame. Arachne FK offsets
// around target heads are expressed in the Z-up, unposed model frame.
import {Quaternion,Vector3,Euler,Matrix4} from 'three';
import {nearbyRotation} from './animation-edit.mjs';
import {boneBasis} from './animation-bone-basis.mjs';
import {capacity} from './uv-selection-geometry.mjs';

const vec=v=>new Vector3(...v);
const up=new Quaternion().setFromAxisAngle(vec([1,0,0]),Math.PI/2);
const normalized=name=>name.toLowerCase().replace(/^mixamorig[:_]?/,'').replace(/[ .:_-]/g,'');
export function motionSources(anim,scene){
  scene.updateMatrixWorld(true);
  const sources=new Map();
  for(const t of anim.tracks){
    const m=/^(.*)\.(position|quaternion)$/.exec(t.name);
    if(!m)continue;
    const node=scene.getObjectByName(m[1])??scene.getObjectByProperty('uuid',m[1]);
    if(!node)continue;
    if(!sources.has(m[1]))sources.set(m[1],{node});
    sources.get(m[1])[m[2]]=t.createInterpolant();
  }
  return sources;
}
// Transform source deltas in one coherent pose. Unmapped ancestors and
// children may have animation too. Keep the source skeleton untouched.
function firstPose(sources){
  const tracks=new Map([...sources.values()].map(track=>[track.node,track])),matrices=new Map();
  function position(node){
    const channel=tracks.get(node)?.position;
    return channel?vec(channel.evaluate(0)):node.position;
  }
  function rotation(node){
    const channel=tracks.get(node)?.quaternion;
    return channel?new Quaternion().fromArray(channel.evaluate(0)).normalize():node.quaternion.clone();
  }
  function world(node){
    if(matrices.has(node))return matrices.get(node);
    const matrix=tracks.has(node)?new Matrix4().compose(position(node),rotation(node),node.scale):node.matrix.clone();
    if(node.parent)matrix.premultiply(world(node.parent));
    matrices.set(node,matrix);
    return matrix;
  }
  return {position,rotation,world};
}

export function retargetClip(clip,frame,sources,duration,scale,mapping,reference=false){
  const count=Math.max(1,Math.round(duration*clip.fps)+1);
  const end=frame+count-1;
  if(!mapping.size||!Number.isFinite(count)||end>100000)throw Error('请检查骨骼配对和动作长度');
  const tracks=clip.tracks.filter(t=>t.kind!=='bone'||!mapping.has(t.target));
  if(tracks.reduce((n,t)=>n+t.keys.length,0)+count*mapping.size>capacity.keys)throw Error('关键帧过多，请缩短动作');
  const used=new Set(),added=[],first=reference?firstPose(sources):null;
  for(const [id,name] of mapping){
    const target=clip.bones.find(b=>b.id===id),source=sources.get(name);
    if(!target||!source||used.has(name))throw Error('请为每根骨骼选择不同的来源');
    used.add(name);
    const old=clip.tracks.find(t=>t.kind==='bone'&&t.target===id);
    if(old?.locked)throw Error(target.name+' 的轨道已锁定');
    const {node,position,quaternion}=source;
    const rest=first?first.rotation(node):node.quaternion.clone();
    const bind=first?first.position(node):node.position;
    const parent=new Quaternion(),worldScale=new Vector3(1,1,1);
    if(node.parent){
      if(!first)node.parent.updateWorldMatrix(true,false);
      const world=first?first.world(node.parent):node.parent.matrixWorld;
      world.decompose(new Vector3(),parent,worldScale);
    }
    const basis=up.clone().multiply(parent);
    const child=node.children.map(n=>first?first.position(n):n.position).find(p=>p.lengthSq()>1e-12);
    const dir=vec(target.tail).sub(vec(target.head));
    if(child&&dir.lengthSq()>1e-12){
      const axis=child.clone().normalize().applyQuaternion(rest).applyQuaternion(basis);
      basis.premultiply(new Quaternion().setFromUnitVectors(axis,dir.normalize()));
    }
    // The solver applies the target's local axes again when reading FK keys.
    if(target.local)basis.premultiply(new Quaternion().setFromRotationMatrix(boneBasis(target)).invert());
    const inv=basis.clone().invert(),restInv=rest.invert(),keys=[];
    for(let i=0;i<count;i++){
      const t=i===count-1?duration:i/clip.fps;
      const delta=position?vec(position.evaluate(t)).sub(bind).multiply(worldScale).applyQuaternion(basis).multiplyScalar(scale):new Vector3();
      const q=quaternion?new Quaternion().fromArray(quaternion.evaluate(t)).multiply(restInv).premultiply(basis).multiply(inv).normalize():new Quaternion();
      const e=new Euler().setFromQuaternion(q,'ZYX');
      const angles=nearbyRotation([e.x,e.y,e.z].map(r=>r*180/Math.PI),keys.at(-1)?.values.slice(3));
      keys.push({frame:frame+i,values:[...delta.toArray(),...angles],interpolation:'linear'});
    }
    added.push({...old,kind:'bone',target:id,keys});
  }
  return {added,patch:{tracks:tracks.concat(added),end:Math.max(end,clip.end)}};
}

export async function chooseRetarget(anim,scene,scale,s){
  if(s.dirty||s.exporting)throw Error('请先保存当前姿态或等待导出结束');
  const sources=motionSources(anim,scene);
  if(!sources.size)throw Error('没有可用的关节动作');
  s.stop();
  const {clip,frame}=s,revision=s.document.revision;
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog';
  dialog.innerHTML='<form><header><h2>动作重定向</h2></header><div class="paint-form-content" style="max-height:50vh;overflow:auto"></div><label><input type="checkbox">用动作首帧作为参考姿态</label><label>预览帧<input type="range" min="0" value="0"></label><output></output><footer><button type="button">取消</button><button class="primary">应用到当前帧</button></footer></form>';
  const body=dialog.querySelector('.paint-form-content'),[first,slider]=dialog.querySelectorAll('input'),status=dialog.querySelector('output');
  const choices=new Map();
  slider.max=Math.round(anim.duration*clip.fps);
  for(const b of clip.bones){
    const label=document.createElement('label'),select=document.createElement('select');
    label.append(b.name,select);body.append(label);
    select.add(new Option('跳过',''));
    const candidates=[...sources.keys()].filter(k=>normalized(k)===normalized(b.name));
    for(const key of sources.keys())select.add(new Option(key,key));
    if(candidates.length===1)select.value=candidates[0];
    choices.set(b.id,select);
  }
  let cache,patch;
  function preview(){
    try{
      if(s.document.revision!==revision||s.frame!==frame)throw Error('工程已变化，请重新导入');
      cache??=retargetClip(clip,frame,sources,anim.duration,scale,new Map([...choices].flatMap(([id,el])=>el.value?[[id,el.value]]:[])),first.checked);
      const joints=Object.fromEntries(cache.added.map(t=>[t.target,{fk:t.keys[+slider.value].values}]));
      s.previewPose({name:'重定向预览',joints});
      status.textContent='第 '+(frame+Number(slider.value))+' 帧，将替换 '+cache.added.length+' 条骨骼轨道';
      return cache.patch;
    }catch(e){s.previewPose(null);status.textContent=e.message;}
  }
  dialog.oninput=e=>{if(e.target!==slider)cache=null;preview();};
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.querySelector('form').onsubmit=e=>{e.preventDefault();patch=preview();if(patch)dialog.close();};
  document.body.append(dialog);
  try{
    dialog.showModal();preview();
    await new Promise(resolve=>dialog.onclose=resolve);
    return patch;
  }finally{s.previewPose(null);dialog.remove();}
}
