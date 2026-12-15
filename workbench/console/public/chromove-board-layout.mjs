// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
export const defaults=Object.freeze({
  yaw:48,pitch:20,roll:0,lens:52,distance:3.25,light:-35,intensity:2.1,rig:'soft',
  finish:'paint',transparent:true,background:'#e1dcd4',shadow:true,size:2048
});
export const renders={
  '柔光棚拍':defaults,
  '冷光轮廓':{rig:'edge',yaw:-42,pitch:12,light:125,intensity:3,transparent:false,background:'#17202b'},
  '暖色日光':{rig:'daylight',yaw:40,pitch:25,light:-65,intensity:2.6,transparent:false,background:'#eadfc9'},
  '俯视图鉴':{pitch:89,yaw:0,lens:95,distance:8,shadow:false},
  '侧面展示':{pitch:0,yaw:90,lens:85,distance:7,shadow:true},
  '低角度特写':{pitch:-8,yaw:25,lens:40,distance:2.6,rig:'edge',light:95},
  '高调白底':{transparent:false,background:'#faf9f6',intensity:3.2,yaw:55},
  '暗调展台':{transparent:false,background:'#19191b',light:-105,intensity:1.7,rig:'edge'},
  '白模检查':{finish:'clay',light:45,transparent:false,background:'#ababab'},
  '透明无影':{shadow:false,transparent:true,yaw:-30,pitch:16}
};
export const formats={wide:['横版',1920,1080],tall:['竖版',1080,1350],square:['方形',1080,1080]};
export const templates={poster:'作品海报',compare:'多视图说明'};
export function layout({template,transparent,background,alignment,fit,accent},format){
  const [,w,h]=formats[format],wide=w>h,compare=template==='compare';
  const left=alignment==='left',out=[];
  const rgb=background.slice(1).match(/../g).map(v=>parseInt(v,16));
  const light=rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>148;
  const ink=light?'#212125':'#f2eee7',muted=light?'#58565a':'#b5b0ac';
  const rect=(name,x,y,width,height,fill)=>out.push({name,x,y,width,height,fill});
  const label=(name,key,y,height,maxWidth,color)=>out.push({name,key,x:left?.06:(key==='folio'?.5:heading??.5),y,height,maxWidth,color,left});
  const frame=(name,index,x,y,width,height,mode=fit)=>{
    const clip=mode!=='contain';
    if(clip)rect(name+'裁切框',x,y,width,height,background);
    out.push({name,index,x,y,width,height,mode,clip});
  };
  if(!transparent)rect('背景',.5,.5,1,1,background);

  rect('标识线',left?.101:.5,.063,.082,.008,accent);
  const compact=wide&&!compare;
  const heading=compact&&!left?.222:null;
  label('标题','title',compact?.39:.147,compact?.097:.086,compact?.34:.87,ink);
  label('说明','subtitle',compact?.514:.23,.03,compact?.34:.87,muted);
  if(compare){
    const span=wide?.425:.429;
    frame('主视图',0,.276,.565,span,.53);
    frame('对照视图',1,.724,.565,span,.53);
    rect('分隔线',.5,.565,.002,.48,accent);
  }else frame('作品主图',0,wide?.678:.5,wide?.46:.572,wide?.54:.9,wide?.775:.582);

  rect('页脚线',.5,.9,.88,.0025,muted);
  label('版式编号','folio',.941,.019,.86,muted);
  return out;
}