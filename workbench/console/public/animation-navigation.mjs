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

// Reserve a full line of text per tick, and align the scale to 0 instead
// of the changing ends of a fitted curve. Generate by index, not by adding
// fractional intervals which can repeat a tick near the upper edge.
export function curveTicks(min,max,height){
  const span=max-min;
  if(!(height>0&&span>0&&Number.isFinite(span)))return [];
  const target=span*18/Math.max(18,height);
  const power=Math.floor(Math.log10(target)),unit=10**power;
  const factor=[1,2,2.5,5,10].find(k=>k*unit>=target)??10;
  const step=factor*unit,digits=Math.max(0,Math.min(12,(factor===2.5?1:0)-power));
  const first=Math.ceil(min/step-1e-9),last=Math.floor(max/step+1e-9);
  const ticks=[];
  for(let i=0;i<=last-first&&i<=height/18;i++){
    const value=Number(((first+i)*step).toFixed(digits));
    ticks.push({value,label:String(value)});
  }
  if(!ticks.length){
    const value=Number(((min+max)/2).toFixed(digits+1));
    ticks.push({value,label:String(value)});
  }
  return ticks;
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
