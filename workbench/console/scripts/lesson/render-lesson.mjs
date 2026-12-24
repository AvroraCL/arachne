#!/usr/bin/env node
/**
 * Thin native-frame tutorial compositor. Visual geometry/color concepts transcribed
 * from eghrhegpe / Blender-Ai-Motion-Studio, commit 0543c06c, engine/cut.py,
 * engine/render_plan.py, engine/op_hud.py and engine/themes/studio.json (MIT).
 * Copyright (c) 2026 eghrhegpe. MIT source notice: BAMS-MIT-LICENSE.txt.
 * No course art, frames, fonts or proprietary workbench assets are embedded.
 * The caller supplies real render frames and factual action cues.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {overlay as sharedOverlay} from './lesson-visuals.mjs';
// In Arachne workbench/console/scripts: normal require('sharp') resolves the
// existing 0.35.x package. Optional absolute module folder for isolated tests.
const require=createRequire(import.meta.url);
const sharp=require(process.env.LESSON_SHARP||'sharp');
const W=1440,H=810,S=960;
const C={background:'#0c1419',panel:'#121d23',primary:'#79e3d1',secondary:'#9bafb6',text:'#f4f7f5',
  accent:'#ffb460',rule:'#32424a',capDone:'#19272e',capIdle:'#24343c',capPress:'#865b33',underline:'#79451e',onAccent:'#0c1419'};
const fontFamily=process.env.LESSON_FONT_FAMILY||'Noto Sans CJK SC, Microsoft YaHei, PingFang SC, sans-serif';
const safe=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[m]));
const color=s=>safe(s);
const box=(x,y,w,h,fill,r=0,stroke='none',sw=1)=>w>0&&h>0?
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${color(fill)}" stroke="${color(stroke)}" stroke-width="${sw}"/>`:'';
const est=(s,n)=>Array.from(String(s)).reduce((v,c)=>v+(c.charCodeAt(0)>255?.99:c===' '?.3:.58)*n,0);
function fittedText(input,start,width,min=8){
  let s=String(input??''),n=start;
  if(width){
    while(n>min&&est(s,n)>width)n--;
    if(est(s,n)>width){let a=Array.from(s);while(a.length&&est(a.join('')+'…',n)>width)a.pop();s=a.join('')+'…';}
  }
  return [s,n];
}
const text=(x,y,input,n,fill=C.text,anchor='start',bold=true,width,min)=> {
  const [s,sz]=fittedText(input,n,width,min);
  if(!s)return '';
  return `<text x="${x}" y="${y}" fill="${color(fill)}" font-family="${safe(fontFamily)}" font-weight="${bold?700:400}" font-size="${sz}" dominant-baseline="central" text-anchor="${anchor}">${safe(s)}</text>`;
};
const line=(p,col,w=3)=>`<polyline points="${p}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const svg=body=>Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`);
const normalizedKeys=f=>(f.keys??[]).map(k=>typeof k==='string'?{key:k,label:''}:k);
function panel(course,f){
  const keys=normalizedKeys(f),active=f.active??-1,age=f.cue_age_ms??200,dy=Math.round(5*Math.max(0,1-age/(5*1000/30)));
  const count=`${String(f.step).padStart(2,'0')}  /  ${f.total}`;
  const progress=f.progress??(f.step-1+Math.max(0,active+1)/Math.max(1,keys.length))/f.total;
  let out=box(960,0,480,H,C.panel)+text(1002,85,`${course.title}    /    ${f.chapter??course.chapter??'建模练习'}`,19,C.primary,'start',true,394-est(count,19)-12,13)
      +text(1396,85,count,19,C.secondary,'end')+box(1002,119,394,3,C.rule)
      +box(1002,119,Math.round(394*Math.max(0,Math.min(1,progress))),3,C.primary)
      +text(1000,201,f.title??'操作',39,C.text,'start',true,400,22);
  const gap=Math.min(108,(810-56-322)/Math.max(1,keys.length-1));
  for(const [j,k] of keys.entries()){
    const lit=j===active,past=j<active,y=322+Math.round(j*gap),off=lit?dy:0;
    out+=box(1001,y-35,151,76,lit?C.capPress:C.capDone,12)+box(1001,y-36+off,151,71,lit?C.accent:C.capIdle,12)
      +text(1077,y+off,k.key,34,lit?C.onAccent:past?C.primary:C.secondary,'middle',true,131,13)
      +text(1174,y,k.label,23,lit?C.text:C.secondary,'start',lit,221,12);
    if(lit&&k.typed){
      const [label,n]=fittedText(k.key,34,131,13),last=Array.from(label).at(-1)??'',right=1077+est(label,n)/2;
      out+=box(right-est(last,n),y+23+off,est(last,n),3,C.underline,1);
    }
    if(past)out+=line(`978,${y} 984,${y+6} 994,${y-6}`,C.primary);
  }
  return out;
}
function status(f){
  let out=box(0,0,960,52,'#1b1e24')+text(26,26,'Arachne',25,C.text,'start',true,150);
  out+=text(166,26,f.mode??'',19,C.secondary,'start',true,240);
  let x=405;
  for(const key of ['selection','axis']){
    if(!f[key])continue;
    const s=(key==='axis'?'坐标：':'选区：')+f[key],w=Math.min(244,Math.ceil(est(s,18))+22);
    out+=box(x,9,w,34,key==='axis'?'#314554':'#29343d',5)+text(x+11,26,s,18,key==='axis'?'#9bdbf7':C.text,'start',true,w-22);x+=w+8;
  }
  return out;
}
function axisMarkers(f){
  return (f.cameraAxes??[]).map(a=>{
    const x=a.x*S,y=a.y*H,c={X:'#e86578',Y:'#92cf63',Z:'#66b3ff'}[a.axis]??C.secondary;
    return `<circle cx="${x}" cy="${y}" r="13" fill="${c}"/>`+text(x,y,a.axis,17,C.onAccent,'middle');
  }).join('');
}
function hud(f){
  const h=f.hud;if(!h)return '';
  const age=Math.max(0,f.cue_age_ms??200)/1000*30,fresh=Math.max(0,1-age/7),
    dy=Math.round(3*Math.max(0,1-age/6)),grow=Math.round(3*fresh),accent=h.confirm?'#7fe3a6':C.accent;
  let r='';
  if(fresh)r+=`<rect x="${22-grow}" y="${64-grow}" width="${268+2*grow}" height="${88+2*grow}" rx="${15+grow}" fill="none" stroke="${accent}" stroke-width="2" stroke-opacity="${.63*fresh}"/>`;
  r+=`<rect x="22" y="64" width="268" height="88" rx="14" fill="#11161d" fill-opacity=".93" stroke="${accent}" stroke-opacity="${.31+.51*fresh}" stroke-width="2"/>`;
  r+=box(35,79-dy+4,76,58,'#080b0f',10)+box(35,79-dy,76,58,accent,10)
    +text(73,108-dy,h.key,30,C.onAccent,'middle',true,60,11)
    +text(123,91,h.title,17,C.text,'start',true,157,11)
    +text(123,121,h.status,15,h.confirm?'#d6f0de':'#9faab9','start',false,157,11);
  return r;
}
function popup(f){
  const b=f.bubble;if(!b)return '';
  const rows=(b.rows??[]).slice(0,8),height=50+40*rows.length;
  let [x,y]=b.position??[279,252];x=Math.min(730,Math.max(10,x));y=Math.min(H-height-10,Math.max(60,y));
  let out=box(x,y,220,height,'#1b1d21',9)+text(x+18,y+25,b.title,18,C.secondary,'start',true,184);
  rows.forEach((entry,j)=>{
    const row=typeof entry==='string'?{text:entry}:entry,ry=y+45+40*j;
    if(row.active)out+=box(x+6,ry,208,37,'#37699d',5);
    out+=text(x+18,ry+18,row.text,20,C.text,'start',true,184);
  });
  return out;
}
function cursor(f){
  if(!f.cursor)return '';
  const [x,y]=f.cursor.map((v,i)=>Math.round(v*(i?H:S)));
  return `<path d="M${x} ${y}l15 25 5 -10 9 -2Z" fill="#f4f7f5" stroke="#101418" stroke-width="2"/>`;
}
function heroSvg(course,spec,ending){
  const title=spec.title??course.title,n=Math.min(115,Math.floor(540/Math.max(1,Array.from(title).length)));
  return `<defs><linearGradient id="shade"><stop stop-color="${C.background}"/><stop offset=".3" stop-color="${C.background}" stop-opacity=".82"/><stop offset=".7" stop-color="${C.background}" stop-opacity=".22"/><stop offset="1" stop-color="${C.background}" stop-opacity="0"/></linearGradient></defs><rect x="480" y="0" width="360" height="810" fill="url(#shade)"/>`
    +box(82,124,42,5,C.primary)+text(82,173,`ARACHNE    /    建模练习     ${course.number??'01'}`,22,C.primary,'start',true,560)
    +text(76,314,title,n,C.text,'start',true,540,20)
    +text(82,435,ending?(spec.closing??'建模完成'):(spec.subtitle??'从基础几何体开始'),38,C.text,'start',true,580,20)
    +text(84,519,spec.description??(ending?'原工程可继续编辑':'跟着亮起的操作提示'),22,C.secondary,'start',false,600,14)
    +text(84,694,spec.footer??'实际 Arachne 操作 · 原模型保留',19,C.secondary,'start',false,600);
}
async function source(base,spec,w,h){
  let pipe=sharp(path.resolve(base,spec.image));
  if(spec.crop){const [l,t,r,b]=spec.crop;pipe=pipe.extract({left:l,top:t,width:r-l,height:b-t});}
  // Use the source border for letterbox colour, then fit the full geometry.
  const original=await pipe.removeAlpha().png().toBuffer();
  return sharp(original).resize(w,h,{fit:'contain',background:'#262b32'}).png().toBuffer();
}
function validateFrame(f){
  if(!f?.image||!Number.isSafeInteger(f.step)||!Number.isSafeInteger(f.total)||f.step<1||f.step>f.total)
    throw Error('invalid frame step or image');
  if(f.crop&&(!Array.isArray(f.crop)||f.crop.length!==4||!f.crop.every(Number.isSafeInteger)||f.crop[0]<0||f.crop[1]<0||f.crop[2]<=f.crop[0]||f.crop[3]<=f.crop[1]))throw Error('invalid crop');
  const keys=normalizedKeys(f),active=f.active??-1;
  if(keys.length>6||!Number.isInteger(active)||active<-1||active>=keys.length&&active!==-1||keys.some(k=>!k||typeof k.key!=='string'||k.key.length>128))throw Error('invalid key rows');
  for(const v of [f.progress,f.cue_age_ms])if(v!=null&&!Number.isFinite(v))throw Error('invalid cue timing');
  if(f.cursor&&(!Array.isArray(f.cursor)||f.cursor.length!==2||!f.cursor.every(v=>Number.isFinite(v)&&v>=0&&v<=1)))throw Error('invalid cursor');
  if(f.cameraAxes&&(!Array.isArray(f.cameraAxes)||f.cameraAxes.length>3||f.cameraAxes.some(a=>!['X','Y','Z'].includes(a.axis)||![a.x,a.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))))throw Error('invalid camera axes');
  if(f.bubble?.position&&(!Array.isArray(f.bubble.position)||f.bubble.position.length!==2||!f.bubble.position.every(Number.isFinite)))throw Error('invalid popup position');
}
async function legacyComposed(base,course,f,hero,ending,width){
  if(!hero)validateFrame(f);
  const top=hero||f.stage_has_status?0:52,left=hero?480:0;
  const native=await source(base,f,960,H-top);
  const overlay=hero?heroSvg(course,f,ending):
    (f.stage_has_status?'':status(f))+axisMarkers(f)+panel(course,f)+hud(f)+popup(f)+cursor(f);
  const full=await sharp({create:{width:W,height:H,channels:3,background:C.background}})
      .composite([{input:native,left,top},{input:svg(overlay),left:0,top:0}]).png().toBuffer();
  return sharp(full).resize(width,Math.round(width*9/16)).removeAlpha().raw().toBuffer();
}
// Default is the common V8 overlay; the old fixed-panel layout remains explicit
// compatibility mode only. A new semantic field must not create a second HUD.
async function composed(base,course,f,hero,ending,width){
  if(course.layout==='legacy-panel')return legacyComposed(base,course,f,hero,ending,width);
  if(!hero)validateFrame(f);
  const src=sharp(path.resolve(base,f.image)),met=await src.metadata(),crop=f.crop??[0,0,met.width,met.height];
  const cw=crop[2]-crop[0],ch=crop[3]-crop[1],scale=Math.min(W/cw,H/ch),left=(W-cw*scale)/2,top=(H-ch*scale)/2;
  const project=pt=>{
    if(!Array.isArray(pt)||pt.length!==2||pt.some(x=>!Number.isFinite(x)||x<0||x>1))return null;
    const x=pt[0]*met.width-crop[0],y=pt[1]*met.height-crop[1];
    if(x<0||x>cw||y<0||y>ch)return null;
    return [left+x*scale,top+y*scale];
  };
  const anchors={active:project(f.selectionAnchors?.active),source:project(f.selectionAnchors?.source)};
  const keys=normalizedKeys(f),proven=['recorded','verified-equivalent'].includes(f.keyEvidence)&&!!f.keyProof;
  const visual={title:course.title,credit:'',theme:course.chapter??'Arachne · 原生教学',intro:course.hero?.subtitle??'成品预览',outro:course.hero?.description??'原生终态'};
  const timeline=course.frames,frameIndex=Math.max(0,timeline.indexOf(f)),idx=f._visualFrameIndex??frameIndex;
  const chapters=timeline.flatMap((frame,i)=>i===0||frame.step!==timeline[i-1].step?[{phase:frame.step,start:i,label:frame.title??''}]:[]);
  let extraSvg='';
  // Existing explicit UI annotations retain their factual meaning. They are
  // projected from source coordinates; absence of a spatial witness draws
  // no invented object or cursor target.
  if(!hero){
    for(const a of f.cameraAxes??[]){const q=project([a.x,a.y]);if(q){const c={X:'#e86578',Y:'#92cf63',Z:'#66b3ff'}[a.axis]??C.secondary;extraSvg+=`<circle cx="${q[0]}" cy="${q[1]}" r="13" fill="${c}"/>`+text(q[0],q[1],a.axis,17,C.onAccent,'middle');}}
    const cur=project(f.cursor);if(cur)extraSvg+=`<path d="M${cur[0]} ${cur[1]}l15 25 5 -10 9 -2Z" fill="#f4f7f5" stroke="#101418" stroke-width="2"/>`;
    // If caller explicitly provides HUD or menu rows, keep them readable as
    // transient notation, not as evidence of an actual native control.
    if(f.hud)extraSvg+=`<g transform="translate(0,130)">${hud(f)}</g>`;
    if(f.bubble){const p=f.bubble.position?project([f.bubble.position[0]/S,f.bubble.position[1]/H]):null;
      extraSvg+=popup({...f,bubble:{...f.bubble,position:p??[32,220]}});
    }
  }
  const cue=proven?'':keys.map(k=>k.key+(k.label?' '+k.label:'')).join('  ');
  const selected=f.activeLabel??(f.selection&&f.selection!=='阶段快照'?f.selection:null);
  const status=proven?(f.keyEvidence==='recorded'?'真实操作':'已验证等效操作'):(f.command?'原生命令 · 非按键':'操作提示 · 未证实物理按键');
  const view={kind:hero?(ending?'hero':'intro'):'work',index:idx,phase:f.step,active:anchors.active&&selected?selected:null,source:anchors.source&&f.sourceLabel?f.sourceLabel:null,
    activeLabel:selected?'当前选中 · '+selected:null,sourceLabel:f.sourceLabel?'源件 · '+f.sourceLabel:null,cueIndex:f.active??0,confirmed:(f.active??-1)===keys.length-1&&proven,
    op:hero?null:{title:f.title??'操作',status,keys:proven?keys.map(k=>k.key):[],cue,value:!anchors.active&&selected?'选中 · '+selected:''},extraSvg};
  const native=await source(base,f,W,H),over=sharedOverlay(view,{anchors},{W,H,frames:timeline,fps:course.fps??8,chapters,visual});
  const full=await sharp(native).composite([{input:over,left:0,top:0}]).png().toBuffer();
  return sharp(full).resize(width,Math.round(width*9/16)).removeAlpha().raw().toBuffer();
}
export async function renderLesson({manifest,output,width=720,quality=84,includeHero=true,still=null,framesDir=null}){
  if(!Number.isInteger(width)||width<480||width>1440||!Number.isFinite(quality)||quality<1||quality>100)throw Error('invalid output options');
  const doc=JSON.parse(await fs.readFile(manifest,'utf8')),base=path.dirname(manifest),height=Math.round(width*9/16);
  if(!doc.title||!Array.isArray(doc.frames)||!doc.frames.length||doc.frames.length>160)throw Error('expected bounded evidence frame list');
  await fs.stat(output).then(()=>{throw Error('output already exists');},e=>{if(e.code!=='ENOENT')throw e;});
  if(still!=null){
    const raw=await composed(base,doc,doc.frames[still],false,false,width);
    await sharp(raw,{raw:{width,height,channels:3}}).png().toFile(output);
    return {sourceFrames:1,width,height};
  }
  const count=doc.frames.length+(includeHero&&!doc.frames.some(f=>f.type==='hero')&&doc.hero?.image?2:0);
  if(width*height*3*count>256*1024**2)throw Error('frame buffer exceeds 256 MiB, split lesson');
  const buffers=[],durations=[],cache=new Map(),pngCache=new Map();
  if(framesDir)await fs.mkdir(framesDir,{recursive:false});
  let bytes=0;
  const push=async(f,hero,ending,ms)=>{
    f={...f,_visualFrameIndex:Math.min(doc.frames.length-1,buffers.length)};
    if(!Number.isFinite(ms)||ms<20||ms>60000)throw Error('invalid frame duration');
    const key=JSON.stringify([hero,ending,...['image','crop','stage_has_status','title','chapter','step','total','keys','active','mode','selection','axis','cameraAxes','hud','bubble','cursor','cue_age_ms','progress','subtitle','closing','description','footer','selectionAnchors','activeLabel','sourceLabel','keyEvidence','keyProof','command','_visualFrameIndex'].map(k=>f[k])]);
    let data=cache.get(key);if(!data){data=await composed(base,doc,f,hero,ending,width);cache.set(key,data);}bytes+=data.length;
    if(bytes>256*1024**2)throw Error('frame buffer exceeds 256 MiB, split lesson');
    if(framesDir){
      let png=pngCache.get(data);if(!png){png=await sharp(data,{raw:{width,height,channels:3}}).png({compressionLevel:3}).toBuffer();pngCache.set(data,png);}
      await fs.writeFile(path.join(framesDir,`frame-${String(buffers.length).padStart(3,'0')}.png`),png);
    }
    buffers.push(data);durations.push(Math.round(ms));
  };
  const explicit=doc.frames.some(f=>f.type==='hero');
  if(includeHero&&!explicit&&doc.hero?.image)await push(doc.hero,true,false,doc.hero.intro_ms??500);
  for(const f of doc.frames){
    if(f.type==='hero'&&includeHero)await push({...doc.hero,...f,title:f.hero_title??doc.title},true,f.ending!==false,f.duration_ms??125);
    else await push(f,false,false,f.duration_ms??125);
  }
  if(includeHero&&!explicit&&doc.hero?.image)await push(doc.hero,true,true,doc.hero.outro_ms??750);
  // Validate the encoded bytes without opening a libvips file source.
  const webp=await sharp(Buffer.concat(buffers),{raw:{width,height:height*buffers.length,pageHeight:height,channels:3}})
    .webp({loop:0,quality,delay:durations}).toBuffer();
  const actual=await sharp(webp,{animated:true}).metadata();
  const duration=actual.delay?.reduce((a,b)=>a+b,0);
  if(actual.pageHeight!==height||actual.width!==width||duration!==durations.reduce((a,b)=>a+b,0))throw Error('WebP verification failed');
  await fs.writeFile(output,webp,{flag:'wx'});
  if(framesDir)await fs.writeFile(path.join(framesDir,'duration.json'),JSON.stringify({width,height,durationsMs:durations},null,2));
  return {sourceFrames:doc.frames.length,compositeFrames:buffers.length,encodedFrames:actual.pages,durationMs:duration,width,height,bytes:webp.length};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [manifest,output,...args]=process.argv.slice(2);if(!manifest||!output)throw Error('usage: node render-lesson.mjs manifest.json lesson.webp [width] [framesDir]');
  console.log(JSON.stringify(await renderLesson({manifest:path.resolve(manifest),output:path.resolve(output),width:args[0]?Number(args[0]):720,framesDir:args[1]?path.resolve(args[1]):null})));
}
