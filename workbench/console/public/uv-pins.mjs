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
// Keep the previous field readable by older workbenches. Additional verified
// layouts are flat, newest first. A new edit after undo drops its abandoned branch.
function pinRecords(raw){
  const {previous,older,...current}=JSON.parse(raw);
  return [current,...previous?[previous]:[],...Array.isArray(older)?older:[]];
}
export function storePinTransfer(storage,key,raw,record,before,limit){
  const records=pinRecords(raw);
  const start=records.findIndex(row=>row.topology===before);
  if(start<0)throw Error('缺少原固定点');
  const history=records.slice(start,start+limit);
  const original=history.length;
  for(;;){
    const [previous,...older]=history;
    try{
      storage.setItem(key,JSON.stringify({...record,previous,older:older.length?older:undefined}));
      return history.length===original?'':'本机存储空间不足，仅保留最近的固定点记录';
    }catch(error){
      if(error.name!=='QuotaExceededError'||!history.length)throw error;
      history.length=Math.floor(history.length/2);
    }
  }
}
export function decodePins(raw,topology,count){
  if(raw==null)return new Set();
  const record=pinRecords(raw).find(row=>row?.topology===topology);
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

export function watchUVPins(signal,onChange,historyLimit){
  let target;
  function read(transfer){
    let pins,note='';
    try{
      const {key,topology,count}=target;
      const raw=localStorage.getItem(key);
      pins=decodePins(raw,topology,count);
      if(!pins&&transfer){
        // Never transfer a stale snapshot over a concurrent pin edit.
        const previous=decodePins(raw,transfer.before.pinTopology,transfer.before.points.length);
        if(previous&&previous.size===transfer.pins.size&&[...previous].every(id=>transfer.pins.has(id))){
          pins=transferAtlasPins(transfer.before.layout,transfer.after,previous);
          if(pins){
            const record=JSON.parse(encodePins(topology,count,pins));
            note=storePinTransfer(localStorage,key,raw,record,transfer.before.pinTopology,historyLimit());
            window.dispatchEvent(new CustomEvent(change,{detail:target}));
          }
        }
      }
      if(!pins)note='网格拓扑已变化，未套用旧固定点';
    }catch{note=pins?'本机存储写入失败，重新编号的固定点仅本次有效':'无法读取本机 UV 固定点';}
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
    bind(project,material,set,topology,count,transfer){
      if(!project||!material||!topology){target=null;return;}
      target={key:pinStorageKey(project,material,set),topology,count};
      read(transfer);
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

// The atlas engine can leave complete charts stationary. A pinned corner
// protects every island that uses it, including point-only contacts.
export function pinnedCharts({layout,pins}){
  if(!pins?.size)return;
  let base=0,count=0;
  const fixed=layout.map(({vertices,corners,islands})=>{
    const ids=new Set();
    for(let i=0;i<corners.length;i++)if(pins.has(base+corners[i]))ids.add(islands[Math.floor(i/3)]);
    count+=ids.size;
    base+=vertices.length;
    return ids;
  });
  const movable=layout.map(({islands},i)=>[...new Set(islands)].filter(id=>!fixed[i].has(id)));
  return {
    count,
    selection(chosen){
      if(!chosen)return movable;
      return chosen.map((ids,i)=>ids.filter(id=>!fixed[i].has(id)));
    }
  };
}

// Run only after the corresponding protected atlas write. Projection can
// renumber UV IDs, but must not change the mesh corners or any pinned UV.
export function transferAtlasPins(before,after,pins){
  if(before.length!==after.length)return;
  let aBase=0,bBase=0;
  const remap=new Map();
  for(let p=0;p<before.length;p++){
    const a=before[p],b=after[p];
    if(a.node!==b.node||a.primitive!==b.primitive||a.corners.length!==b.corners.length)return;
    for(let i=0;i<a.corners.length;i++){
      if(a.aliases[a.indices[i]]!==b.aliases[b.indices[i]])return;
      const old=aBase+a.corners[i];
      if(!pins.has(old))continue;
      const next=bBase+b.corners[i];
      if(remap.has(old)&&remap.get(old)!==next)return;
      const [u,v]=a.vertices[a.corners[i]],[x,y]=b.vertices[b.corners[i]];
      if(u!==x||v!==y)return;
      remap.set(old,next);
    }
    aBase+=a.vertices.length;
    bBase+=b.vertices.length;
  }
  const result=new Set(remap.values());
  if(result.size!==pins.size)return;
  return result;
}
