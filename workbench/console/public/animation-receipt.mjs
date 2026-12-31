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
// borrowed snapshot. Structural changes always need the full reply.
export function trackReceipt(before,after,patch,verify){
  const a=before.paint.animation,b=after.paint.animation;
  if(!a||!b||a.tracks.length!==b.tracks.length||after.revision!==before.revision+1)return;
  const reply={id:after.id,updated:after.updated,revision:after.revision};
  const timing=timingDelta(a,b);
  if(timing)return {...reply,animationTiming:timing};
  const tracks=[];
  for(const [i,t] of b.tracks.entries()){
    if(t===a.tracks[i])continue;
    if(t.target!==a.tracks[i].target||t.kind!==a.tracks[i].kind)return;
    tracks.push([i,t]);
  }
  if(tracks.length<a.tracks.length)return tracks.length?{...reply,animationTracks:tracks}:undefined;

  // Cold validation replaces every track. Use the request only to pick
  // candidate fields from the committed result and replay them before
  // replying. Any other change, including normalization, needs a full reply.
  // The same density cutoff as motionWindow keeps small edits off the
  // whole-document comparison path.
  if(!verify||b.tracks.reduce((n,t)=>n+t.keys.length,0)<8192)return;
  if(Array.isArray(patch)){
    if(!patch.length||patch.length>=tracks.length||patch.some(t=>typeof t?.kind!=='string'||typeof t.target!=='string'))return;
    const wanted=new Set(patch.map(t=>t.kind+'/'+t.target));
    reply.animationTracks=tracks.filter(([,t])=>wanted.has(t.kind+'/'+t.target));
    if(reply.animationTracks.length!==patch.length)return;
  }else if(patch?.timing){
    reply.animationTiming={};
    for(const k of timingFields)if(Object.hasOwn(patch.timing,k))reply.animationTiming[k]=b[k]??null;
    if(!Object.keys(reply.animationTiming).length)return;
  }else return;
  try{
    if(verify(mergeTrackReceipt(before,reply),after))return reply;
  }catch{/* The write already succeeded. Send the complete document. */}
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
