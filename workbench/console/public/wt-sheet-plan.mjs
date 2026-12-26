import {identifyHardware,inventory} from './wt-assist-core.mjs';

// ABI with wt_sheet.rs. Class 0 is paper. Never infer a paint mask from the sheet.
export const PANEL=1,KEEP=2,WHEEL=3,GUN=4,HARDWARE=5,TRACK=6;
export function sheetRole(part){
  const {name,size:[x,y,z],wheel,barrel,protected:keep}=part;
  if(keep)return KEEP;
  if(/track|caterpillar|履带/i.test(name))return TRACK;
  if(wheel)return WHEEL;
  if(/(?:gun[_ -]?barrel|cannon|炮管|身管)/i.test(name)||barrel&&x>1.5&&Math.abs(part.center[2])<.4)return GUN;
  if(Math.max(x,y,z)<.32||/antenna|aerial|smoke|machinegun|天线|烟雾/i.test(name))return HARDWARE;
  return PANEL;
}
export function sheetScene(engine,regions,slot,protectedNames){
  const keep=new Set(protectedNames);
  const all={
    targets:()=>[[1,1]],
    geometry:(_,visit)=>regions.geometry(slot,m=>{
      const guarded=/(?:track|(?:^|_)net(?:ting|_|$)|glass|履带|网布|玻璃)/i.test(m.material??'');
      visit({...m,active:true,same:false,uv:null,protected:guarded});
    })
  };
  const {parts}=inventory(engine,all,slot);
  if(!parts.length)throw Error('没有可排版的原始部件');
  identifyHardware(engine,parts);
  const min=[Infinity,Infinity,Infinity],max=min.map(()=>-Infinity);
  for(const p of parts){
    p.protected=keep.has(p.name);
    p.role=sheetRole(p);
    for(let j=0;j<3;j++){
      min[j]=Math.min(min[j],p.min[j]);
      max[j]=Math.max(max[j],p.max[j]);
    }
  }
  const spans=max.map((v,j)=>v-min[j]);
  if(spans[0]<.5||Math.max(...spans)>100||spans[0]<spans[2])throw Error('请检查模型单位和朝向，车头应沿 +X');
  const scale=1960/Math.max(...spans);
  return {parts,min,max,scale};
}

export function sheetView(engine,scene,view,aspect){
  const {parts,min,max,scale}=scene,top=view===4;
  const axis=top?2:1;
  const span=Math.ceil((max[axis]-min[axis])*scale)+88;
  const w=top?span:2048,h=top?2048:span;
  const center=(min[0]+max[0])*scale/2;
  const x0=top?44-min[2]*scale:w/2+(view===1?center:-center);
  const y0=top?h/2+center:44+max[1]*scale;
  const addr=engine.assist_buffer(parts.length);
  if(!addr||!engine.assist_sheet)throw Error('请更新战雷计算内核');
  new Uint32Array(engine.memory.buffer,addr,parts.length).set(parts.map(p=>p.role));
  const ptr=engine.assist_sheet(view,w,h,scale,x0,y0,aspect);
  if(!ptr)throw Error('三视图计算失败，请检查模型与五官框比例');
  const data=new Uint8Array(engine.memory.buffer,ptr,4*w*h).slice();
  const rects=new Uint32Array(engine.memory.buffer,ptr+data.length,64);
  const list=offset=>Array.from({length:8},(_,i)=>{
    const [x,y,width,height]=rects.subarray(offset+4*i,offset+4*i+4);
    return {x,y,w:width,h:height};
  }).filter(r=>r.w&&r.h);
  const wheels=top?[]:parts.filter(p=>p.role===WHEEL&&p.center[2]*(view===1?-1:1)>0)
    .map(p=>({x:x0+(view===1?-1:1)*p.center[0]*scale,y:y0-p.center[1]*scale,r:Math.min(...p.size.slice(0,2))*scale/2}));
  // Longitudinal distances always increase towards the nose.
  let rear=top?h:w,front=0;
  for(let i=0;i<w*h;i++)if(data[4*i]===PANEL){
    const x=top?h-1-Math.floor(i/w):view===1?w-1-i%w:i%w;
    rear=Math.min(rear,x);front=Math.max(front,x);
  }
  return {w,h,view,scale,data,wheels,rear,front,faces:list(0),titles:list(32)};
}

export function faceAspect(art,box){
  if(!Array.isArray(box)||box.length!==4||!box.every(v=>v>=0&&v<=1&&Number.isFinite(v))||
     !(box[2]>box[0]&&box[3]>box[1])||!art.width||!art.height)throw Error('请先框住双眼和嘴');
  return (box[2]-box[0])*art.width/((box[3]-box[1])*art.height);
}
const midX=r=>r.x+r.w/2,midY=r=>r.y+r.h/2;
const roofStation=(height,r)=>height-midY(r);
const near=(a,b,gap)=>Math.abs(midX(a)-midX(b))<(a.w+b.w)/2+gap&&Math.abs(midY(a)-midY(b))<(a.h+b.h)/2+gap;
function inscribe(r,ratio){
  const h=Math.min(r.h-2,(r.w-2)/ratio),w=ratio*h;
  return {x:midX(r)-w/2,y:midY(r)-h/2,w,h};
}
export function arrange(sheet,aspect,ratio,alternative=0,partner,options={}){
  const {faces,titles,scale,view}=sheet;
  const top=view===4;
  const subjects=faces.map(r=>inscribe(r,aspect)).filter(r=>Math.min(r.w,r.h)>=Math.max(18,scale*.095));
  const labels=titles.map(r=>inscribe(r,ratio)).filter(r=>r.h>=14);
  const pairs=[];
  const match=(a,b)=>!b?0:top?Math.max(0,1-Math.abs(roofStation(sheet.h,a)-midX(b))/scale)
    :Math.max(0,1-Math.hypot(midX(a)+midX(b)-sheet.w,midY(a)-midY(b))/scale);
  const opposite=options.opposite?.titles.map(r=>inscribe(r,ratio)).filter(r=>r.h>=14);
  function affinity(t,u){
    return match(t,u)*Math.min(t.h,u.h)/Math.max(t.h,u.h);
  }
  for(const face of subjects){
    const rank=t=>Math.min(1,t.h/(scale*.35))+(opposite?
      Math.max(0,...opposite.map(r=>affinity(t,r)))*.6:.7*match(t,partner?.title))
      +(Math.abs(midY(t)-midY(face))>scale*.5 ? .18 : 0);
    const available=labels.filter(t=>!near(face,t,.11*scale)).sort((a,b)=>rank(b)-rank(a));
    const title=available[0];
    const score=face.h/scale+match(face,partner?.face)*(top ? .18 : .45)+(title ? .3+.12*rank(title) : 0);
    pairs.push({face,title,score});
  }
  pairs.sort((a,b)=>b.score-a.score);
  const {face,title}=pairs[alternative%(pairs.length||1)]??{title:labels[0]};
  const aux=options.subtitle===false?null:titles.map(r=>inscribe(r,8)).filter(r=>r.h>=11&&[face,title].every(b=>!b||!near(r,b,.1*scale)))
    .sort((a,b)=>b.h-a.h+scale*.4*(match(b,partner?.aux)-match(a,partner?.aux)))[0];
  const stamp=!options.code?null:titles.map(r=>inscribe(r,3.3)).filter(r=>r.h>=16&&[face,title,aux].every(b=>!b||!near(r,b,.18*scale)))
    .sort((a,b)=>b.h-a.h+scale*.35*(match(b,partner?.stamp)-match(a,partner?.stamp)))[0];
  const notes=[];
  if(!face)notes.push('无足够五官空间');
  if(!title)notes.push('主字需手排');
  if(options.subtitle!==false&&!aux)notes.push('副字需手排');
  if(options.code&&!stamp)notes.push('编号需手排');
  return {face,title,aux,stamp,notes,top,choices:pairs.length};
}

// The largest rectangle on one side need not have a usable counterpart.
// Compare complete triplets before rasterizing any artwork.
export function planTriplet(sheets,aspect,ratio,variant=0,options={}){
  const [left,right,roof]=sheets;
  if(left?.view!==1||right?.view!==0||roof?.view!==4)throw Error('缺少左侧、右侧或俯视图');
  const side=k=>arrange(left,aspect,ratio,k,null,{...options,opposite:right});
  const first=side(0);
  const plans=[];
  for(let k=0;k<Math.max(first.choices,1);k++){
    const a=k?side(k):first;
    const b=arrange(right,aspect,ratio,0,a,options);
    const c=arrange(roof,aspect,ratio,0,b,options);
    const layouts=[a,b,c];
    const size=layouts.reduce((sum,p)=>sum+(p.face?.h??0)+.4*(p.title?.h??0),0);
    const missing=layouts.reduce((sum,p)=>sum+(!p.face?3:0)+(!p.title?1:0),0);
    const mismatch=crossCheck(layouts.map((layout,i)=>({layout,scale:sheets[i].scale,canvas:{width:sheets[i].w,height:sheets[i].h}})));
    plans.push({layouts,score:size/left.scale-missing-.25*mismatch.length});
  }
  plans.sort((a,b)=>b.score-a.score);
  return plans[variant%plans.length].layouts;
}

export function crossCheck(outputs){
  const [left,right,top]=outputs;
  const notes=[];
  const shift=(l,r)=>Math.abs(midX(l)+midX(r)-left.canvas.width)/left.scale;
  for(const [key,name] of [['face','五官'],['title','主字'],['band','炮管']]){
    const a=key==='band'?left.band:left.layout[key],b=key==='band'?right.band:right.layout[key];
    if(a&&b&&(shift(a,b)>.35||Math.abs(midY(a)-midY(b))>left.scale*.2||Math.max(a.h,b.h)>Math.min(a.h,b.h)*1.35))
      notes.push('左右'+name+'位置或大小差异较大');
  }
  if(right.layout.face&&top.layout.face&&Math.abs(midX(right.layout.face)-roofStation(top.canvas.height,top.layout.face))>top.scale*.85)
    notes.push('俯视与侧面主像相距较远');
  if(right.band&&(!top.band||Math.abs(midX(right.band)-roofStation(top.canvas.height,top.band))>top.scale*.08))
    notes.push('俯视炮管分段需核对');
  return notes;
}

// Measure the barrel silhouette, including guns merged with their breech.
// Only place a word inside a contiguous band visible along its whole width.
export function barrelBand({w,h,data,scale,view}){
  const top=view===4,length=top?h:w,breadth=top?w:h;
  const columns=[];
  let peak=0;
  for(let x=0;x<length;x++){
    let len=0,best=0,y0=0;
    for(let y=0;y<breadth;y++){
      const pixel=top?(h-1-x)*w+y:y*w+x;
      len=data[4*pixel]===GUN?len+1:0;
      if(len>best){best=len;y0=y-len+1;}
    }
    if(best>scale*.45)best=0;
    columns.push([y0,y0+best]);peak=Math.max(peak,best);
  }
  if(peak<12)return;
  let band,start=0,a=0,b=breadth;
  for(let x=0;x<length;x++){
    const [lo,hi]=columns[x];
    a=Math.max(a,lo);b=Math.min(b,hi);
    if(b-a<.8*peak){start=x;a=lo;b=hi;}
    if(b-a>=.8*peak&&x-start>peak*1.12&&(!band||x-start+1>band.w))
      band={x:start,y:a,w:x-start+1,h:b-a};
  }
  return band;
}

// Intersect the visible drum extents in world X; avoid a longer colour
// sleeve on top where the base of the barrel is less occluded.
export function sharedBands(sheets){
  const bands=sheets.map(barrelBand);
  const ranges=bands.map((b,i)=>b&&(sheets[i].view===1?
    [sheets[i].w-b.x-b.w,sheets[i].w-b.x]:[b.x,b.x+b.w]));
  if(ranges.some(r=>!r))return bands.map(()=>null);
  const x=Math.max(...ranges.map(r=>r[0])),end=Math.min(...ranges.map(r=>r[1]));
  if(end-x<Math.max(22,...bands.map(b=>b.h)))return bands.map(()=>null);
  return bands.map((b,i)=>sheets[i].view===4?
    {x:b.y,y:sheets[i].h-end,w:b.h,h:end-x}:
    {...b,x:sheets[i].view===1?sheets[i].w-end:x,w:end-x});
}
