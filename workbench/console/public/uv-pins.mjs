// Pin sets are local editing aids. Keep them out of the project history,
// material payload, and globally shared workspace presets.
import {encodeBase64Block} from './uv-selection-geometry.mjs';

const change='arachne-uv-pins-change';
export function pinStorageKey(project,material,set){
  return 'arachne-uv-pins-v1:'+JSON.stringify([project,material,set]);
}

// Sparse selections are cheaper as IDs. Dense selections use one bit per
// vertex so that pinning every vertex does not fill the workspace store.
export function encodePins(topology,count,pins){
  if(!pins.size)return null;
  if(pins.size*40<count)return JSON.stringify({topology,count,ids:[...pins]});
  const bits=new Uint8Array(Math.ceil(count/8));
  for(const id of pins)bits[id>>3]|=1<<(id&7);
  return JSON.stringify({topology,count,bits:bits.toBase64?bits.toBase64():encodeBase64Block(bits)});
}
export function decodePins(raw,topology,count){
  if(raw==null)return new Set();
  const record=JSON.parse(raw);
  if(record?.topology!==topology||record?.count!==count)return null;
  if(Array.isArray(record.ids)){
    if(record.ids.length>count||record.ids.some(i=>!Number.isSafeInteger(i)||i<0||i>=count))throw Error();
    return new Set(record.ids);
  }
  const size=Math.ceil(count/8);
  if(typeof record.bits!=='string'||record.bits.length!==4*Math.ceil(size/3))throw Error();
  const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(record.bits):Uint8Array.from(atob(record.bits),c=>c.charCodeAt(0));
  if(bytes.length!==size||count%8&&bytes.at(-1)>>>(count%8))throw Error();
  const result=new Set();
  for(let i=0;i<count;i++)if(bytes[i>>3]&(1<<(i&7)))result.add(i);
  return result;
}

export function watchUVPins(signal,onChange){
  let target;
  function read(){
    let pins,note='';
    try{
      const {key,topology,count}=target;
      pins=decodePins(localStorage.getItem(key),topology,count);
      if(!pins)note='网格拓扑已变化，未套用旧固定点';
    }catch{note='无法读取本机 UV 固定点';}
    onChange(pins??new Set(),note);
  }
  // Other windows notify through storage. Multiple UV views within a
  // window share one storage area and need an explicit local notification.
  window.addEventListener('storage',event=>{
    if(target&&(event.key===target.key||event.key===null))read();
  },{signal});
  window.addEventListener(change,event=>{
    if(target&&event.detail?.key===target.key&&event.detail!==target)read();
  },{signal});
  return {
    detach(){target=null;},
    bind(project,material,set,topology,count){
      if(!project||!material||!topology){target=null;return;}
      target={key:pinStorageKey(project,material,set),topology,count};
      read();
    },
    save(pins){
      if(!target)return '没有可验证的网格，固定点仅本次有效';
      const {key,topology,count}=target;
      try{
        const raw=encodePins(topology,count,pins);
        if(raw===null)localStorage.removeItem(key);
        else localStorage.setItem(key,raw);
      }catch{return '本机存储写入失败，切换前请重试保存固定点';}
      window.dispatchEvent(new CustomEvent(change,{detail:target}));
      return '';
    }
  };
}
