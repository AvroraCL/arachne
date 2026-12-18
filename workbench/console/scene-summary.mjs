// Only saved keys, never sampled poses, skin weights or embedded HDR bytes.
export function sceneSummary({id:project,revision,paint},query){
  const {start,end,fps,tracks}=paint.animation??{start:1,end:120,fps:24,tracks:[]};
  const kind=query.get('kind'),target=query.get('target'),frame=query.get('frame');
  const counts=Object.create(null),rows=[];
  let keys=0;
  for(const track of tracks){
    counts[track.kind]=(counts[track.kind]??0)+1;
    keys+=track.keys.length;
    if(!kind||track.kind!==kind||target!==null&&track.target!==target)continue;
    const item={target:track.target,locked:!!track.locked,count:track.keys.length};
    if(frame!==null)item.key=track.keys.find(k=>k.frame===Number(frame))??null;
    rows.push(item);
  }
  const {world,...settings}=paint.renderLighting??{};
  if(world){
    const {hdr,...params}=world;
    settings.world=params;
    if(hdr)settings.hdrWidth=Math.round(Math.sqrt(hdr.length*3/8));
  }
  return {project,revision,animation:{start,end,fps,counts,keys,...(kind?{kind,rows}:{})},lighting:settings};
}
