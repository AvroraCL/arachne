import {keyId} from './animation-keys.mjs';
import {frameOffsetText} from './animation-navigation.mjs';

// Keep spacing intact at a hard limit (lens angle, opacity, scale, ...).
// Build once for the entire grab, including selected keys outside the view.
export function curveMove(track,ids,index,limits,frame){
  if(!track||!ids.size||!limits)return null;
  const [,,min,max]=limits;
  let low=-Infinity,high=Infinity;
  const values=new Map();
  for(const k of track.keys){
    const id=keyId(track,k.frame,index);
    if(!ids.has(id))continue;
    const value=k.values[index];
    low=Math.max(low,min-value);
    high=Math.min(high,max-value);
    values.set(id,value);
    if(values.size===ids.size)break;
  }
  const initial=values.get(keyId(track,frame,index));
  if(initial==null||values.size!==ids.size)return null;
  // Imported keys can lie beyond the inspector's normal slider range.
  // Do not force them to jump when moving horizontally.
  return {initial,index,values,low:Math.min(0,low),high:Math.max(0,high)};
}

export function valueMove(move,delta){
  if(!move||!delta)return;
  const offset=Math.min(move.high,Math.max(move.low,delta));
  if(offset)return move.initial+offset;
}

export function moveOptions({n,next,duplicate,value,curve}){
  const options={offset:next-n,duplicate};
  if(value==null||!curve)return options;
  options.index=curve.index;
  if(curve.values.size===1)options.value=value;
  else options.valueOffset=value-curve.initial;
  return options;
}

export function typedDelta(text,key,vertical,preview){
  if(!vertical)return frameOffsetText(text,key,preview);
  if(/^\d$/.test(key)&&text.length<16)return text+key;
  if((key==='.'||key===',')&&!text.includes('.'))return text+'.';
  if(key==='-'||key==='Backspace')return frameOffsetText(text,key,preview);
  if(key==='ArrowUp'||key==='ArrowDown')return String(Number((preview+(key==='ArrowUp'?1:-1)).toFixed(8)));
  return null;
}

export const partialDelta=t=>t==='-'||t==='.'||t==='-.';

export function moveStatus(d,count){
  const x=d.next-d.n,y=d.value==null?0:d.value-d.curve.initial;
  const sign=v=>v>0?'+':'';
  const op=(d.duplicate?'复制':'移动')+'  '+count+' 项    ';
  const frame=(d.axisLock==='x'?'X ':'')+sign(x)+(d.axisLock!=='y'&&d.typed||x)+' 帧';
  if(!d.curve)return op+frame;
  const delta=sign(y)+Number(y.toFixed(5));
  const change='Y '+(d.axisLock==='y'&&d.typed&&!d.limited?d.typed:delta);
  const text=d.axisLock==='y'?change:frame+(y?'    '+change:'');
  return op+text+(d.limited?'    已到范围边界':'');
}
