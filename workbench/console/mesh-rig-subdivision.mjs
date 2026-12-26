// Match the face-varying stencil in subdivision::refine_creased. Adjacent
// faces may intentionally carry different values on the same welded edge.
export function refineRigRows(clip,{name,subdivision,count,widths},checkRows,conflict){
  const levels=Math.abs(subdivision),factor=4**levels;
  const first=widths&&new Uint32Array(count),size=widths&&new Uint32Array(count);
  let start=0,total=0;
  for(const n of widths??[]){
    first.fill(start,start,start+n);size[start]=n;start+=n;
  }
  function remap(record,key){
    const old=record?.[key];
    if(!old)return;
    const shape=key==='deltas',fallback=shape?[0,0,0]:record.weight??0;
    const equal=shape?(a,b)=>a.every((v,i)=>v===b[i]):(a,b)=>a===b;
    const midpoint=shape?(a,b)=>a.map((v,i)=>(v+b[i])*.5):(a,b)=>(a+b)*.5;
    function refine(rows,level){
      const out={};
      let entries=0,last=-1;
      function put(row,value){
        if(equal(value,fallback))return;
        checkRows(total+(++entries));
        out[row]=shape?value.slice():value;
      }
      // Only visit faces touched by this sparse binding. Numeric object keys
      // are enumerated in ascending order, so each face is visited once.
      for(const key of Object.keys(rows)){
        const row=Number(key);
        const base=!level&&first?first[row]:row-row%4;
        if(base===last)continue;
        last=base;
        const n=!level&&size?size[base]:4;
        const value=i=>rows[base+i]??fallback;
        let center=shape?[0,0,0]:0;
        for(let i=0;i<n;i++){
          const v=value(i);
          if(shape)for(let k=0;k<3;k++)center[k]+=v[k];
          else center+=v;
        }
        center=shape?center.map(v=>v/n):center/n;
        for(let i=0;i<n;i++){
          const child=4*(base+i),v=value(i);
          put(child,v);
          put(child+1,midpoint(v,value((i+1)%n)));
          put(child+2,center);
          put(child+3,midpoint(v,value((i+n-1)%n)));
        }
      }
      return out;
    }
    // The first corner of every child is the exact original binding. When
    // reducing levels, regenerate all other rows and check for hand edits.
    const coarse=subdivision<0?{}:old;
    for(const key of Object.keys(old)){
      const row=Number(key);
      if(!Number.isSafeInteger(row)||row<0||row>=count*(subdivision<0?factor:1))conflict();
      if(subdivision<0&&row%factor===0)coarse[row/factor]=old[key];
    }
    let fine=coarse;
    for(let i=0;i<levels;i++)fine=refine(fine,i);
    if(subdivision<0){
      for(const i of Object.keys(old))if(!equal(old[i],fine[i]??fallback))conflict();
      for(const i of Object.keys(fine))if(!Object.hasOwn(old,i))conflict();
    }
    record[key]=subdivision<0?coarse:fine;
    total+=Object.keys(record[key]).length;
    checkRows(total);
  }
  for(const bone of clip.bones??[])remap(bone.object===name?bone:bone.bindings?.[name],'weights');
  for(const shape of clip.shapes??[])if(shape.object===name)remap(shape,'deltas');
}
