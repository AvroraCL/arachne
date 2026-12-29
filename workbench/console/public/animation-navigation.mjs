import {hasChannel} from './animation-keys.mjs';

const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
// Keep fractional view coordinates. Only authoring and seeking snap to frames.
const viewLimit=1_000_000;
function windowAt(first,width){
  const start=clamp(first,-viewLimit,viewLimit-width);
  return {start,end:start+width};
}
// Key and marker moves accept the same signed, whole-frame displacement.
// null denotes a key that does not change the current input or preview.
export function frameOffsetText(typed,key,preview){
  if(/^\d$/.test(key)&&typed.replace('-','').length<6)return typed+key;
  if(key==='-')return typed.startsWith('-')?typed.slice(1):'-'+typed;
  if(key==='Backspace')return typed.slice(0,-1);
  if(key==='ArrowLeft'||key==='ArrowRight')return String(preview+(key==='ArrowLeft'?-1:1));
  return null;
}

export function fitWindow(clip){
  const width=Math.max(8,(clip.end-clip.start)*1.12);
  return windowAt((clip.start+clip.end-width)/2,width);
}
export function frameWindow(clip,range,factor,anchor){
  const width=range.end-range.start;
  if(width<=0)return frameWindow(clip,fitWindow(clip),factor,anchor);
  const next=clamp(width/factor,2,viewLimit);
  return windowAt(range.start+(width-next)*anchor,next);
}
export function moveWindow(_clip,range,offset){
  return windowAt(range.start+offset,range.end-range.start);
}

export function centerFrame(range,frame){
  const width=range.end-range.start;
  return windowAt(frame-width/2,width);
}

// The editor has already projected the selection onto visible, editable
// channels. For Frame All, locked keys still matter. Sorted tracks only
// require their endpoints, even for a dense baked clip.
export function keyWindow(range,tracks,axis,ids){
  let start=Infinity,end=-Infinity;
  if(ids){
    for(const id of ids){
      const frame=JSON.parse(id)[2];
      start=Math.min(start,frame);
      end=Math.max(end,frame);
    }
  }else for(const {keys} of tracks){
    if(!keys.length)continue;
    const first=axis==null?keys[0]:keys.find(k=>hasChannel(k,axis));
    if(!first)continue;
    const last=axis==null?keys.at(-1):keys.findLast(k=>hasChannel(k,axis));
    start=Math.min(start,first.frame);
    end=Math.max(end,last.frame);
  }
  if(start>end)return null;
  if(start===end)return centerFrame(range,start);
  const width=Math.max(2,(end-start)*1.12);
  return windowAt((start+end-width)/2,width);
}
