import {CatmullRomCurve3,Vector3} from 'three';
import {pathStamps} from './uv-selection-geometry.mjs';
import {pageCanvas} from './texture-layers.mjs';
import {textureInk} from './paint-channels.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';

export function pathControls(root){
  root.innerHTML=`<div class="texture-line"><label>印章</label><select aria-label="路径图案">
    <option value="rivet">铆钉</option><option value="stitch">缝线</option>
    <option value="weld">焊缝</option><option value="stripe">警戒条纹</option></select>
    <label><input type="checkbox" checked data-smooth>平滑</label></div>
    <div class="texture-line"><label>间距 %</label><input type="number" aria-label="路径间距" min="5" max="800" value="135" required>
    <label>方向 °</label><input type="number" aria-label="路径方向" min="-360" max="360" value="0" required></div>`;
  const shape=root.querySelector('select'),[smooth,spacing,angle]=root.querySelectorAll('input');
  shape.onchange=()=>spacing.value=({rivet:135,stitch:118,weld:26,stripe:90})[shape.value];
  enhanceSelectMenu(shape);
  return ()=>({shape:shape.value,smooth:smooth.checked,spacing:+spacing.value,angle:+angle.value});
}

export function planPath(points,diameter,options){
  if(options.smooth&&points.length>2){
    const curve=new CatmullRomCurve3(points.map(([x,y])=>new Vector3(x,y,0)));
    points=curve.getPoints(points.length*3).map(p=>[p.x,p.y]);
  }
  return pathStamps({...options,points,step:Math.max(1,diameter*options.spacing/100)});
}

export function drawPath(ctx,stamps,diameter,config,channel,ink){
  ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
  for(const [x,y,angle,scale] of stamps){
    const size=scale*diameter;
    ctx.save();
    ctx.translate(x,y);ctx.rotate(angle);ctx.scale(size,size);
    ctx.fillStyle=textureInk(channel,ink);
    if(config.shape==='rivet'){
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
export function stampOverlay(side,{runs},image){
  const canvas=pageCanvas(side),ctx=canvas.getContext('2d');
  let x0=side,y0=side,x1=0,y1=0;
  const word=i=>runs.getUint16(i,true);
  for(let i=0;i<runs.byteLength;i+=11){
    const y=word(i),x=word(i+2);
    x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
  }
  const out=ctx.createImageData(x1-x0+1,y1-y0+1);
  for(let i=0;i<runs.byteLength;i+=11){
    const a=4*((word(i)-y0)*out.width+word(i+2)-x0);
    const b=4*(word(i+6)*image.width+word(i+4));
    for(let k=0;k<4;k++)out.data[a+k]=image.data[b+k];
  }
  ctx.putImageData(out,x0,y0);
  return canvas;
}
