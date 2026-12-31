import {Euler,Matrix4,Vector3} from 'three';
import {boneBasis} from './animation-bone-basis.mjs';
import {hasChannel,channelMode} from './animation-keys.mjs';

export function framePlan(clip,{start=clip.start,end=clip.end,step=1}={}){
  if(![start,end,step].every(Number.isInteger)||start<clip.start||end>clip.end||start>end||step<1||step>100000)
    throw Error('请检查导出起止帧和步长');
  step=Math.min(step,end-start+1);
  return {start,end,step,count:Math.floor((end-start)/step)+1,fps:clip.fps/step};
}

// Both FK (ZYX) and object (YZX) channels store the middle Euler axis in
// channel 4. Choose the equivalent representation nearest the previous
// sample so a small turn does not introduce a full spin in the timeline.
export function nearbyRotation(angles,previous){
  if(!previous)return angles;
  const near=(x,i)=>x+360*Math.round((previous[i]-x)/360);
  const a=angles.map(near);
  const b=[a[0]+180,180-a[1],a[2]+180].map(near);
  const dist=t=>Math.hypot(...t.map((x,i)=>x-previous[i]));
  return dist(a)<=dist(b)?a:b;
}

export function reflectedName(value){
  return value.replace(/左|右|([._ -])([LR])(?=$|[._ -])/i,(m,p,c)=>
    m==='左'?'右':m==='右'?'左':p+({L:'R',R:'L',l:'r',r:'l'})[c]);
}

export function reflected(bone,bones){
  const name=reflectedName(bone.name);
  const matches=bones.filter(b=>name!==bone.name&&b.name===name&&(b.armature||'')===(bone.armature||''));
  return matches.length===1?matches[0]:null;
}

function mirrorFk(bone,dst,values,axis){
  const reflected=values.map((x,i)=>i===axis||i>=3&&i-3!==axis?-x:x);
  if(!bone.local&&!dst.local)return reflected;
  // Map the source channels through the mirror plane into the destination
  // axes. The reflection acts on both sides of the rotation matrix.
  const signs=new Vector3(1,1,1).setComponent(axis,-1);
  const basis=boneBasis(dst).transpose().scale(signs).multiply(boneBasis(bone));
  const offset=new Vector3().fromArray(values).applyMatrix4(basis);
  const d=Math.PI/180;
  const turn=new Matrix4().makeRotationFromEuler(new Euler(values[3]*d,values[4]*d,values[5]*d,'ZYX'));
  turn.premultiply(basis).multiply(basis.transpose());
  const e=new Euler().setFromRotationMatrix(turn,'ZYX');
  return [...offset.toArray(),...nearbyRotation([e.x/d,e.y/d,e.z/d],reflected.slice(3))];
}

// Preserve the first match, including when a UI pose includes draft rows.
function jointRows(rows){
  const index=new Map();
  for(let i=rows.length-1;i>=0;i--){
    const t=rows[i];
    if(t.kind==='bone'||t.kind==='ik')index.set(t.kind+'/'+t.target,i);
  }
  return index;
}
export function poseKeys(clip,frame,pose,ids,operation,axis=0){
  const tracks=clip.tracks.slice(),bones=clip.bones||[];
  const samples=jointRows(pose),indices=jointRows(tracks);
  for(const bone of bones.filter(b=>ids.has(b.id))){
    const dst=operation==='mirror'?reflected(bone,bones):bone;
    if(!dst)throw Error('未找到唯一的左右配对骨骼 · '+bone.name);
    for(const kind of ['bone','ik']){
      const p=pose[samples.get(kind+'/'+bone.id)];
      if(kind==='ik'&&(!dst.chain||!p))continue;
      const id=kind+'/'+dst.id,index=indices.get(id)??tracks.length;
      indices.set(id,index);
      const t=tracks[index]||{kind,target:dst.id,keys:[]};
      if(t.locked)throw Error('请先解锁 · '+dst.name);
      let v=p?.values.slice()||[0,0,0,0,0,0];
      if(operation==='reset')v=kind==='ik'?dst.tail:[0,0,0,0,0,0];
      if(operation==='mirror'){
        if(kind==='ik')v=v.map((x,i)=>dst.tail[i]+(x-bone.tail[i])*(i===axis?-1:1));
        else v=mirrorFk(bone,dst,v,axis);
      }
      // Rust validates that authored frames are strictly increasing.
      const keys=t.keys.slice();
      let lo=0,hi=keys.length;
      while(lo<hi){
        const mid=(lo+hi)>>>1;
        if(keys[mid].frame<frame)lo=mid+1;else hi=mid;
      }
      const prior=keys[lo]?.frame===frame?keys[lo]:null;
      const key={interpolation:'smooth',...prior,frame,values:v};delete key.channels;
      if(prior)keys[lo]=key;else keys.splice(lo,0,key);
      tracks[index]={...t,keys};
    }
  }
  return {...clip,tracks};
}

// Ramer-Douglas-Peucker in frame/value space. Protect handles, holds and sibling axes.
export function simplifyChannel(track,index,tolerance){
  // With path smoothing the sampler derives XYZ tangents from neighboring
  // positions even when the original keys are marked as linear.
  if(track.path&&index<3)return track.keys;
  const keys=track.keys.filter(k=>hasChannel(k,index));
  const keep=new Set([keys[0],keys.at(-1)]);
  for(let i=0;i<keys.length;i++){
    const k=keys[i];
    if(channelMode(k,index)!=='linear'||k.curves?.[index]?.left){
      keep.add(k);keep.add(keys[i+1]);keep.add(keys[i-1]);
    }
  }
  const stack=[];
  let first=0;
  for(let i=1;i<keys.length;i++)if(keep.has(keys[i])){stack.push([first,i]);first=i;}
  while(stack.length){
    const [a,b]=stack.pop(),l=keys[a],r=keys[b];
    let max=tolerance,pivot;
    for(let j=a+1;j<b;j++){
      const u=(keys[j].frame-l.frame)/(r.frame-l.frame);
      const error=Math.abs(keys[j].values[index]-l.values[index]*(1-u)-r.values[index]*u);
      if(error>max+1e-10){max=error;pivot=j;}
    }
    if(pivot!=null){keep.add(keys[pivot]);stack.push([a,pivot],[pivot,b]);}
  }
  return track.keys.flatMap(k=>{
    if(keep.has(k)||!hasChannel(k,index))return [k];
    const channels=(k.channels||k.values.map((_,i)=>i)).filter(i=>i!==index);
    const curves={...k.curves};delete curves[index];
    return channels.length?[{...k,channels,curves}]:[];
  });
}

// Playback and export have a range. The project can also store keys and
// markers outside that range, including frame zero.
export const editFrame=n=>Math.max(0,Math.min(100000,Math.round(n)));

export function snapFrame(n,clip,mode,playhead,radius){
  if(mode==='off')return n;
  if(mode==='seconds')return editFrame(clip.start+Math.round((n-clip.start)/clip.fps)*clip.fps);
  let best=n;
  for(const m of mode==='markers'?clip.markers||[]:[{frame:playhead}]){
    const d=Math.abs(n-m.frame);
    if(d<=radius&&editFrame(m.frame)===m.frame){best=m.frame;radius=d;}
  }
  return best;
}

export function blendAt(bone,frame){
  const mixes=bone.mixes||{},frames=Object.keys(mixes).map(Number);
  if(!frames.length)return bone.blend??1;
  const a=frames.findLast(n=>n<=frame)??frames[0],b=frames.find(n=>n>=frame)??frames.at(-1);
  const u=a===b?0:(frame-a)/(b-a);
  return mixes[a]+(mixes[b]-mixes[a])*u*u*(3-2*u);
}
export function capturePose(clip,frame,pose,name){
  const samples=jointRows(pose);
  const values=(kind,id)=>pose[samples.get(kind+'/'+id)]?.values.slice();
  return {name,joints:Object.fromEntries(clip.bones.map(b=>{
    const joint={fk:values('bone',b.id)||[0,0,0,0,0,0]};
    if(b.chain)Object.assign(joint,{ik:values('ik',b.id),blend:blendAt(b,frame)});
    return [b.id,joint];
  }))};
}
export function applyPose(clip,frame,asset){
  const pose=[],ids=new Set(Object.keys(asset.joints));
  const bones=clip.bones.map(b=>{
    if(!ids.has(b.id))return b;
    const {fk,ik,blend}=asset.joints[b.id];
    pose.push({kind:'bone',target:b.id,values:fk});
    if(ik&&b.chain)pose.push({kind:'ik',target:b.id,values:ik});
    if(blend==null||!b.chain)return b;
    // A bare two-link chain uses CCD. Even a redundant 100% mix key
    // switches it to the pole solver for every frame of the clip.
    if(b.chain===2&&blend===1&&b.blend==null&&!b.pole&&!b.bend&&!Object.keys(b.mixes||{}).length)return b;
    return {...b,mixes:{...b.mixes,[frame]:blend}};
  });
  // Only a real mix edit changes the rig. Retain its identity otherwise
  // so an existing-track edit can use the checked key patch.
  const source=bones.some((b,i)=>b!==clip.bones[i])?{...clip,bones}:clip;
  return poseKeys(source,frame,pose,ids,'key');
}
