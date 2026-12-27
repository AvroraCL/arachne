// SPDX-License-Identifier: GPL-3.0-only
// Lighting and composition adapted from HAREKAZE-467/Chromove.
import {defaults,renders,layout,formats,templates} from './chromove-board-layout.mjs';
import {createStudio} from './chromove-studio-renderer.mjs';
import {element,field,panel} from './surface-addon.mjs';
import {downloadTexture} from './texture-output.mjs';

function options(parent,label,items){
  const control=field(parent,label,'',[]);
  for(const [key,text] of Object.entries(items))control.add(new Option(text,key));
  return control;
}
function slider(parent,name,value,min,max,step=1){
  const input=field(parent,name,value,'range');
  Object.assign(input,{min,max,step,value});
  const readout=element(input.parentElement,'output',String(value));
  input.oninput=()=>{readout.textContent=input.value;};
  return input;
}

export function open(ctx){
  const ui=panel(ctx),{body,status,signal,doc}=ui;
  ui.style('/chromove-studio.css');
  const canvas=document.createElement('canvas');
  ui.content.prepend(canvas);
  const g=canvas.getContext('2d');
  const template=options(body,'版式',{...templates,photo:'纯棚拍'});
  const format=options(body,'画幅',Object.fromEntries(Object.entries(formats).map(([k,[name,w,h]])=>[k,name+'  '+w+' × '+h])));
  const title=field(body,'标题',doc.name.split(/[ ·]/)[0].slice(0,38));
  const subtitle=field(body,'说明',doc.name.slice(title.value.length).replace(/^[\s·]+/,'').slice(0,80));
  title.maxLength=48;subtitle.maxLength=96;
  const alignment=options(body,'文字对齐',{left:'左对齐',center:'居中'});
  const background=field(body,'背景','#202226','color');
  const accent=field(body,'强调色','#df925c','color');
  const transparent=field(body,'透明背景',false,'checkbox');
  const preset=field(body,'摄影预设','柔光棚拍',Object.keys(renders));
  const quality=options(body,'材质精度',{auto:'自动（最高 2K）',s512:'512 px',s1024:'1K',s2048:'2K',s4096:'4K（高显存）'});
  const rig=options(body,'灯光',{soft:'柔光',edge:'冷光轮廓',daylight:'暖色日光'});
  const shadow=field(body,'地面阴影',true,'checkbox');
  const camera={
    yaw:slider(body,'水平角',defaults.yaw,-180,180),pitch:slider(body,'俯仰角',defaults.pitch,-89,89),
    roll:slider(body,'倾斜角',0,-90,90),lens:slider(body,'焦距',52,18,125),
    distance:slider(body,'距离',defaults.distance,2,15,.05),light:slider(body,'光源角度',-35,-180,180),
    intensity:slider(body,'强度',2.1,0,6,.1)
  };
  let studio,raf=0,finish='paint';
  signal.addEventListener('abort',()=>{cancelAnimationFrame(raf);studio?.dispose();},{once:true});
  function settings(){
    const values=Object.fromEntries(Object.entries(camera).map(([k,n])=>[k,n.valueAsNumber]));
    const fixed=quality.value!=='auto',size=fixed?Number(quality.value.slice(1)):defaults.size;
    return {...defaults,...values,finish,fixed,size,rig:rig.value,shadow:shadow.checked,transparent:transparent.checked,background:background.value};
  }
  // Fade cast shadows before the edge of their transparent layer. A low
  // key light can otherwise leave a hard rectangular cut in the poster.
  const matte=document.createElement('canvas');
  function feather(image,size){
    matte.width=matte.height=size;
    const pen=matte.getContext('2d');
    pen.drawImage(image,0,0);
    pen.globalCompositeOperation='destination-in';
    for(const [x,y] of [[size,0],[0,size]]){
      const ramp=pen.createLinearGradient(0,0,x,y);
      for(const t of [0,.1,.9,1])ramp.addColorStop(t,t===0||t===1?'transparent':'black');
      pen.fillStyle=ramp;pen.fillRect(0,0,size,size);
    }
    return matte;
  }
  function compose(full=false,collect=false){
    const photo=template.value==='photo',v=settings(),layers=[];
    const [tag,width,height]=photo?['棚拍',2048,2048]:formats[format.value];
    const name=((title.value.trim()||'摄影棚').slice(0,32)+' '+tag);
    const captions={title:title.value.trim(),subtitle:subtitle.value.trim(),folio:width+' × '+height};
    const items=photo?[...(!v.transparent?[{name:'背景',fill:v.background,x:.5,y:.5,width:1,height:1}]:[]),
      {name:'主体',x:.5,y:.5,width:1,height:1,index:0}]:
      layout({...v,alignment:alignment.value,fit:'contain',accent:accent.value,template:template.value},format.value);
    const scale=full?1:Math.min(1,900/Math.max(width,height));
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    g.setTransform(scale,0,0,scale,0,0);
    for(const item of items){
      const {x,y,key}=item,w=Math.round(width*(item.width??item.maxWidth)),h=Math.round(height*item.height);
      const base={name:item.name,x,y,w,h};
      if(item.fill){
        g.fillStyle=item.fill;g.fillRect(x*width-w/2,y*height-h/2,w,h);
        layers.push({...base,color:item.fill});
      }else if(key){
        const text=captions[key];if(!text)continue;
        const weight=key==='title'?700:500;
        g.fillStyle=item.color;g.textAlign=item.left?'left':'center';g.textBaseline='middle';
        g.font=weight+' '+h+'px "Source Han Sans SC",sans-serif';
        const extent=g.measureText(text).width;
        if(extent>w)g.font=weight+' '+h*w/extent+'px "Source Han Sans SC",sans-serif';
        g.fillText(text,x*width,y*height,w);
        layers.push({...base,text,weight,color:item.color,start:item.left});
      }else{
        const edge=Math.min(w,h),size=full?edge:Math.min(640,edge);
        const view=item.index?{...v,yaw:v.yaw+110}:v;
        for(const pass of v.shadow?['shadow','subject']:['subject']){
          const shot=studio.draw(view,size,pass);
          const image=pass==='shadow'?feather(shot,size):shot;
          g.drawImage(image,x*width-edge/2,y*height-edge/2,edge,edge);
          if(collect)layers.push({...base,name:item.name+(pass==='shadow'?'阴影':''),png:image.toDataURL('image/png').split(',')[1]});
        }
      }
    }
    return {width,height,name,layers};
  }
  function refresh(){
    for(const control of [title,subtitle,format,alignment,accent])control.closest('label').hidden=template.value==='photo';
    if(!studio||raf)return;
    raf=requestAnimationFrame(()=>{
      raf=0;
      try{compose();}catch(e){status.textContent=e.message;}
    });
  }
  async function load(){
    if(raf){cancelAnimationFrame(raf);raf=0;}
    studio?.dispose();studio=null;
    quality.disabled=finish!=='paint';
    status.textContent='正在载入模型和材质…';
    const result=await createStudio(doc,settings(),signal);
    if(signal.aborted){result.dispose();return;}
    studio=result;refresh();
    status.textContent='拖动预览旋转机位，滚轮调整距离';
    if(result.paintSize)status.textContent+='。材质 '+result.paintSize+' px';
  }
  quality.onchange=()=>{if(finish==='paint')void ui.run(load);};
  preset.onchange=()=>{
    const v={...defaults,...renders[preset.value]};
    for(const [k,n] of Object.entries(camera)){n.value=v[k];n.oninput();}
    rig.value=v.rig;shadow.checked=v.shadow;
    background.value=v.background;transparent.checked=v.transparent;
    if(finish!==v.finish||!studio){finish=v.finish;void ui.run(load);}
  };
  body.oninput=refresh;
  body.onchange=refresh;
  let origin;
  canvas.onpointerdown=e=>{
    if(e.button||body.disabled)return;
    canvas.setPointerCapture(e.pointerId);
    origin=[e.clientX,e.clientY,camera.yaw.valueAsNumber,camera.pitch.valueAsNumber];
  };
  canvas.onpointermove=e=>{
    if(!origin||!canvas.hasPointerCapture(e.pointerId)||body.disabled)return;
    camera.yaw.value=((origin[2]-(e.clientX-origin[0])*.5+180)%360+360)%360-180;
    camera.pitch.value=origin[3]+(e.clientY-origin[1])*.4;
    camera.yaw.oninput();camera.pitch.oninput();refresh();
  };
  canvas.onwheel=e=>{
    if(body.disabled)return;
    e.preventDefault();camera.distance.value=camera.distance.valueAsNumber+Math.sign(e.deltaY)*.2;
    camera.distance.oninput();refresh();
  };
  ui.action('导出 PNG',async()=>{
    if(!studio)throw Error('请重新选择摄影预设');
    const {name}=compose(true);
    const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!png)throw Error('无法生成 PNG');
    await ui.verify();downloadTexture(png,name+'.png');
  });
  ui.action('保存到绘制',async()=>{
    if(!studio)throw Error('请重新选择摄影预设');
    status.textContent='正在保存分层图像…';
    await ui.verify();
    const result=await ctx.bridge.savePoster(ctx.project.origin(),compose(true,true));
    if(signal.aborted||ctx.project.document?.id!==doc.id)return;
    ui.dispose();ctx.bridge.openImage(result.documentId,result.layerId);
  },true);
  void ui.run(load);
}
