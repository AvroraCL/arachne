import {sampleAnimation} from './paint-delivery-options.mjs';
import {timingDelta,brushChannels} from './animation-receipt.mjs';
// A time can hold several independent components. Full keys stay compatible
// with the original project format. Always edit a copy before one history write.
export const blankClip=()=>({start:1,end:120,fps:24,tracks:[]});
export const indices=k=>k.channels??k.values.map((_,i)=>i);
export const hasChannel=(k,i)=>i==null||!k.channels||k.channels.includes(i);
export const keyId=(t,n,i)=>JSON.stringify([t.kind,t.target,n,i??null]);
const trackId=t=>t.kind+'/'+t.target;
function selectedFrames(selection){
  const selected=new Map();
  for(const id of selection){
    const [kind,target,frame,axis]=JSON.parse(id),name=trackId({kind,target});
    if(!selected.has(name))selected.set(name,new Map());
    const frames=selected.get(name);
    // A whole-frame selection includes all component IDs at the same time.
    if(axis==null){frames.set(frame,null);continue;}
    if(frames.get(frame)===null)continue;
    if(!frames.has(frame))frames.set(frame,new Set());
    frames.get(frame).add(axis);
  }
  return selected;
}
// Selection is shared between editors, but a graph can edit only the
// active curve. A whole-row selection must become a single channel there.
export function visibleKeyIds(tracks,axis,selection){
  const ids=new Set();
  if(selection&&!selection.size)return ids;
  // A sparse selection should not synthesize every channel ID across
  // the clip. Keep the direct path for dense selections and graph rows.
  let selected;
  if(selection&&axis==null&&selection.size*4<tracks.reduce((n,t)=>n+(t.locked?0:t.keys.length),0)){
    try{selected=selectedFrames(selection);}
    catch{/* Fall back to membership checks for unrecognized IDs. */}
  }
  for(const t of tracks){
    if(t.locked)continue;
    const frames=selected?.get(trackId(t));
    if(selected&&!frames)continue;
    for(const k of t.keys){
      if((frames&&!frames.has(k.frame))||!hasChannel(k,axis))continue;
      const id=keyId(t,k.frame,axis);
      if(!selection||selection.has(id)||axis!=null&&selection.has(keyId(t,k.frame)))ids.add(id);
      else if(axis==null)for(const i of indices(k)){
        const part=keyId(t,k.frame,i);
        if(selection.has(part))ids.add(part);
      }
    }
  }
  return ids;
}
export function visibleClipboard(clipboard,tracks,axis){
  const names=new Set(tracks.map(trackId));
  return clipboard.filter(p=>names.has(trackId(p))&&hasChannel(p.key,axis))
    .map(p=>axis==null?p:{...p,key:subset(p.key,[axis])});
}
// Operate on a selection projected onto the visible editable channels.
// Unexpanded channel rows use a single id even for dense baked clips.
export function invertKeys(tracks,axis,selection){
  if(!selection.size)return visibleKeyIds(tracks,axis);
  const next=new Set(),partial=new Map();
  if(axis==null)for(const id of selection){
    const [kind,target,n,i]=JSON.parse(id);
    if(i==null)continue;
    const whole=keyId({kind,target},n);
    if(!partial.has(whole))partial.set(whole,new Set());
    partial.get(whole).add(i);
  }
  for(const t of tracks){
    if(t.locked)continue;
    for(const key of t.keys){
      if(!hasChannel(key,axis))continue;
      const id=keyId(t,key.frame,axis);
      if(selection.has(id))continue;
      const parts=partial.get(id);
      if(!parts)next.add(id);
      else for(const i of indices(key))if(!parts.has(i))next.add(keyId(t,key.frame,i));
    }
  }
  return next;
}
export function selectColumns(tracks,axis,selection,match){
  if(!match){
    const times=new Set();
    for(const id of selection)times.add(JSON.parse(id)[2]);
    if(!times.size)return selection;
    match=n=>times.has(n);
  }
  const next=new Set(selection);
  for(const t of tracks){
    if(t.locked)continue;
    for(const key of t.keys){
      if(!match(key.frame)||!hasChannel(key,axis))continue;
      if(!next.has(keyId(t,key.frame,axis)))markKey(next,{t,key,axis},'add');
    }
  }
  return next;
}
// A collapsed row represents all keyed axes. Subtracting one child from
// a fully selected row must keep the other channels editable.
export function markKey(set,{t,key,axis},mode){
  const whole=keyId(t,key.frame),part=keyId(t,key.frame,axis);
  const remove=mode==='subtract'||mode==='toggle'&&(set.has(whole)||set.has(part));
  if(axis==null){
    for(const i of indices(key))set.delete(keyId(t,key.frame,i));
    if(remove)set.delete(whole);else set.add(whole);
  }else if(remove){
    if(set.delete(whole))for(const i of indices(key))if(i!==axis)set.add(keyId(t,key.frame,i));
    set.delete(part);
  }else if(!set.has(whole))set.add(part);
}
export function editTrack(clip,target){
  const tracks=clip.tracks.slice(),i=tracks.findIndex(t=>trackId(t)===trackId(target));
  if(i!==-1)tracks[i]={...tracks[i],keys:tracks[i].keys.slice()};
  return [{...clip,tracks},tracks[i]];
}
function subset(k,channels){
  const out={...k,channels:[...channels].sort((a,b)=>a-b)};
  if(out.curves)out.curves=Object.fromEntries(Object.entries(out.curves).filter(([i])=>channels.includes(+i)));
  return out;
}
export function putKey(t,k,overwrite=false){
  const at=t.keys.findIndex(o=>o.frame===k.frame),old=t.keys[at];
  if(!old){t.keys.push(k);t.keys.sort((a,b)=>a.frame-b.frame);return;}
  const easing=new Map();
  t.keys[at]=mergeKey(old,k,overwrite,easing);
  preserveEasing(t.keys,easing);
}

// Orbit belongs to the eye as a group. Choosing a scalar (e.g. lens) as
// the base when the two meet would silently replace an arc with a chord.
// Normalized easing is also a whole-key setting, so prefer it over modes
// that the project can already express independently for each channel.
function priority(key,axes){
  const follows=i=>!key.curves?.[i]||key.curves[i].mode==='inherit';
  if(key.interpolation==='orbit'&&axes.some(i=>i<3&&follows(i)))return 3;
  if(key.interpolation==='bezier'&&axes.some(follows))return key.ease?2:1;
  return 0;
}
function mergeKey(source,k,overwrite,easing){
  const updated=indices(k),keep=indices(source).filter(i=>!updated.includes(i));
  if(!overwrite&&keep.length!==indices(source).length)throw Error('目标位置已有关键帧');
  const basis=!keep.length||priority(k,updated)>priority(source,keep)?k:source;
  const out={...source,interpolation:basis.interpolation,values:[...source.values]};
  if(basis.ease)out.ease=basis.ease;else delete out.ease;
  const axes=keep.concat(updated);
  if(axes.length===k.values.length)delete out.channels;
  else out.channels=axes.sort((a,b)=>a-b);
  const curves={};
  for(const i of axes){
    const origin=updated.includes(i)?k:source,curve=origin.curves?.[i];
    out.values[i]=origin.values[i];
    if(curve)curves[i]=curve;
    if(origin===basis||curve&&curve.mode!=='inherit')continue;
    const mode=origin.interpolation;
    if(mode===basis.interpolation&&(mode!=='bezier'||
      (origin.ease?.[0]??0)===(basis.ease?.[0]??0)&&(origin.ease?.[1]??1)===(basis.ease?.[1]??1)))continue;
    curves[i]={...curve,mode:mode==='orbit'?'smooth':mode};
    if(mode==='bezier'&&origin.ease){
      if(!easing.has(k.frame))easing.set(k.frame,new Map());
      easing.get(k.frame).set(i,origin.ease);
    }
  }
  if(Object.keys(curves).length)out.curves=curves;else delete out.curves;
  return out;
}

// Only two different normalized eases (or an orbit and a normalized ease)
// need conversion. Resolve the *final* next key on each sparse lane once,
// after all moves. Use existing project handles and never mutate a neighbor.
function preserveEasing(keys,easing){
  if(!easing.size)return;
  const next=[];
  for(let n=keys.length-1;n>=0;n--){
    const k=keys[n];
    for(const [i,[start,end]] of easing.get(k.frame)??[]){
      const j=next[i],b=keys[j];
      if(!b||b.curves?.[i]?.left)continue;
      const delta=b.values[i]-k.values[i];
      if(start)k.curves[i].right=[1/3,start*delta];
      if(end!==1){
        const incoming={...b.curves?.[i],mode:b.curves?.[i]?.mode??'inherit',left:[1/3,(end-1)*delta]};
        keys[j]={...b,curves:{...b.curves,[i]:incoming}};
      }
    }
    for(const i of indices(k))next[i]=n;
  }
}

// Copy plain rows and their optional channel list directly. Nested
// handles and future extensions still need a deep copy.
function cloneKey(k){
  if(typeof k.interpolation==='string'&&Number.isInteger(k.frame)&&Array.isArray(k.values)){
    const fields=Object.keys(k).length;
    if(fields===3)return {...k,values:k.values.slice()};
    if(fields===4&&Array.isArray(k.channels))return {...k,values:k.values.slice(),channels:k.channels.slice()};
  }
  return structuredClone(k);
}

// Index the selection once. Unselected tracks, skin and audio belong to
// the previous revision and stay read-only, even during a failed paste.
export function splitKeys(clip,selection,copy=false){
  const selected=selectedFrames(selection),picked=[];
  const tracks=clip.tracks.map(t=>{
    const frames=selected.get(trackId(t));
    if(!frames)return t;
    const keep=[];
    for(const k of t.keys){
      const axes=frames.get(k.frame);
      if(axes===undefined){if(!copy)keep.push(k);continue;}
      const all=axes===null,take=all?null:indices(k).filter(i=>axes.has(i));
      if(!all&&!take.length){if(!copy)keep.push(k);continue;}
      if(t.locked&&!copy)throw Error('轨道已锁定');
      const item=all?k:subset(k,take);
      picked.push({kind:t.kind,target:t.target,key:copy?cloneKey(item):item});
      if(!copy&&!all){
        const rest=indices(k).filter(i=>!axes.has(i));
        if(rest.length)keep.push(subset(k,rest));
      }
    }
    return copy?t:{...t,keys:keep};
  });
  return {next:{...clip,tracks},picked};
}

export function arrangeKeys(clip,selection,{clipboard,offset=0,scale=1,pivot=0,remove=false,value,valueOffset,index}={}){
  const {next,picked}=clipboard?{next:{...clip,tracks:clip.tracks.slice()},picked:clipboard}:splitKeys(clip,selection);
  const selected=new Set(),changed=new Map();
  if(!remove&&picked.length){
    const tracks=new Map(next.tracks.map(t=>[trackId(t),t]));
    for(const p of picked){
      const t=tracks.get(trackId(p));
      if(!t||t.locked)throw Error('目标轨道已锁定或不存在');
      if(!changed.has(t))changed.set(t,{byFrame:new Map(t.keys.map(k=>[k.frame,k])),easing:new Map()});
      const {byFrame,easing}=changed.get(t),k=cloneKey(p.key);
      k.frame=Math.round(pivot+(k.frame-pivot)*scale+offset);
      if(!Number.isFinite(k.frame)||k.frame<0||k.frame>100000)throw Error('关键帧超出范围');
      if(value!=null||valueOffset!=null){
        if(!Number.isInteger(index)||index<0||index>=k.values.length||!hasChannel(k,index))
          throw Error('关键帧没有这个通道');
        const v=value??(k.values[index]+valueOffset);
        if(!Number.isFinite(v))throw Error('关键帧数值无效');
        k.values[index]=v;
      }
      byFrame.set(k.frame,byFrame.has(k.frame)?mergeKey(byFrame.get(k.frame),k,false,easing):k);
      for(const i of k.channels??[null])selected.add(keyId(t,k.frame,i));
    }
  }
  next.tracks=next.tracks.map(t=>{
    if(!changed.has(t))return t;
    const {byFrame,easing}=changed.get(t),keys=[...byFrame.values()].sort((a,b)=>a.frame-b.frame);
    preserveEasing(keys,easing);
    return {...t,keys};
  }).filter(t=>t.keys.length);
  return {next,selected};
}

export function channelMode(key,axis){
  const mode=key.curves?.[axis]?.mode;
  return mode&&mode!=='inherit'?mode:key.interpolation;
}

// Whole-key easing stores percentages. A manual component curve stores
// offsets from its two endpoints. Keep the opposite handle in place when
// editing a percentage-based curve for the first time.
export function segmentHandles(a,b,axis){
  const first=a.curves?.[axis],last=b.curves?.[axis];
  if((!first||first.mode==='inherit')&&!last?.left&&a.interpolation==='bezier'&&a.ease){
    const delta=b.values[axis]-a.values[axis];
    return {right:[1/3,a.ease[0]*delta],left:[1/3,(a.ease[1]-1)*delta]};
  }
  return {right:first?.right??[1/3,0],left:last?.left??[1/3,0]};
}

// Each segment is owned by its start key. Incoming handles must never force
// the following segment to become a Bezier curve.
export function withCurveHandle(track,frame,axis,side,handle){
  const keys=track.keys.slice();
  const index=keys.findIndex(k=>k.frame===frame&&hasChannel(k,axis));
  const left=side==='left';
  const from=left?keys.findLastIndex(k=>k.frame<frame&&hasChannel(k,axis)):index;
  const to=left?index:keys.findIndex(k=>k.frame>frame&&hasChannel(k,axis));
  if(from<0||to<0)throw Error('找不到相邻关键帧');
  const a=keys[from],b=keys[to],handles=segmentHandles(a,b,axis);
  const start={...a.curves?.[axis],mode:'bezier'};
  if(!left||handles.right[1]!==0)start.right=left?handles.right:handle;
  keys[from]={...a,curves:{...a.curves,[axis]:start}};
  if(left||handles.left[1]!==0){
    const end=b.curves?.[axis],mode=end?.mode??(end?.right?'bezier':'inherit');
    const incoming={...end,mode,left:left?handle:handles.left};
    keys[to]={...b,curves:{...b.curves,[axis]:incoming}};
  }
  return {...track,keys};
}

// A vertical graph drag does not split or move any channels in time.
// Keep the normal merge rules for sparse keys, handles and partial rows.
function shiftGraphValues(clip,ids,index,delta){
  const [kind,target]=JSON.parse(ids.values().next().value);
  const t=clip.tracks.find(t=>t.kind===kind&&t.target===target);
  if(!t||t.locked||ids.size*8<t.keys.length||index<0||index>=t.keys[0]?.values.length)return;
  const selected=new Set(),keys=t.keys.slice();
  for(let j=0;j<keys.length;j++){
    const k=keys[j],id=keyId(t,k.frame,index);
    if(!ids.has(id))continue;
    if(k.values.length<=1||'channels' in k||'curves' in k||'ease' in k)return;
    const value=k.values[index]+delta;
    if(!Number.isFinite(value))return;
    keys[j]={...k,values:k.values.with(index,value)};
    selected.add(id);
  }
  if(selected.size!==ids.size)return;
  return {next:{...clip,tracks:clip.tracks.map(row=>row===t?{...t,keys}:row)},selected};
}

// Keep the calculation identical for an interactive preview, a keyboard
// duplicate and the committed project. Clipboard contents stay untouched.
export function editSelectedKeys(clip,ids,opts){
  if(ids?.size>=32&&opts.offset===0&&opts.value==null&&Number.isFinite(opts.valueOffset)&&Number.isInteger(opts.index)&&
     !opts.duplicate&&!opts.clipboard&&!opts.remove&&opts.scale==null&&opts.pivot==null){
    const shifted=shiftGraphValues(clip,ids,opts.index,opts.valueOffset);
    if(shifted)return shifted;
  }
  if(opts.duplicate)opts={...opts,clipboard:splitKeys(clip,ids,true).picked};
  return arrangeKeys(clip,ids,opts);
}
export function channelKey(clip,target,key,channels,rest){
  let [next,t]=editTrack(clip,target);
  if(!t){t={kind:target.kind,target:target.target,keys:[],rest:[...rest]};next.tracks.push(t);}
  if(t.locked)throw Error('轨道已锁定');
  putKey(t,subset(key,channels),true);
  return next;
}

// Reuse playback's validated interpolation window, including its full-clip
// fallback for time remapping. Replace only the live FK or IK override.
export function previewTrack(windowAt,frame,override){
  const clip=windowAt(frame);
  const tracks=clip.tracks.filter(t=>t.kind!==override.kind||t.target!==override.target);
  tracks.push(override);
  return sampleAnimation({...clip,tracks},frame);
}

// Only patch unchanged track identities. Track creation, rig changes and
// deleting a last key require the full clip validator and a full reply.
function sameExcept(a,b,skip){
  return Object.keys(a).every(k=>k===skip||a[k]===b[k])&&Object.keys(b).every(k=>k===skip||a[k]===b[k]);
}
export function animationCommand(clip,next){
  const full={op:'animation',clip:next};
  const timing=clip&&timingDelta(clip,next);
  if(timing)return {op:'animationPatch',patch:{timing}};
  // Only sparse maps may change. Rebinding, secondary meshes, locks,
  // additions or any other simultaneous edit require the full clip.
  if(clip&&clip.tracks===next.tracks)for(const [field,list] of brushChannels){
    const before=clip[list],after=next[list];
    if(!before||before===after||before.length!==after?.length||!sameExcept(clip,next,list))continue;
    const rows=[];
    for(const [index,item] of after.entries()){
      const old=before[index];
      if(item===old)continue;
      if(!sameExcept(item,old,field))return full;
      if(item[field]===old[field])continue;
      if(old.weightLocked||!item[field])return full;
      rows.push({index,id:item.id,values:item[field]});
    }
    if(rows.length)return {op:'animationPatch',patch:{[field]:rows}};
  }
  if(!clip||clip.tracks.length!==next.tracks.length||!sameExcept(clip,next,'tracks'))return full;
  const patch=[];
  for(const [i,t] of next.tracks.entries()){
    const old=clip.tracks[i];
    if(t===old)continue;
    if(t.keys===old.keys){
      const flag=['locked','muted','solo'].find(k=>t[k]!==old[k]);
      if(flag&&typeof t[flag]==='boolean'&&sameExcept(t,old,flag)&&next.tracks.every((row,j)=>j===i||row===clip.tracks[j]))
        return {op:'animationPatch',patch:[{kind:t.kind,target:t.target,flag,value:t[flag]}]};
    }
    if(!t.keys.length||!sameExcept(t,old,'keys')||patch.length>=128)return full;
    const prior=new Map(old.keys.map(k=>[k.frame,k])),keys=[];
    for(const k of t.keys){
      const previous=prior.get(k.frame);
      prior.delete(k.frame);
      if(!previous){keys.push(k);continue;}
      if(previous===k)continue;
      // Nested curves merge recursively on the wire. A replacement could
      // silently retain old handles, so use the full path in that case.
      if(previous.curves&&previous.curves!==k.curves)return full;
      const change={frame:k.frame};
      for(const field of new Set([...Object.keys(previous),...Object.keys(k)])){
        if(k[field]!==previous[field])change[field]=k[field]??null;
      }
      if(Object.keys(change).length>1)keys.push(change);
    }
    if(keys.length||prior.size)patch.push({kind:t.kind,target:t.target,...keys.length&&{keys},
      ...prior.size&&{remove:[...prior.keys()]}});
  }
  return patch.length?{op:'animationPatch',patch}:full;
}
