import {placement} from './wt-audit.mjs';
import {inspectSurface} from './wt-surface-check.mjs';
import {densityMap,reviewDDS} from './wt-quality.mjs';
import {vehicleTarget} from './vehicle-texture-source.mjs';

// Only wt-assets exposes a matched embedded colour source. Keep the
// game's default export scale out of the generic material editor.
export function sourceExportSize(ref){
  if(!ref?.colorLoaded||!ref.colorSize)return;
  try{return vehicleTarget(ref.colorSize);}catch{return;}
}
// Coordinates are wt-assets GLB coordinates (+X forward, +Y up).
export const width=960,height=600;
export const patterns=['部件蒙版','轮圈','环形刻度','轴向色带','板面贴合','检查已有蒙版','成品 DDS 复核'];
export const views=['右侧','左侧','正面','背面','顶部','底部'];
// wt-assets meshes use metres. A merged chassis often contains hundreds of
// disconnected heads and catches. Names alone cannot identify those parts.
function hardwareClass(count,length,width,depth){
  if(count<6||length<.006||depth<.001)return 0;
  // Thin round caps and wider, low-profile catches need enough geometry
  // to distinguish them from simple plate fragments and graphic cards.
  if((length<=.095&&width>=length*.68&&depth>=length*.09)||
     (count>=24&&length<=.105&&width>=length*.85&&depth>=length*.035))return 1;
  if(width>=.009&&((length<=.24&&width<=length*.58&&depth<=width*.95)||
     (count>=24&&length<=.20&&width<=length*.65&&width>=length*.45&&depth<=width*.45)))return 2;
  return 0;
}
const hardwareLabels=[undefined,'紧固件候选','铰链或卡扣候选'];
export function hardwareCandidate({size,count}){
  return hardwareLabels[hardwareClass(count,...size)];
}
export function identifyHardware(engine,parts){
  check(engine.assist_hardware,'请刷新并更新战雷计算内核');
  const n=engine.assist_hardware(),ptr=engine.assist_output(14);
  check(n&&ptr,'当前纹理集没有可分析的网格');
  const rows=new Uint32Array(engine.memory.buffer,ptr,6*n),sizes=new Float32Array(rows.buffer,ptr,rows.length);
  const counts=parts.map(()=>[0,0]);
  for(let i=0;i<rows.length;i+=6){
    const type=hardwareClass(rows[i+1],sizes[i+2],sizes[i+3],sizes[i+4]);
    rows[i+5]=type;
    if(type)counts[rows[i]][type-1]++;
  }
  return {counts,n,ptr,allowed:[]};
}
function sharedFasteners(engine,table){
  check(engine.assist_fitting_groups,'请刷新并更新战雷计算内核');
  const ptr=engine.assist_fitting_groups();
  if(!ptr)return {unavailable:true,groups:[],conflicts:[]};
  const rows=new Uint32Array(engine.memory.buffer,table.ptr,6*table.n);
  const pairs=new Uint32Array(engine.memory.buffer,ptr,2*table.n);
  const byLeader=new Map(),conflicts=[];
  for(let i=0;i<table.n;i++){
    const leader=pairs[i*2],part=rows[i*6];
    if(!leader)continue;
    if(leader===0xffffffff){conflicts.push({part,id:i+1});continue;}
    if(!byLeader.has(leader))byLeader.set(leader,{part,texels:pairs[i*2+1],members:[]});
    byLeader.get(leader).members.push(i+1);
  }
  return {groups:[...byLeader.values()],conflicts};
}
function allowFittings(engine,table,ids,allowed){
  // WASM may grow while baking. Never retain a typed view between draws.
  const rows=new Uint32Array(engine.memory.buffer,table.ptr,6*table.n);
  for(const id of table.allowed)rows[(id-1)*6+5]&=~4;
  table.allowed=[];
  for(const id of new Set(allowed)){
    check(Number.isInteger(id)&&id>0&&id<=table.n,'小件选择已失效');
    const at=(id-1)*6;
    if(!ids.has(rows[at])||!rows[at+5])continue;
    rows[at+5]|=4;
    table.allowed.push(id);
  }
}
const check=(ok,message)=>{if(!ok)throw Error(message);};
function input(engine,length){
  const ptr=engine.assist_buffer(length);
  check(ptr,'模型数据过大');
  return new Uint32Array(engine.memory.buffer,ptr,length);
}
// Loading another slot invalidates component ids and all WASM buffer offsets.
const currentScene=new WeakMap();
export function inventory(engine,regions,slot,protectedNames=[]){
  const size=regions.targets(slot,false)[0],parts=[],keep=new Set(protectedNames);
  currentScene.delete(engine);
  check(engine.assist_init(...size),'贴图尺寸无效');
  regions.geometry(slot,({id,name,positions,uv,indices,active,same,protected:guarded})=>{
    const n=positions.length/3;
    const buf=input(engine,n*5+indices.length),f=new Float32Array(buf.buffer,buf.byteOffset,buf.length);
    const part=parts[id]??={id,name,min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity],active:false};
    if(active)part.active=true;
    for(let i=0;i<n;i++){
      for(let j=0;j<3;j++){
        const value=positions[i*3+j];
        f[i*5+j]=value;
        if(active){part.min[j]=Math.min(part.min[j],value);part.max[j]=Math.max(part.max[j],value);}
      }
      f[i*5+3]=uv?.[2*i]??0;f[i*5+4]=uv?.[2*i+1]??0;
    }
    buf.set(indices,n*5);
    check(engine.assist_mesh(id,(active?1:0)|(same?2:0)|(keep.has(name)||guarded?4:0),n),'部件索引、坐标或 UV 无效，无法生成蒙版');
  });
  for(const p of parts){
    if(!p?.active)continue;
    p.protected=keep.has(p.name);
    p.center=p.min.map((m,i)=>(m+p.max[i])/2);
    p.size=p.min.map((m,i)=>p.max[i]-m);
    const [x,y,z]=p.size;
    const longest=Math.max(x,y,z);
    const round=Math.min(x,y)>.94*Math.max(x,y);
    p.wheel=round&&z<x*1.1&&x>.22&&p.center[1]<1.35&&Math.abs(p.center[2])>z*.5;
    p.axis=p.wheel?2:p.size.indexOf(longest);
    p.barrel=!p.wheel&&x>4*Math.max(y,z)&&Math.min(y,z)>.7*Math.max(y,z)&&p.center[1]>1;
    p.label=p.wheel?'轮组候选':p.barrel?'管状候选':longest<.55?'小件':'部件';
  }
  // Preserve anonymous part names. Matching is a suggestion, never an edit.
  for(const p of parts){
    if(!p?.active||p.label!=='小件'||Math.abs(p.center[2])<.3)continue;
    if(parts.some(q=>q?.active&&q!==p&&q.size.every((n,j)=>Math.abs(n-p.size[j])<.01)&&
      q.center.every((n,j)=>Math.abs((j===2?-n:n)-p.center[j])<.02)))p.label='对称小件';
  }
  const scene={parts,size};
  currentScene.set(engine,scene);
  return scene;
}
export function similar(parts,seed){
  return parts.filter(p=>p.active&&p.label===seed.label&&p.size.every((n,i)=>
    Math.abs(n-seed.size[i])<=Math.max(.003,Math.max(n,seed.size[i])*(p.wheel ? (i===2 ? .32 : .035) : .08))));
}
export function patternFrame(part,axis){
  const k=axis<0?part.axis:axis,s=part.size;
  return [k,Math.max(.00001,Math.max(s[(k+1)%3],s[(k+2)%3])/2),Math.max(.00001,s[k])];
}
export function panelImage(engine,w,h,pixels){
  check(Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&w<=4096&&h<=4096&&pixels?.length===4*w*h,'图像尺寸无效');
  const ptr=engine.assist_image(w,h);
  check(ptr,'无法分配贴图');
  new Uint8Array(engine.memory.buffer,ptr,pixels.length).set(pixels);
}
export function render(engine,scene,{selected,kind,axis,center,band,count,view,shared,front,focus,color,point=null,angle=35,zoom=100,offsetX=0,offsetY=0,rotation=0,aa=true,overlay=0,photo=false,existing=null,probe=false,crop=null,guard=false,lineMm=5,dds=null,marked=true,hardware=0,allow=[],subject=null}){
  const {parts,size}=scene;
  if(kind>=5||probe)hardware=0;
  check([0,1,3].includes(hardware),'小件保护模式无效');
  if(kind===6){
    check(dds?.marks?.length===size[0]*size[1]&&dds?.rgba?.length===4*size[0]*size[1],'请选择成品颜色 DDS');
    // Reuse the projection buffers in place. No depth or UV arrays leave this worker.
    kind=4;probe=true;front=shared=guard=false;point=null;
  }else{
    dds=null;
  }
  check(Number.isFinite(lineMm)&&lineMm>=.1&&lineMm<=1000,'线宽应在 0.1 至 1000 mm 之间');
  const ids=new Set(selected);
  check(ids.size&&selected.every(i=>parts[i]?.active),'请选择当前纹理集中的部件');
  let fittings=null,fittingGroups=null;
  if(hardware){
    check(currentScene.get(engine)===scene,'纹理集已切换，请重新选择部件');
    const table=scene.hardware??=identifyHardware(engine,parts);
    if(kind===0&&table.counts.some(([fasteners])=>fasteners>0)){
      const scan=table.scan??=sharedFasteners(engine,table);
      const groups=scan.groups.filter(g=>ids.has(g.part));
      fittingGroups={groups,unavailable:scan.unavailable,conflicts:scan.conflicts.filter(g=>ids.has(g.part)).map(g=>g.id)};
      // A visible-only pass can cut a shared footprint. Do not apply a
      // group exception there, or carry it into patterned projections.
      const requested=new Set(allow);
      for(const {members} of groups){
        if(!members.some(id=>requested.has(id)))continue;
        for(const id of members)front?requested.delete(id):requested.add(id);
      }
      allow=[...requested];
    }
    allowFittings(engine,table,ids,allow);
    const classes=table.counts;
    fittings={fasteners:0,catches:0};
    for(const id of ids){
      fittings.fasteners+=classes[id][0];
      if(hardware&2)fittings.catches+=classes[id][1];
    }
  }
  check(patterns[kind]&&views[view]&&[-1,0,1,2].includes(axis)&&Number.isInteger(count)&&count>0&&count<=128&&
    Number.isFinite(center)&&center>=0&&center<=100&&Number.isFinite(band)&&band>0&&band<=100&&/^#[0-9a-f]{6}$/i.test(color),'请检查装饰参数');
  const inspect=kind===4||kind===5,chart=inspect&&point!=null;
  if(subject!=null){
    check(kind===4&&photo&&!probe&&Array.isArray(subject)&&subject.length===4&&
      subject.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&subject[0]<subject[2]&&subject[1]<subject[3]&&
      Number.isFinite(rotation)&&Math.abs(rotation)<=180,'请在原图上重新框选五官');
    check(engine.assist_subject,'请刷新并更新战雷计算内核');
    check(currentScene.get(engine)===scene&&engine.assist_hardware(),'纹理集已切换，请重新选择部件');
  }
  check((!probe||inspect&&!chart)&&(!crop||probe&&crop.length===3&&crop.every(Number.isFinite)),'预检参数不兼容');
  const points=Array.isArray(point)?point:[point];
  check(!chart||(points.length&&points.length<=16&&points.every(i=>Number.isInteger(i)&&i>=0&&i<width*height)&&
    [angle,zoom,offsetX,offsetY,rotation].every(Number.isFinite)),'请在模型上选择 1 至 16 个落点');
  if(kind===5)check(existing?.length===size[0]*size[1],'请选择原始蒙版');
  const buf=input(engine,parts.length*10+(chart?5+points.length:crop?3:0)),floats=new Float32Array(buf.buffer,buf.byteOffset,buf.length);
  buf.fill(0);
  for(const p of parts){
    if(!p)continue;
    const i=p.id*10;
    buf[i]=+ids.has(p.id);
    const [direction,radius,len]=p.active?patternFrame(p,axis):[0,1,1];
    floats.set(p.center??[0,0,0],i+1);buf[i+4]=direction;
    floats.set([radius,len,center/100,band/100,kind===3?1:count],i+5);
  }
  if(chart){
    buf.set(points,parts.length*10);
    floats.set([angle,zoom/100,offsetX/100,offsetY/100,rotation],parts.length*10+points.length);
  }
  if(crop)floats.set(crop,parts.length*10);
  const limit=guard&&kind===4?2000/lineMm:0;
  check(engine.assist_draw_detail,'请刷新并更新战雷计算内核');
  const flags=+shared+2*(front&&kind!==5)+4*focus+8*inspect+16*aa+32*probe+(crop?64:0)+(hardware<<7)+(subject?512:0);
  if(!engine.assist_draw_detail(view,chart?4:inspect?0:kind,flags,limit)){
    if(hardware&&engine.assist_protected_pick())throw Error('落点在受保护的小件上，请重选板面。要单独上色，可调整「小件保护」。');
    throw Error(chart?'落点重复或没有可投射的连续面，请调整落点或最大折角':'投影面积过大或模型坐标异常');
  }
  // The subject scan can grow WASM memory. Bind views only after it returns.
  const report=subject?engine.assist_subject(...subject,rotation):0;
  if(subject)check(report,'五官检查需要有效的原图');
  const mem=engine.memory.buffer,n=width*height,[w,h]=size;
  const mask=new Uint8Array(mem,engine.assist_output(0),w*h);
  const objects=new Uint32Array(mem,engine.assist_output(1),n);
  const texels=new Uint32Array(mem,engine.assist_output(2),n);
  const shade=new Uint8Array(mem,engine.assist_output(3),n);
  const depth=new Float32Array(mem,engine.assist_output(6),n),behind=new Uint8Array(mem,engine.assist_output(7),n);
  if(inspect&&!engine.assist_view_scale)throw Error('请刷新并更新战雷计算内核');
  const risk=inspect?new Uint8Array(mem,engine.assist_output(10),n):null;
  if(dds)return reviewDDS({ids:objects.slice(),texels,behind,risk},dds,width,height,marked);
  const scale=inspect?engine.assist_view_scale():0;
  const occlusionDepth=inspect?new Float32Array(mem,engine.assist_output(12),n):null;
  const density=inspect?new Float32Array(mem,engine.assist_output(13),n):null;
  if(probe)return {scale,density:density.slice(),occlusionDepth:occlusionDepth.slice(),risk:risk.slice(),under:new Uint32Array(mem,engine.assist_output(9),n).slice(),ids:objects.slice(),depth:depth.slice(),texels:texels.slice(),behind:behind.slice()};
  const coverage=kind===5?existing:new Uint8Array(mem,engine.assist_output(4),w*h);
  const atlasPtr=chart&&kind===4&&photo?engine.assist_output(5):0;
  if(chart&&photo)check(atlasPtr,'请重新选择图案');
  const atlas=atlasPtr?new Uint8Array(mem,atlasPtr,w*h*4):null;
  const drag=atlas?{risk:risk.slice(),overlay,xy:new Float32Array(mem,engine.assist_output(8),n*2).slice(),shade:shade.slice(),valid:new Uint8Array(n)}:null;
  const footprint=inspect?new Uint8Array(n):null;
  const rgba=new Uint8ClampedArray(n*4),rgb=color.slice(1).match(/../g).map(v=>parseInt(v,16));
  let covered=0,pixels=0,overlap=0,mirror=0,protectedPixels=0,blocked=0;
  for(let i=0;i<mask.length;i++){
    const b=mask[i];if(!(b&1))continue;
    if(b&128){pixels++;if(coverage[i]>=128)covered++;}
    if(b&4)overlap++;
    if((b&24)===24)mirror++;
    if(b&32)protectedPixels++;
    if(b&64)blocked++;
  }
  const amber=[253,155,57],red=[244,78,82],blue=[78,145,220],gray=[143,148,156],dark=[69,72,78];
  for(let i=0;i<n;i++){
    if(!objects[i])continue;
    const b=mask[texels[i]]??0;
    const t=texels[i];
    if(inspect){
      if(drag)drag.valid[i]=b&32?2:b&4&&!shared?4:b&64&&front?8:1;
      const eligible=!chart||(b&128)!==0;
      const alpha=eligible&&(chart||kind===5)?(coverage[t]??0):0;
      footprint[i]=alpha;
      const base=b&32?blue:b&4?amber:chart&&kind===5&&eligible?red:gray,light=.32+shade[i]/275;
      for(let j=0;j<3;j++){
        const src=atlas?atlas[4*t+j]:rgb[j];
        rgba[4*i+j]=(base[j]+((src??0)-base[j])*alpha/255)*light;
      }
      rgba[i*4+3]=255;
      continue;
    }
    const ink=texels[i]===0xffffffff||!ids.has(objects[i]-1)?dark:b&32?blue:b&128?rgb:
      !(b&1)?gray:(b&24)===24?red:b&4?amber:gray;
    const light=.32+shade[i]/275;
    for(let j=0;j<3;j++)rgba[4*i+j]=(ink===rgb?gray[j]+(rgb[j]-gray[j])*coverage[t]/255:ink[j])*light;
    rgba[4*i+3]=255;
  }
  const audit=inspect?inspectSurface(width,height,objects,depth,behind,footprint,rgba,overlay,risk):null;
  if(inspect){
    const [x,y,rw,rh]=new Uint32Array(mem,engine.assist_output(11),4);
    audit.rejected=engine.assist_rejected();
    if(overlay===4)audit.density=densityMap({ids:objects,density,behind},rgba,lineMm);
    const rect=(x,y,w,h)=>w&&h?{x,y,w,h,widthMm:Math.round(1000*w/scale),heightMm:Math.round(1000*h/scale)}:null;
    audit.clear=rect(x,y,rw,rh);
    if(report){
      const values=new Uint32Array(mem,report,17);
      audit.areas=[0,4,8].map(i=>rect(...values.subarray(i,i+4))).filter(Boolean);
      audit.clear=audit.areas[0]??null;
      if(chart){
        const [samples,unsafe,complete,ink,split]=values.subarray(12);
        const reason=!samples?'五官框在板面外':split?'五官跨越不同物体':unsafe?'五官碰到接缝、遮挡或风险区':
          !complete?'五官框未完整落在安全区':!ink?'框内没有可见图案':'';
        audit.subject={samples,unsafe,reason};
        if(reason)pixels=0;
      }
    }
    Object.assign(audit,placement(width,height,{ids:objects,depth,occlusionDepth,behind,risk,scale},footprint,overlay===1?rgba:null));
  }
  if(inspect&&overlay===3){
    for(let i=0;i<n;i++){
      if(!objects[i])continue;
      const unsafe=risk[i];
      const tint=unsafe?[255,62,90]:[35,204,175],amount=unsafe ? .63 : .18;
      for(let j=0;j<3;j++)rgba[4*i+j]+=(tint[j]-rgba[4*i+j])*amount;
    }
  }
  if(kind===5&&chart)audit.panel={covered,eligible:pixels};
  if(kind===5||inspect&&!chart||audit?.rejected)pixels=0;
  const fittingIds=hardware&&!chart?new Uint32Array(mem,engine.assist_output(15),n).slice():null;
  return {mask,coverage,atlas,audit,drag,rgba,objects:objects.slice(),pixels,overlap,mirror,protectedPixels,blocked,fittings,fittingIds,fittingGroups};
}
