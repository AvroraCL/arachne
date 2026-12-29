import {hasChannel,keyId} from './animation-keys.mjs';
import {editFrame} from './animation-edit.mjs';

// Match the native gesture limits while retaining the exact first and last
// sample. No recorder buffers are allocated during normal timeline edits.
export function traceTimeline(drag,frame,value,now=performance.now()){
  const {path,values}=drag.trace;
  if(frame===path.at(-1)[1]&&(!values||value===values.at(-1)))return;
  if(path.length>=1024){
    drag.trace.path=path.filter((_,i)=>!(i%2));
    if(values)drag.trace.values=values.filter((_,i)=>!(i%2));
  }
  drag.trace.path.push([Math.min(120000,Math.round(now-drag.started)),frame]);
  drag.trace.values?.push(value);
}

export function keyGesture(drag,ids,view,index){
  // First matching row is the grabbed key, even for a multi-track selection.
  const anchor=keyId(drag.t,drag.n,drag.axis);
  const rows=[...ids],i=rows.indexOf(anchor);
  if(i>0)rows.unshift(...rows.splice(i,1));
  const {path,values}=drag.trace;
  return {op:'drag',target:'timeline.keys',writes:1,
    value:{kind:'keys',selected:rows.map(id=>JSON.parse(id)),view,index,path,
      value:drag.value,values:drag.value==null?undefined:values}};
}

// The Rust planner has checked the script shape. Resolve identities again in
// the live project before modifying selection or presenting a cursor.
export function resolveKeyGesture({path,selected,index,value,values,view=value==null?'sheet':'graph'},clip,groups){
  const ids=new Set(),from=path[0][1],at=path.at(-1)[1];
  let anchor;
  for(const [kind,target,n,axis] of selected){
    const track=clip.tracks.find(t=>t.kind===kind&&t.target===target);
    const key=track?.keys.find(k=>k.frame===n);
    if(!key||track.locked||axis!=null&&(!hasChannel(key,axis)||axis>=key.values.length))
      throw Error('关键帧不存在或轨道已锁定');
    if(view==='graph'&&(axis!==index||!groups[kind]?.some(([,i])=>i===index)))
      throw Error('曲线通道与录制不符');
    if(n===from&&!anchor)anchor={track,key,axis};
    ids.add(keyId(track,n,axis));
  }
  if(!anchor||path.some(([,frame])=>frame!==editFrame(frame)))throw Error('关键帧范围不符');
  if(value!=null){
    const [,,lo,hi]=groups[anchor.track.kind].find(([,i])=>i===index);
    const initial=anchor.key.values[index];
    if(values&&Math.abs(values[0]-initial)>1e-7*Math.max(1,Math.abs(initial)))
      throw Error('关键帧起始值与录制不符');
    if(value<lo||value>hi||at===from&&value===initial)throw Error('关键帧数值不符');
  }
  return {ids,anchor,from,at,view};
}
