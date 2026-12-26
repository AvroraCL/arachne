// Motion compositions are self-contained, data-only .arcd ZIPs. Store media
// directly so opening a project never needs a decompressor for large assets.
const manifest='composition.json',MiB=1024*1024;
const format='arachne-composition';
const unpack=new TextDecoder(),pack=new TextEncoder();
export const validAsset=name=>typeof name==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(name)&&!Object.hasOwn(Object.prototype,name);
const finite=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
const frames=n=>Number.isInteger(n)&&finite(n,0,100000);
function requireValue(ok,what){
  if(!ok)throw Error('动画合成工程无效，请检查'+what);
}
async function digest(bytes){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function isComposition(file){
  const b=new Uint8Array(await file.slice(0,30+manifest.length).arrayBuffer());
  return b.length===30+manifest.length&&b[0]===80&&b[1]===75&&b[2]===3&&b[3]===4&&b[26]===manifest.length&&!b[27]&&unpack.decode(b.subarray(30))===manifest;
}

export async function encodeComposition(project,assets,zipSync){
  validateComposition(project,assets);
  const hashes={};
  let total=0;
  for(const [name,data] of Object.entries(assets)){
    requireValue(validAsset(name)&&data instanceof Uint8Array,'素材名');
    total+=data.length;
    requireValue(data.length>0&&data.length<=96*MiB&&total<=512*MiB,'素材大小');
    hashes[name]=await digest(data);
  }
  const index=pack.encode(JSON.stringify({...project,hashes}));
  requireValue(index.length<=2*MiB,'镜头清单大小');
  const bytes=zipSync({[manifest]:index,...assets},{level:0});
  requireValue(bytes.length<=512*MiB,'工程大小');
  return bytes;
}

export function blankComposition(){
  return {project:{format,version:1,name:'未命名合成',profile:'layers',fps:60,width:1920,height:1080,
    length:300,background:'#161616',layers:[],shots:[],sound:'',volume:1,titles:['','']},assets:{}};
}
export const duration=project=>project.profile==='layers'&&!project.shots.length?project.length:project.shots.reduce((t,s)=>t+s.duration,0);
// Source ranges use the scene's frame numbers, durations use the output fps.
export function sceneShot(clip,fps,name='三维场景'){
  const {start=1,end=120,fps:rate=24}=clip??{};
  return {scene:true,name,start,end,bookmark:'',keys:[],duration:Math.max(1,Math.round((end-start+1)*fps/rate))};
}
// All cuts keep the original source handles. A fractional interval is necessary
// when, for example, a 24 fps track is split on a 60 fps output boundary.
export const sourceRange=s=>s.sourceRange??[s.start,s.end+1];
export function sourceRate(shot){
  const [a,b]=sourceRange(shot);
  return (b-a)/shot.duration;
}
export const keyTime=(item,local)=>item.keyOffset===undefined?local:item.keyOffset+local*item.keyStep;
export const localTime=(item,key)=>item.keyOffset===undefined?key:(key-item.keyOffset)/item.keyStep;
export function sceneSource({shot,start,rate},frame){
  return Math.min(shot.end,sourceRange(shot)[0]+(frame-start)*rate);
}
export function sceneSample(project,frame){
  const cut=layout(project).find(c=>frame>=c.start&&frame<=c.end);
  if(!cut?.shot.scene)return;
  const {start,end,shot}=cut;
  return {shot,start,end,source:sceneSource(cut,frame)};
}
export const parameters={
  x:[-2,2,0],y:[-2,2,0],scale:[.05,8,1],rotation:[-720,720,0],opacity:[0,1,1],
  yaw:[-180,180,0],tilt:[-180,180,0],split:[-1,1,0],scatter:[0,1,0],fold:[-1,1,0],wave:[0,3,1]
};
export const supportedFps=[24,25,30,50,60];
export const aspectPresets=[
  {id:'1080p',label:'16:9 横屏 1080p',width:1920,height:1080},
  {id:'4k',label:'16:9 横屏 4K',width:3840,height:2160},
  {id:'vertical',label:'9:16 竖屏 1080p',width:1080,height:1920},
  {id:'square',label:'1:1 方形 1080',width:1080,height:1080},
  {id:'classic',label:'4:3 画面 1920×1440',width:1920,height:1440}
];
export const sceneTransitions=['cut','dissolve','fade'];
export const textFonts=['sans','serif','mono'];
export const textAligns=['left','center','right'];
export const transitions=['original','cut','dissolve','wipe','slide','iris'];
export function validateComposition(p,assets){
  requireValue(p?.format===format&&p.version===1&&['interlace','layers'].includes(p.profile),'格式版本');
  const validSize=p.profile==='layers'
    ?supportedFps.includes(p.fps)&&Number.isInteger(p.width)&&Number.isInteger(p.height)&&
      p.width>=256&&p.width<=3840&&p.height>=256&&p.height<=3840&&p.width%2===0&&p.height%2===0
    :p.fps===60&&p.width===1920&&p.height===1080;
  requireValue(typeof p.name==='string'&&p.name.length<=120&&validSize,'画幅');
  requireValue(Array.isArray(p.shots)&&p.shots.length<=256&&frames(duration(p))&&duration(p)>0,'镜头数');
  requireValue(Array.isArray(p.layers)&&p.layers.length<=64&&finite(p.volume,0,2)&&typeof p.sound==='string','图层或音量');
  requireValue(p.titles?.length===2&&Array.isArray(p.titles)&&p.titles.every(t=>typeof t==='string'&&t.length<=256),'片尾文字');
  const asset=k=>{requireValue(validAsset(k)&&Object.hasOwn(assets,k)&&assets[k]?.length>0,'素材 '+k);return assets[k];};
  if(assets.license)requireValue(assets.license.length<=16384,'署名长度');
  if(p.profile==='layers')requireValue(frames(p.length)&&p.length>0&&/^#[a-f0-9]{6}$/i.test(p.background),'背景');
  else{
    for(const k of ['music','mesh','normal0','normal1','normal2','marble','paint','art','print','construct','arch','pop','rome','hands','machine','horse','title','brand','mark'])asset(k);
    requireValue(Array.isArray(p.ranges)&&p.ranges.length===4&&p.ranges[0]===0&&p.ranges.every((n,i)=>Number.isSafeInteger(n)&&n%3===0&&(!i||p.ranges[i-1]<n))&&p.ranges[3]*96===asset('mesh').length,'网格');
  }
  for(const s of [...p.shots,...p.layers]){
    requireValue(typeof s.name==='string'&&s.name.length<=120&&frames(s.start)&&frames(s.end)&&s.end>=s.start,'范围');
    if(s.keyOffset!==undefined||s.keyStep!==undefined)
      requireValue(finite(s.keyOffset,-1e10,1e10)&&finite(s.keyStep,1e-10,1e10),'关键帧时间');
    if(s.keySpan!==undefined)requireValue(finite(s.keySpan,0,1e10),'关键帧跨度');
    if(s.sourceRange!==undefined){
      const range=s.sourceRange;
      requireValue(Array.isArray(range)&&range.length===2&&finite(range[0],s.start,s.end+1)&&
        finite(range[1],s.start,s.end+1)&&range[1]>range[0],'源帧范围');
    }
    if(s.maskRange!==undefined)requireValue(Array.isArray(s.maskRange)&&s.maskRange.length===2&&
      s.maskRange.every(v=>finite(v,-100000,100001))&&s.maskRange[1]>s.maskRange[0],'遮罩范围');
    for(const [k,[min,max]] of Object.entries(parameters))
      requireValue(s[k]===undefined||finite(s[k],min,max),'变换');
    requireValue(Array.isArray(s.keys)&&s.keys.length<=4096&&s.keys.every((key,i)=>
      (s.keyOffset===undefined?frames(key.frame):finite(key.frame,-1e10,1e10))&&(!i||key.frame>s.keys[i-1].frame)&&Object.entries(key).every(([k,v])=>
        k==='frame'||Object.hasOwn(parameters,k)&&finite(v,...parameters[k]))),'关键帧');
  }
  const checked=new Set();
  for(const s of p.shots){
    if(p.profile==='layers'){
      requireValue(s.scene===true&&!s.asset&&s.mode===undefined&&frames(s.duration)&&s.duration>0&&typeof s.bookmark==='string'&&s.bookmark.length<=128,'场景镜头');
      requireValue(s.splitGroup===undefined||typeof s.splitGroup==='string'&&s.splitGroup.length>0&&s.splitGroup.length<=64,'镜头分段');
      requireValue(s.transition===undefined||sceneTransitions.includes(s.transition),'镜头转场');
      requireValue(s.transitionFrames===undefined||(Number.isInteger(s.transitionFrames)&&s.transitionFrames>=1&&s.transitionFrames<=120),'转场时长');
      continue;
    }
    requireValue(!s.scene&&frames(s.first)&&s.first<=s.start&&frames(s.mode)&&frames(s.duration)&&s.duration>0&&
      transitions.includes(s.transition)&&finite(s.ink,0,1),'镜头参数');
    const b=asset('motion'+s.mode);
    requireValue(b.length%160===0&&b.length/160>s.end-s.first,'运镜长度');
    if(checked.has(s.mode))continue;
    const a=new Float32Array(b.buffer,b.byteOffset,b.length/4);
    requireValue(a.every((v,i)=>finite(v,-1e6,1e6)&&(i%40!==1||Number.isInteger(v)&&finite(v,-1,3))&&(i%40!==28||v===s.mode)),'运镜数据');
    checked.add(s.mode);
  }
  for(const l of p.layers){
    requireValue(l.duration===undefined&&!l.scene&&['normal','screen','multiply','overlay'].includes(l.blend)&&['none','wipe','circle'].includes(l.mask),'合成方式');
    if(l.asset){
      requireValue(/^img_[a-z0-9-]+$/.test(l.asset),'图层资源');
      asset(l.asset);
    }else{
      requireValue(typeof l.text==='string'&&l.text.length<=256&&/^#[a-f0-9]{6}$/i.test(l.color),'文字');
      requireValue(l.fontSize===undefined||finite(l.fontSize,.02,.25),'字号');
      requireValue(l.font===undefined||textFonts.includes(l.font),'字体');
      requireValue(l.align===undefined||textAligns.includes(l.align),'对齐');
      requireValue(l.strokeColor===undefined||/^#[a-f0-9]{6}$/i.test(l.strokeColor),'描边颜色');
      requireValue(l.strokeWidth===undefined||finite(l.strokeWidth,0,.3),'描边宽度');
      requireValue(l.shadow===undefined||typeof l.shadow==='boolean','阴影');
      requireValue(l.boxColor===undefined||/^#[a-f0-9]{6}$/i.test(l.boxColor),'底框颜色');
      requireValue(l.boxOpacity===undefined||finite(l.boxOpacity,0,1),'底框不透明度');
    }
  }
  return p;
}

export async function openComposition(file,unzipSync){
  requireValue(file.size<=512*MiB,'文件大小');
  const seen=new Set();
  let total=0;
  const entries=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter({name,size,originalSize,compression}){
    requireValue(!seen.has(name)&&seen.size<180&&(name===manifest||validAsset(name)),'文件名');
    seen.add(name);
    total+=size;
    requireValue(!compression&&originalSize===size&&size>0&&size<=(name===manifest?2:96)*MiB&&total<=file.size,'素材大小');
    return true;
  }});
  const project=JSON.parse(unpack.decode(entries[manifest]));
  delete entries[manifest];
  requireValue(project?.hashes&&Object.keys(project.hashes).length===Object.keys(entries).length,'素材清单');
  for(const [k,b] of Object.entries(entries)){
    requireValue(b.length&&await digest(b)===project.hashes?.[k],'素材校验 '+k);
  }
  delete project.hashes;
  return {project:validateComposition(project,entries),assets:entries};
}

// Timing is in integer output frames. Keep the source handles on either
// side of a cut so incoming and departing shots can move simultaneously.
export function layout(project){
  let at=0;
  return project.shots.map(shot=>{
    const start=at;
    at+=shot.duration;
    return {shot,start,end:at-1,rate:sourceRate(shot)};
  });
}

export function sampleKeys(item,frame){
  frame=keyTime(item,frame);
  const out={};
  for(const [k,[,,def]] of Object.entries(parameters)){
    let a,b;
    for(const key of item.keys){
      if(key[k]===undefined)continue;
      if(key.frame<=frame)a=key;
      else{b=key;break;}
    }
    if(!a||!b)out[k]=(a??b)?.[k]??item[k]??def;
    else{
      const t=(frame-a.frame)/(b.frame-a.frame);
      out[k]=a[k]+(b[k]-a[k])*(item.linear?t:t*t*(3-2*t));
    }
  }
  return out;
}

export async function readCompositionMedia(id,hashes,assets){
  const names=Object.keys(hashes);
  if(names.length>179)throw Error('合成素材数量过多');
  let total=0;
  async function worker(){
    while(names.length){
      const name=names.pop(),sha=hashes[name];
      requireValue(validAsset(name)&&/^[0-9a-f]{64}$/.test(sha),'素材清单');
      const response=await fetch('/api/projects/'+id+'/composition/'+sha);
      requireValue(response.ok,'素材 '+name);
      const bytes=new Uint8Array(await response.arrayBuffer());
      total+=bytes.length;
      requireValue(bytes.length<=96*MiB&&total<=512*MiB,'素材大小');
      requireValue(await digest(bytes)===sha,'素材校验 '+name);
      assets[name]=bytes;
    }
  }
  await Promise.all(Array.from({length:4},worker));
}
