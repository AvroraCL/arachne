import {sampleAnimation} from './paint-delivery-options.mjs';
// A time can hold several independent components. Full keys stay compatible
// with the original project format. Always edit a copy before one history write.
export const blankClip=()=>({start:1,end:120,fps:24,tracks:[]});
export const indices=k=>k.channels??k.values.map((_,i)=>i);
export const hasChannel=(k,i)=>i==null||!k.channels||k.channels.includes(i);
export const keyId=(t,n,i)=>JSON.stringify([t.kind,t.target,n,i??null]);
const find=(clip,t)=>clip.tracks.find(x=>x.kind===t.kind&&x.target===t.target);
function subset(k,channels){
  const out={...k,channels:[...channels].sort((a,b)=>a-b)};
  if(out.curves)out.curves=Object.fromEntries(Object.entries(out.curves).filter(([i])=>channels.includes(+i)));
  return out;
}
export function putKey(t,k,overwrite=false){
  const old=t.keys.find(o=>o.frame===k.frame);
  if(!old){t.keys.push(k);t.keys.sort((a,b)=>a.frame-b.frame);return;}
  const updated=indices(k);
  if(!overwrite&&indices(old).some(i=>updated.includes(i)))throw Error('目标位置已有关键帧');
  const merged=new Set([...indices(old),...updated]);
  if(merged.size===k.values.length)delete old.channels;
  else old.channels=[...merged].sort((a,b)=>a-b);
  for(const i of updated){
    old.values[i]=k.values[i];
    if(old.curves)delete old.curves[i];
    if(k.curves?.[i])(old.curves??={})[i]=k.curves[i];
    else if(k.interpolation!==old.interpolation)(old.curves??={})[i]={mode:k.interpolation==='orbit'?'smooth':k.interpolation};
  }
}
export function splitKeys(clip,selection,copy=false){
  const next=structuredClone(clip),picked=[];
  for(const t of next.tracks){
    const keep=[];
    for(const k of t.keys){
      const all=selection.has(keyId(t,k.frame));
      const take=indices(k).filter(i=>all||selection.has(keyId(t,k.frame,i)));
      if(!take.length){keep.push(k);continue;}
      if(t.locked&&!copy)throw Error('轨道已锁定');
      const rest=indices(k).filter(i=>!take.includes(i));
      picked.push({kind:t.kind,target:t.target,key:all?k:subset(k,take)});
      if(copy)keep.push(k);
      else if(rest.length)keep.push(subset(k,rest));
    }
    t.keys=keep;
  }
  return {next,picked};
}
export function arrangeKeys(clip,selection,{clipboard,offset=0,scale=1,pivot=0,remove=false,value,index}={}){
  const {next,picked}=clipboard?{next:structuredClone(clip),picked:clipboard}:splitKeys(clip,selection);
  const selected=new Set();
  if(!remove)for(const p of picked){
    const t=find(next,p);
    if(!t||t.locked)throw Error('目标轨道已锁定或不存在');
    const k=structuredClone(p.key);
    k.frame=Math.round(pivot+(k.frame-pivot)*scale+offset);
    if(!Number.isFinite(k.frame)||k.frame<0||k.frame>100000)throw Error('关键帧超出范围');
    if(value!=null)k.values[index]=value;
    putKey(t,k);
    for(const i of k.channels??[null])selected.add(keyId(t,k.frame,i));
  }
  next.tracks=next.tracks.filter(t=>t.keys.length);
  return {next,selected};
}
export function channelKey(clip,target,key,channels,rest){
  const next=structuredClone(clip);
  let t=find(next,target);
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
