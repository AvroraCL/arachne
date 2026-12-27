import {CatmullRomCurve3,Vector3} from 'three';
import {pathStamps} from './uv-selection-geometry.mjs';
import {fullStrokeSurface} from './texture-layers.mjs';
import {textureInk} from './paint-channels.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';

export function pathControls(root){
  root.innerHTML=`<div class="texture-line"><label>印章</label><select aria-label="路径图案">
    <option value="rivet">铆钉</option><option value="stitch">缝线</option>
    <option value="weld">焊缝</option><option value="stripe">警戒条纹</option>
    <optgroup label="粒子"><option value="rain">雨痕</option><option value="mud">泥浆飞溅</option><option value="flow">液体流淌</option></optgroup></select>
    <label><input type="checkbox" checked data-smooth>平滑</label></div>
    <div class="texture-line"><label>间距 %</label><input type="number" aria-label="路径间距" min="5" max="800" value="135" required>
    <label>方向 °</label><input type="number" aria-label="路径方向" min="-360" max="360" value="0" required></div>
    <div class="texture-line" hidden data-particles><label>扩散 %</label><input type="number" aria-label="粒子扩散" min="0" max="400" value="100" required>
    <label>重力 %</label><input type="number" aria-label="粒子重力" min="0" max="400" value="100" required></div>`;
  const shape=root.querySelector('select'),[smooth,spacing,angle,spread,gravity]=root.querySelectorAll('input');
  for(const [key,input] of Object.entries({shape,smooth,spacing,angle,spread,gravity}))
    input.dataset.flow='texture.pattern.'+key;
  smooth.setAttribute('aria-label','平滑路径');
  shape.onchange=()=>{
    spacing.value=({rivet:135,stitch:118,weld:26,stripe:90,rain:38,mud:85,flow:80})[shape.value];
    root.querySelector('[data-particles]').hidden=!['rain','mud','flow'].includes(shape.value);
  };
  enhanceSelectMenu(shape);
  const graph=nodeEditor(root);
  return ()=>({...graph(),spread:spread.valueAsNumber,gravity:gravity.valueAsNumber,shape:shape.value,smooth:smooth.checked,spacing:+spacing.value,angle:+angle.value});
}

export function planPath(points,diameter,options){
  if(options.smooth&&points.length>2){
    const curve=new CatmullRomCurve3(points.map(([x,y])=>new Vector3(x,y,0)));
    points=curve.getPoints(points.length*3).map(p=>[p.x,p.y]);
  }
  return pathStamps({...options,diameter,points,step:Math.max(1,diameter*options.spacing/100)});
}

export function drawPath(ctx,stamps,diameter,config,channel,ink){
  ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
  for(const [x,y,angle,scale,mix,rough,height] of stamps){
    const size=scale*diameter;
    ctx.save();
    ctx.translate(x,y);ctx.rotate(angle);ctx.scale(size,size);
    ctx.fillStyle=stampInk(channel,ink,config,mix,rough,height);
    if(['rivet','rain','mud','flow'].includes(config.shape)){
      ctx.beginPath();ctx.arc(0,0,.48,0,Math.PI*2);ctx.fill();
    }else if(config.shape==='stitch'){
      ctx.beginPath();ctx.roundRect(-.48,-.14,.96,.28,.14);ctx.fill();
    }else if(config.shape==='weld'){
      ctx.beginPath();ctx.ellipse(0,0,.34,.5,0,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='rgba(0,0,0,.22)';
      ctx.beginPath();ctx.ellipse(-.12,0,.2,.44,0,0,Math.PI*2);ctx.fill();
    }else{
      ctx.beginPath();ctx.moveTo(-.45,-.5);ctx.lineTo(0,-.5);ctx.lineTo(.45,.5);ctx.lineTo(0,.5);ctx.fill();
    }
    ctx.restore();
  }
}

// An 11-byte sample carries UV destination and screen source. Reuse visibility
// and projection across channels, including changes in tile resolution.
export function stampOverlay(side,{runs},image,allocate=fullStrokeSurface,opacity=100){
  let x0=side,y0=side,x1=0,y1=0;
  const word=i=>runs.getUint16(i,true);
  for(let i=0;i<runs.byteLength;i+=11){
    const y=word(i),x=word(i+2);
    x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
  }
  const layer=allocate(side,x0,y0,x1-x0+1,y1-y0+1);
  const ctx=layer.surface.getContext('2d',{willReadFrequently:side>=2048});
  const out=ctx.createImageData(x1-x0+1,y1-y0+1);
  for(let i=0;i<runs.byteLength;i+=11){
    const a=4*((word(i)-y0)*out.width+word(i+2)-x0);
    const b=4*(word(i+6)*image.width+word(i+4));
    for(let k=0;k<4;k++)out.data[a+k]=image.data[b+k];
    if(opacity!==100)out.data[a+3]=Math.round(image.data[b+3]*opacity/100);
  }
  ctx.putImageData(out,x0-layer.left,y0-layer.top);
  return layer;
}

// Each row is a link from a signal node to a stamp property. The Rust planner
// evaluates links in display order and shares the result with the live preview.
function nodeEditor(root){
  const editor=document.createElement('details');
  editor.innerHTML=`<summary>笔刷节点</summary>
    <div class="texture-line"><label>种子</label><input type="number" min="0" max="4294967295" value="42" required aria-label="笔刷种子">
    <label>副色</label><input type="color" aria-label="印章副色" value="#ff8b29">
    <button type="button">添加节点</button></div>
    <div data-nodes></div><small>粗糙度和高度需在同步通道中勾选。</small>`;
  root.append(editor);
  const list=editor.querySelector('[data-nodes]'),[seed,tint]=editor.querySelectorAll('input');
  seed.dataset.flow='texture.pattern.seed';
  tint.dataset.flow='texture.pattern.tint';
  editor.querySelector('button').onclick=()=>{
    if(list.childElementCount>=16)return;
    const node=document.createElement('div');
    node.innerHTML=`<div class="texture-line">
      <select aria-label="信号节点"><option value="random">随机</option><option value="wave">波形</option>
      <option value="ramp">渐变</option><option value="alternating">交替</option></select>→
      <select aria-label="印章输出"><option value="size">大小</option><option value="angle">旋转</option>
      <option value="tint">颜色</option><option value="height">高度</option><option value="roughness">粗糙度</option></select>
      <button type="button" aria-label="移除笔刷节点">×</button></div>
      <div class="texture-line"><label>幅度 %</label><input type="number" aria-label="节点幅度" min="-100" max="100" required value="30">
      <label hidden>周期</label><input hidden type="number" min="1" max="4096" aria-label="节点周期" required value="8"></div>`;
    list.append(node);
    const [source,target]=node.querySelectorAll('select'),[gain,period]=node.querySelectorAll('input');
    source.onchange=()=>period.hidden=period.previousElementSibling.hidden=source.value!=='wave';
    node.querySelector('button').onclick=()=>node.remove();
    node.read=()=>({source:source.value,target:target.value,gain:+gain.value/100,period:+period.value});
    enhanceSelectMenu(source);enhanceSelectMenu(target);
  };
  return ()=>({seed:+seed.value,tint:tint.value,nodes:Array.from(list.children,n=>n.read())});
}

function stampInk(key,ink,{tint},amount,rough,height){
  if(key==='height'||key==='roughness'){
    const byte=Math.round(255*(key==='height'?height:rough));
    return 'rgb('+[byte,byte,byte]+')';
  }
  if(amount===0)return textureInk(key,ink);
  const rgb=[1,3,5].map(i=>Math.round(parseInt(ink.slice(i,i+2),16)*(1-amount)+parseInt(tint.slice(i,i+2),16)*amount));
  return 'rgb('+(key==='color'||key==='emission'?rgb:[rgb[0],rgb[0],rgb[0]])+')';
}
