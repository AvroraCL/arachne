// SPDX-License-Identifier: GPL-3.0-only
import {initSync} from './serial-ocr-loader.mjs';

const digest='86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5';
const side=2048;
let engine, cached;
function upload(w,bytes){
  const ptr=w.reserve(bytes.length);
  if(!ptr)throw Error('输入尺寸超限');
  new Uint8Array(w.memory.buffer,ptr,bytes.length).set(bytes);
  return ptr;
}
async function initialize(file){
  if(file.size!==9713177)throw Error('请使用指定版本的 Ocrs 识别模型');
  const model=new Uint8Array(await file.arrayBuffer());
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',model));
  if(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')!==digest)throw Error('识别模型校验未通过');
  const res=await fetch('/serial-ocr.wasm');
  if(!res.ok)throw Error('无法加载 OCR 插件');
  const w=initSync({module:await res.arrayBuffer()});
  upload(w,model);
  if(!w.initialize())throw Error('无法初始化识别模型');
  engine=w;
}
async function texture({id,revision,slot}){
  const key=JSON.stringify([id,revision,slot]);
  if(cached?.key===key)return cached.gray;
  const res=await fetch('/api/projects/'+encodeURIComponent(id)+'/paint/live',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision,textureSet:slot,tileBase:true,resolution:side,format:'pbr8'})
  });
  if(!res.ok||res.status===204)throw Error('无法读取当前贴图，请重新检查');
  const buf=new Uint8Array(await res.arrayBuffer());
  if(buf.length!==side*side*15)throw Error('贴图长度不符');
  const gray=new Uint8Array(side*side);
  for(let i=0,j=0;i<gray.length;i++,j+=15)gray[i]=(54*buf[j]+183*buf[j+1]+19*buf[j+2])>>8;
  cached={key,gray};
  return gray;
}
// Only the selected text line enters the model. Use the surrounding color
// for the deskew background and reverse light glyphs on dark paint.
export function crop(gray,bounds,angle){
  const [l,t,r,b]=bounds.map(x=>Math.round(x*side));
  const w=r-l,h=b-t;
  if(!(w>=4&&h>=4&&l>=0&&t>=0&&r<=side&&b<=side&&Number.isFinite(angle)))throw Error('请框选一行编号');
  const cos=Math.cos(angle*Math.PI/180),sin=Math.sin(angle*Math.PI/180);
  const sx=Math.abs(cos),sy=Math.abs(sin);
  const width=Math.ceil(w*sx+h*sy-1e-9)+12,height=Math.ceil(w*sy+h*sx-1e-9)+12;
  if(width>2048||height>512||width>height*30)throw Error('范围过大，请缩小到一行编号');
  let sum=0;
  for(let x=l;x<r;x++)sum+=gray[t*side+x]+gray[(b-1)*side+x];
  const bg=Math.round(sum/(2*w)),pixels=new Uint8Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=x+.5-width/2,dy=y+.5-height/2;
    const u=Math.floor((l+r)/2+dx*cos-dy*sin),v=Math.floor((t+b)/2+dx*sin+dy*cos);
    const value=u<l||u>=r||v<t||v>=b?bg:gray[v*side+u];
    pixels[y*width+x]=bg<128?255-value:value;
  }
  return {pixels,width,height};
}
export function recognize(w,{pixels,width,height},margin=0){
  const ptr=upload(w,pixels),len=w.recognize(width,height,margin);
  return new TextDecoder().decode(new Uint8Array(w.memory.buffer,ptr,len)).trim();
}
// Keep the first reading as evidence. The native scanner can trigger
// another look but cannot supply the answer to the recognition engine.
export function review(w,image,baseline){
  const raw=recognize(w,image);
  if(raw&&raw===baseline)return {text:raw};
  const leading=w.inferred_leading();
  if(leading)return {text:String.fromCharCode(leading)+raw,raw,inferred:true};
  // If the same strokes read differently after resizing, require agreement
  // at two distinct margins. Preserve the original when they disagree.
  const tight=recognize(w,image,6);
  if(tight&&tight!==raw&&tight===recognize(w,image,12))return {text:tight,raw,rechecked:true};
  return {text:raw};
}
if(typeof self!=='undefined')self.onmessage=async({data})=>{
  try{
    if(data.file){
      await initialize(data.file);
      self.postMessage({ready:true});
    }else{
      if(!engine)throw Error('请先载入识别模型');
      const image=crop(await texture(data),data.bounds,data.angle);
      self.postMessage(review(engine,image,data.baseline));
    }
  }catch(e){self.postMessage({error:e.message});}
};
