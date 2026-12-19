// Only a previously validated patch shares track references with the
// borrowed snapshot. A cold load or structural change gets a full reply.
export function trackReceipt(before,after){
  const a=before.paint.animation,b=after.paint.animation;
  if(!a||!b||a.tracks.length!==b.tracks.length||after.revision!==before.revision+1)return;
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
  const old=doc.paint.animation,tracks=old.tracks.slice();
  for(const [i,t] of reply.animationTracks){
    if(!tracks[i]||tracks[i].kind!==t.kind||tracks[i].target!==t.target)
      throw Object.assign(Error('动画轨道已变化，请重新读取工程'),{status:409});
    tracks[i]=t;
  }
  return {...doc,revision:reply.revision,updated:reply.updated,paint:{...doc.paint,animation:{...old,tracks}}};
}
