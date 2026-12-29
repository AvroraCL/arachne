// Rust validates all of these together, including named render ranges.
// Never let a narrow receipt drop a simultaneous pose, track or rig edit.
export const timingFields=['start','end','fps','preview','markers','clips'];
export function timingDelta(before,after){
  if(before.tracks!==after.tracks)return;
  const timing={};
  for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
    if(before[key]===after[key])continue;
    if(!timingFields.includes(key))return;
    timing[key]=after[key]??null;
  }
  if(Object.keys(timing).length)return timing;
}

// Only a previously validated patch shares track references with the
// borrowed snapshot. A cold load or structural change gets a full reply.
export function trackReceipt(before,after){
  const a=before.paint.animation,b=after.paint.animation;
  if(!a||!b||a.tracks.length!==b.tracks.length||after.revision!==before.revision+1)return;
  const timing=timingDelta(a,b);
  if(timing)return {id:after.id,updated:after.updated,revision:after.revision,animationTiming:timing};
  const tracks=[];
  for(const [i,t] of b.tracks.entries()){
    if(t===a.tracks[i])continue;
    if(t.target!==a.tracks[i].target||t.kind!==a.tracks[i].kind)return;
    tracks.push([i,t]);
  }
  if(!tracks.length||tracks.length===a.tracks.length)return;
  return {id:after.id,updated:after.updated,revision:after.revision,animationTracks:tracks};
}
export function mergeTrackReceipt(doc,reply){
  const old=doc.paint.animation;
  if(reply.animationTiming){
    const animation={...old};
    for(const [name,value] of Object.entries(reply.animationTiming)){
      if(!timingFields.includes(name))throw Object.assign(Error('时间轴已变化，请重新读取工程'),{status:409});
      if(value===null)delete animation[name];
      else animation[name]=value;
    }
    return {...doc,revision:reply.revision,updated:reply.updated,paint:{...doc.paint,animation}};
  }
  const tracks=old.tracks.slice();
  for(const [i,t] of reply.animationTracks){
    if(!tracks[i]||tracks[i].kind!==t.kind||tracks[i].target!==t.target)
      throw Object.assign(Error('动画轨道已变化，请重新读取工程'),{status:409});
    tracks[i]=t;
  }
  return {...doc,revision:reply.revision,updated:reply.updated,paint:{...doc.paint,animation:{...old,tracks}}};
}
