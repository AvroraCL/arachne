// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
export function pixels(w,h){
  if(![w,h].every(n=>Number.isInteger(n)&&n>0&&n<=4096&&!(n&(n-1))))
    throw Error('贴图宽高须为不超过 4096 的 2 次幂');
  return w*h;
}
const magic=0x20534444;
function levels(w,h){
  const result=[];
  let offset=128;
  while(true){
    const length=pixels(w,h)*4;
    result.push({w,h,offset,length});offset+=length;
    if(w===1&&h===1)return {result,size:offset};
    w=Math.max(1,w>>1);h=Math.max(1,h>>1);
  }
}
function layout(bytes){
  if(bytes.byteLength<128)throw Error('DDS 文件不完整');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const get=i=>view.getUint32(i,true);
  if(get(0)!==magic||get(4)!==124||get(76)!==32||get(112)||get(24)>1)throw Error('需要单张二维 DDS');
  const w=get(16),h=get(12),n=pixels(w,h);
  const bc3=(get(80)&4)&&get(84)===0x35545844;
  const bgra=get(92)===0xff0000&&get(100)===255;
  const rgba=get(92)===255&&get(100)===0xff0000;
  if(!bc3&&((get(80)&0x45)!==0x41||get(88)!==32||(!bgra&&!rgba)||get(96)!==65280||
    get(104)!==0xff000000||get(20)&&get(20)!==w*4))throw Error('DDS 回读目前支持 32 位 BGRA、RGBA 或 DXT5 DDS');
  if(bytes.length<128+(bc3?Math.ceil(w/4)*Math.ceil(h/4)*16:n*4))throw Error('DDS 像素数据不完整');
  return {w,h,bc3,bgra,count:get(28),get};
}

// DXT5 reference import decodes just the largest level, never reuses compressed
// colour blocks as normal-map bytes.
function expand565(v){
  const r=v>>11,g=(v>>5)&63,b=v&31;
  return [(r<<3)|(r>>2),(g<<2)|(g>>4),(b<<3)|(b>>2)];
}
function decodeBlocks(bytes,w,h,out){
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let k=128;
  for(let y=0;y<h;y+=4)for(let x=0;x<w;x+=4,k+=16){
    const a=bytes[k],b=bytes[k+1],alpha=[a,b],steps=a>b?7:5;
    for(let j=1;j<steps;j++)alpha.push(Math.floor(((steps-j)*a+j*b)/steps));
    if(steps===5)alpha.push(0,255);
    const lo=expand565(v.getUint16(k+8,true)),hi=expand565(v.getUint16(k+10,true));
    const palette=[lo,hi,lo.map((c,i)=>Math.floor((2*c+hi[i])/3)),hi.map((c,i)=>Math.floor((2*c+lo[i])/3))];
    const idx=v.getUint32(k+12,true);
    for(let j=0;j<16;j++){
      const px=x+(j%4),py=y+(j>>2);
      if(px>=w||py>=h)continue;
      const p=(py*w+px)*4,bit=3*j;
      const c=palette[(idx>>>(j*2))&3];
      out[p]=c[0];out[p+1]=c[1];out[p+2]=c[2];
      out[p+3]=alpha[(v.getUint16(k+2+(bit>>3),true)>>(bit&7))&7];
    }
  }
}
export function referenceDDS(bytes,w,h){
  const info=layout(bytes);
  if(info.w!==w||info.h!==h)throw Error('原 _n 必须与所选贴图组尺寸一致');
  const out=new Uint8Array(w*h*4);
  if(info.bc3)decodeBlocks(bytes,w,h,out);
  else if(info.bgra)swap(bytes.subarray(128,128+out.length),out);
  else out.set(bytes.subarray(128,128+out.length));
  return out;
}
function swap(input,out){
  for(let i=0;i<input.length;i+=4){
    out[i]=input[i+2];out[i+1]=input[i+1];out[i+2]=input[i];out[i+3]=input[i+3];
  }
}
export function encodeDDS(rgba,w,h){
  const {result,size}=levels(w,h);
  if(rgba.length!==w*h*4)throw Error('DDS 尺寸与像素数不符');
  const out=new Uint8Array(size),v=new DataView(out.buffer);
  const put=(i,value)=>v.setUint32(i,value,true);
  put(0,magic);put(4,124);put(8,result.length>1?0x2100f:0x100f);
  put(12,h);put(16,w);put(20,w*4);put(28,result.length);
  put(76,32);put(80,0x41);put(88,32);put(92,0xff0000);put(96,0xff00);put(100,255);
  put(104,0xff000000);put(108,result.length>1?0x401008:0x1000);
  swap(rgba,out.subarray(128));
  // Filter all four planes independently. Alpha is data, never premultiply it.
  for(let i=1;i<result.length;i++){
    const prev=result[i-1],next=result[i],dx=prev.w>1?4:0,dy=prev.h>1?prev.w*4:0;
    let d=next.offset;
    for(let y=0;y<next.h;y++)for(let x=0;x<next.w;x++){
      let p=prev.offset+(y*prev.w+x)*8;
      for(let c=0;c<4;c++,p++)out[d++]=(out[p]+out[p+dx]+out[p+dy]+out[p+dx+dy]+2)>>2;
    }
  }
  return out;
}
export function checkDDS(bytes,rgba,w,h,type='_c'){
  const info=layout(bytes),{size,result}=levels(w,h);
  if(info.bc3||!info.bgra||info.w!==w||info.h!==h||info.count!==result.length||size!==bytes.length||
    info.get(20)!==w*4||rgba.length!==w*h*4)throw Error('DDS 尺寸、格式或 Mip 数量错误');
  for(let i=0;i<rgba.length;i+=4){
    if(bytes[i+128]!==rgba[i+2]||bytes[i+129]!==rgba[i+1]||bytes[i+130]!==rgba[i]||bytes[i+131]!==rgba[i+3])
    {
      const names=type==='_n'?['光滑度','法线 X','金属度','法线 Y']:['红色','绿色','蓝色','Alpha'];
      const k=[2,1,0,3].findIndex((offset,c)=>bytes[i+128+offset]!==rgba[i+c]);
      throw Error(type+' '+names[k]+' 回读不一致，像素 ('+i/4%w+', '+Math.floor(i/4/w)+')');
    }
  }
  // Re-read every filtered level, including 1-D tails. A valid header
  // and a matching top level cannot detect damage in the mip chain.
  for(let level=1;level<result.length;level++){
    const a=result[level-1],b=result[level],row=a.w*4;
    for(let y=0;y<b.h;y++)for(let x=0;x<b.w;x++){
      const i=a.offset+2*y*row+8*x,j=b.offset+(y*b.w+x)*4;
      for(let c=0;c<4;c++){
        const l=i+c,r=l+(a.w>1?4:0),down=a.h>1?row:0;
        const expected=Math.round((bytes[l]+bytes[r]+bytes[l+down]+bytes[r+down])/4);
        if(bytes[j+c]!==expected)throw Error(type+' Mip '+level+' 回读不一致');
      }
    }
  }
  return info.count;
}

// Existing assets are carried through without re-encoding. Reject truncated
// mip chains, arrays and volume textures before including the original bytes.
export function checkSupplement(bytes,fileSize=bytes.length){
  const bad=()=>{throw Error('需要有效的二维 DDS 或完整的 Mip 数据');};
  if(bytes.length<128)bad();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const get=i=>view.getUint32(i,true);
  let w=get(16),h=get(12),size=128,stride=0,block=0;
  const mips=get(28)||1;
  if(get(0)!==magic||get(4)!==124||get(76)!==32||get(112)||get(24)>1||
    !w||!h||Math.max(w,h)>16384||mips>Math.floor(Math.log2(Math.max(w,h)))+1)bad();
  if(get(80)&4){
    const kind=String.fromCharCode(...bytes.subarray(84,88));
    if(['DXT1','ATI1','BC4U','BC4S'].includes(kind))block=8;
    else if(['DXT2','DXT3','DXT4','DXT5','ATI2','BC5U','BC5S'].includes(kind))block=16;
    else if(kind==='DX10'){
      if(bytes.length<148||get(132)!==3||get(136)&4||get(140)!==1)bad();
      size=148;
      const f=get(128);
      if(f>=70&&f<=72||f>=79&&f<=81)block=8;
      else if(f>=73&&f<=78||f>=82&&f<=84||f>=94&&f<=99)block=16;
      else if([28,29,87,88,91,93].includes(f))stride=4;
    }
  }else if((get(80)&0x40)&&[16,24,32].includes(get(88)))stride=get(88)/8;
  if(!stride&&!block)throw Error('暂不支持此 DDS 像素格式');
  for(let i=0;i<mips;i++){
    size+=block?Math.ceil(w/4)*Math.ceil(h/4)*block:w*h*stride;
    w=Math.max(1,w>>1);h=Math.max(1,h>>1);
  }
  if(fileSize<size)bad();
}

