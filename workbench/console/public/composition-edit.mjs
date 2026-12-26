import {duration,layout,keyTime,localTime,sourceRange,sourceRate} from './composition-project.mjs';

const clamp=(n,a,b)=>Math.max(a,Math.min(n,b));
export const itemLength=item=>item.duration??(item.end-item.start+1);
export function activeItem(project,frame,selected){
  if(project.layers.includes(selected)&&frame>=selected.start&&frame<=selected.end)return selected;
  return layout(project).find(c=>frame>=c.start&&frame<=c.end)?.shot??
    project.layers.findLast(l=>frame>=l.start&&frame<=l.end);
}

// Keys stay in their authored time domain. Retiming changes only the mapping,
// so even a one-frame hold can be stretched back without coalescing keys.
export function retime(shot,length){
  const span=shot.keySpan??(shot.duration-1)*(shot.keyStep??1);
  shot.keyOffset??=0;
  shot.keySpan=span||Math.max(0,length-1);
  shot.keyStep=length>1?shot.keySpan/(length-1):shot.keyStep??1;
  shot.duration=length;
}
export function writeKey(item,local,values){
  const time=keyTime(item,local);
  const key=item.keys.find(k=>Math.abs(k.frame-time)<1e-8);
  if(key)Object.assign(key,values);
  else{
    item.keys.push({frame:time,...values});
    item.keys.sort((a,b)=>a.frame-b.frame);
  }
}

// Ripple clips after the cut. Preserve the length of a tail caption when
// shortening the sequence, even for a non-ripple edit or an older archive.
export function fitLayers(project,previous,cut=Infinity){
  const total=duration(project),delta=total-previous;
  for(const layer of project.layers){
    const span=Math.min(total,layer.end-layer.start+1);
    const shift=layer.start>=cut?delta:0;
    let start=layer.start+shift,end=layer.end+shift;
    if(layer.start<cut&&layer.end>=cut)end+=delta;
    if(end>=total||start>=total){start=total-span;end=total-1;}
    else if(start<0||end<start){start=clamp(start,0,total-span);end=start+span-1;}
    layer.start=start;layer.end=end;
  }
}

function slice(item,from,to){
  const length=itemLength(item);
  if(to<=from)throw Error('片段至少保留一帧');
  if(item.duration!==undefined){
    const [a]=sourceRange(item),rate=sourceRate(item);
    item.sourceRange=[Math.max(item.start,a+from*rate),Math.min(item.end+1,a+to*rate)];
    item.duration=to-from;
  }else{
    if(item.mask!=='none'){
      const [a,b]=item.maskRange??[0,1];
      item.maskRange=[a+(b-a)*from/length,a+(b-a)*to/length];
    }
    item.end=item.start+to-1;item.start+=from;
  }
  item.keyOffset=keyTime(item,from);
  item.keyStep??=1;
  delete item.keySpan;
}
// A split references the same immutable image until either half is replaced.
export function releaseImage(project,assets,id){
  if(id&&!project.layers.some(layer=>layer.asset===id))delete assets[id];
}
export function splitItem(project,item,local){
  const shot=project.shots.includes(item),list=shot?project.shots:project.layers;
  const length=itemLength(item);
  if(!list.includes(item)||local<=0||local>=length)throw Error('请把播放头放在片段内部');
  const right=structuredClone(item);
  if(shot){
    // The incoming transition belongs to the original boundary.
    if(item.scene){
      right.splitGroup=item.splitGroup??=crypto.randomUUID();
      delete right.transition;delete right.transitionFrames;
    }else right.transition='cut';
  }
  slice(right,local,length);slice(item,0,local);
  list.splice(list.indexOf(item)+1,0,right);
  return right;
}

// Limits are output-frame deltas from the original left or right edge.
// Negative deltas extend the left edge or shorten the right edge.
export function trimLimits(project,item,left){
  const n=itemLength(item),total=duration(project);
  if(project.layers.includes(item))return left?[-item.start,n-1]:[1-n,total-1-item.end];
  const [a,b]=sourceRange(item),rate=sourceRate(item);
  const extra=left?a-item.start:item.end+1-b;
  const handles=Math.min(100000-total,Math.floor(extra/rate+1e-7));
  return left?[-handles,n-1]:[1-n,handles];
}
export function trimItem(project,item,left,delta){
  const d=clamp(delta,...trimLimits(project,item,left));
  if(d)slice(item,left?d:0,itemLength(item)+(left?0:d));
  return d;
}

export function snapEdge(project,item,position,playhead,tolerance,width=0){
  const targets=[playhead,0,duration(project)];
  function marks(other,start,end){
    if(other!==item)targets.push(start,end+1);
    for(const key of other.keys){
      const at=start+Math.round(localTime(other,key.frame));
      if(at>=start&&at<=end)targets.push(at);
    }
  }
  for(const {shot,start,end} of layout(project))marks(shot,start,end);
  for(const layer of project.layers)marks(layer,layer.start,layer.end);
  let best=position,distance=tolerance;
  for(const at of targets)for(const edge of [at,at-width])if(Math.abs(edge-position)<=distance){
    best=edge;distance=Math.abs(edge-position);
  }
  return best;
}
