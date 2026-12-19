// A bounded linear RGBE panorama travels with the project, including its history.
// Store rows south to north so both renderers sample the same equirectangular UV.
import * as T from 'three';
import {base64Blocks} from './base64-blocks.mjs';
import {filterPanorama,processRenderLighting} from './uv-selection-geometry.mjs';

export const oceanOptics={swell:1,detail:1,wetness:0,waterColor:'#124459'};
export const oceanDefault={level:0,height:1,wind:10,direction:45,foam:.58};
export const worldDefaults={sky:'daylight',background:true,azimuth:225,elevation:20,
  backgroundEv:0,rotation:0,strength:3,haze:.25,fog:.12,mixed:false};

// Import at 2K by default. High-resolution skies opt into a larger embedded map.
const widths=[512,1024,2048,4096];
export function panoramaWidth(hdr){
  const width=widths.find(w=>Math.ceil(w*w*2/3)*4===hdr.length);
  if(!width)throw Error('环境图尺寸无效');
  return width;
}
function dimensions(buffer,exr){
  const bytes=new Uint8Array(buffer),header=new TextDecoder('latin1').decode(bytes.subarray(0,65536));
  if(!exr){
    const match=header.match(/\n-Y\s+(\d+)\s+\+X\s+(\d+)[ \t\r]*\n/);
    if(match&&/^#\?\S+/.test(header)&&/^FORMAT=32-bit_rle_rgbe\s*$/m.test(header.slice(0,match.index)))
      return [+match[2],+match[1],match.index+match[0].length];
  }else{
    const v=new DataView(buffer);
    // Reject tiled, deep and multipart streams before allocating a scanline image.
    if(v.byteLength<8||v.getUint32(0,true)!==20000630||(v.getUint32(4,true)&0x1a00))throw Error('请选择单层扫描线 EXR');
    let i=8,window;
    while(i<header.length&&bytes[i]){
      const end=header.indexOf('\0',i),type=end<0?-1:header.indexOf('\0',end+1);
      if(type<0||type+5>header.length)break;
      const n=v.getUint32(type+1,true),p=type+5;
      if(header.slice(i,end)==='dataWindow'){
        if(window||n!==16||header.slice(end+1,type)!=='box2i')break;
        window=[0,4].map(k=>v.getInt32(p+k+8,true)-v.getInt32(p+k,true)+1);
      }
      i=p+n;
    }
    if(window&&i<header.length&&!bytes[i])return window;
  }
  throw Error('无法读取全景图尺寸');
}

export async function importPanorama(file,maxWidth=2048){
  if(!widths.includes(maxWidth))throw Error('不支持的全景导入分辨率');
  if(!/\.(hdr|exr)$/i.test(file.name)||file.size>128*1024*1024)throw Error('请选择 128 MiB 以内的 HDR 或 EXR 全景图');
  const exr=/\.exr$/i.test(file.name),buffer=await file.arrayBuffer();
  const [w,h,offset]=dimensions(buffer,exr);
  if(w<2||h<1||w!==2*h||w>8192)throw Error('需要 2:1 的等距柱状全景图，最大 8192 × 4096');
  const W=widths.filter(n=>n<=Math.min(w,maxWidth)).at(-1)||512;
  let bytes,mode;
  if(exr){
    const {EXRLoader}=await import('three/addons/loaders/EXRLoader.js');
    const {data,width,height}=new EXRLoader().setDataType(T.FloatType).parse(buffer);
    if(w!==width||h!==height||data.length!==w*h*4)throw Error('全景图数据无效');
    bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);mode=2;
  }else{
    bytes=new Uint8Array(buffer,offset);
    mode=w>=8&&bytes[0]===2&&bytes[1]===2&&!(bytes[2]&128)?1:0;
  }
  const {pixels,azimuth,elevation}=filterPanorama(bytes,w,W,mode);
  const payload=base64Blocks();payload.append(pixels);
  const hdr=payload.finish().join('');
  remember(hdr,pixels);
  return {sky:'hdr',hdr,azimuth,elevation};
}

export function daylight({azimuth,elevation,haze,sky,rotation=0},pixels=false){
  if(sky==='hdr')azimuth=(azimuth+rotation)%360;
  return processRenderLighting({operation:'world',azimuth,elevation,haze,sky:pixels&&sky==='daylight'});
}

const exponents=Float32Array.from({length:256},(_,i)=>2**(i-136));

// One weak entry for rotations and import → preview. Never share a mutable
// Three.js texture or pin a closed project's sky in the workbench.
let recent;
function remember(source,raw){
  if(typeof WeakRef!=='undefined')recent=new WeakRef({source,raw});
}
export function worldTexture(world){
  const source=world.sky==='hdr'?world.hdr:daylight(world,true).pixels;
  const W=panoramaWidth(source),H=W/2;
  const prior=world.sky==='hdr'?recent?.deref():null;
  let raw;
  if(prior?.source===source)raw=prior.raw;
  else if(Uint8Array.fromBase64)raw=Uint8Array.fromBase64(source);
  else{
    const bytes=atob(source);
    raw=new Uint8Array(bytes.length);
    for(let i=0;i<bytes.length;i++)raw[i]=bytes.charCodeAt(i);
  }
  if(world.sky==='hdr'&&prior?.raw!==raw)remember(source,raw);
  const pixels=new Float32Array(W*H*4);
  const shift=world.sky==='hdr'?Math.round((world.rotation||0)*W/360):0;
  for(let i=0;i<pixels.length;i+=4){
    const j=i-i%(W*4)+(i+4*shift)%(W*4);
    const f=exponents[raw[j+3]];
    pixels[i]=raw[j]*f;pixels[i+1]=raw[j+1]*f;pixels[i+2]=raw[j+2]*f;
    pixels[i+3]=1;
  }
  if(world.sky==='hdr'&&world.skyMix>0){
    // Combine radiances before lighting and tone mapping in both renderers.
    const sky=worldTexture({...world,sky:'daylight',azimuth:(world.azimuth+(world.rotation||0))%360});
    const {width,data}=sky.image,t=world.skyMix,scale=width/W;
    for(let y=0;y<H;y++){
      const row=Math.floor((y+.5)*scale)*width;
      for(let x=0;x<W;x++){
        const src=(row+Math.floor((x+.5)*scale))*4,dst=(y*W+x)*4;
        for(let k=0;k<3;k++)pixels[dst+k]+=(data[src+k]-pixels[dst+k])*t;
      }
    }
    sky.dispose();
  }
  const tex=new T.DataTexture(pixels,W,H,T.RGBAFormat,T.FloatType);
  tex.wrapS=T.RepeatWrapping;
  tex.mapping=T.EquirectangularReflectionMapping;
  tex.minFilter=tex.magFilter=T.LinearFilter;
  tex.colorSpace=T.LinearSRGBColorSpace;tex.needsUpdate=true;
  return tex;
}

// Keep the multi-megabyte RGBE payload out of concatenated per-frame keys.
export function worldKey(w,previous){
  if(w.sky!=='hdr')return [w.azimuth,w.elevation,w.haze].join('/');
  const rotation=w.rotation||0;
  const mix=w.skyMix?[w.skyMix,w.azimuth,w.elevation,w.haze].join('/'):'';
  return previous?.rotation===rotation&&previous.hdr===w.hdr&&previous.mix===mix?previous:{rotation,hdr:w.hdr,mix};
}

export function worldSun(world,center,radius){
  const {direction,color,gain}=daylight(world);
  const sun=new T.DirectionalLight(new T.Color(...color),gain*world.strength);
  sun.position.fromArray(direction).multiplyScalar(radius*2).add(center);
  sun.target.position.copy(center);
  sun.target.updateMatrixWorld();
  return sun;
}
