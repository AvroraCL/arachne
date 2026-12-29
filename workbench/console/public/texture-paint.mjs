import {textureInk,textureLabel} from './paint-channels.mjs';
import {bitmapForBase,tilePng} from './texture-output.mjs';
import {textureLayout,tileSize} from './texture-layout.mjs';

function trace(ctx,stroke){
  const {points,ink,width}=stroke;
  ctx.lineCap=ctx.lineJoin='round';
  ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=width;
  ctx.beginPath();
  if(points.length===1){
    ctx.arc(...points[0],width/2,0,Math.PI*2);ctx.fill();
  }else{
    ctx.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)ctx.lineTo(...points[i]);
    ctx.stroke();
  }
}

// Edit a small proof. Only replay the vector strokes at output size on Apply.
export async function paintTile(doc,name,number,channel,initial,signal){
  const size=tileSize(textureLayout(doc,name),number),edge=Math.min(1024,size);
  const blob=await tilePng(doc,name,number,channel,signal);
  signal.throwIfAborted();
  const proof=await bitmapForBase(blob,channel,{resizeWidth:edge,resizeHeight:edge,resizeQuality:'high',signal});
  const dialog=document.createElement('dialog');
  dialog.className='udim-paint';
  dialog.innerHTML=`<header><strong></strong><span></span></header>
    <canvas aria-label="绘制瓦片"></canvas>
    <footer><input type="color" aria-label="笔刷颜色"><label>直径 <input type="number" aria-label="画笔直径" min="1" step="1"> px</label>
    <button data-undo>撤销</button><button data-redo>重做</button><button data-cancel>取消</button><button data-apply>应用</button></footer>`;
  const find=q=>dialog.querySelector(q),canvas=find('canvas'),ctx=canvas.getContext('2d');
  const color=find('input'),width=find('[type=number]'),undo=find('[data-undo]'),redo=find('[data-redo]'),apply=find('[data-apply]');
  find('strong').textContent=name+'  ·  '+number+'  /  '+textureLabel(channel);
  find('span').textContent=size+' × '+size;
  color.value=initial;width.max=size;width.value=Math.max(1,size/64);
  canvas.width=canvas.height=edge;
  ctx.scale(edge/size,edge/size);
  const past=[],future=[];
  let drawing;
  function redraw(){
    ctx.clearRect(0,0,size,size);ctx.drawImage(proof,0,0,size,size);
    for(const stroke of past)trace(ctx,stroke);
    undo.disabled=apply.disabled=!past.length;redo.disabled=!future.length;
  }
  undo.onclick=()=>{if(!drawing&&past.length){future.push(past.pop());redraw();}};
  redo.onclick=()=>{if(!drawing&&future.length){past.push(future.pop());redraw();}};
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();(e.shiftKey?redo:undo).click();}
  };
  function xy(e){
    const rect=canvas.getBoundingClientRect();
    return [(e.clientX-rect.left)*size/rect.width,(e.clientY-rect.top)*size/rect.height];
  }
  canvas.onpointerdown=e=>{
    if(e.button!==0||drawing)return;
    canvas.setPointerCapture(e.pointerId);
    const ink=textureInk(channel,color.value);
    drawing={ink,width:Math.max(1,Math.min(size,Math.round(+width.value)||1)),points:[xy(e)]};
    future.length=0;past.push(drawing);trace(ctx,drawing);
  };
  canvas.onpointermove=e=>{
    if(!drawing||!canvas.hasPointerCapture(e.pointerId))return;
    const point=xy(e);
    trace(ctx,{...drawing,points:[drawing.points.at(-1),point]});
    drawing.points.push(point);
  };
  canvas.onlostpointercapture=()=>{drawing=null;redraw();};
  const cancel=()=>dialog.close('cancel');
  find('[data-cancel]').onclick=cancel;
  apply.onclick=()=>dialog.close('apply');
  try{
    signal.throwIfAborted();redraw();document.body.append(dialog);
    const closed=new Promise(resolve=>dialog.onclose=resolve);
    signal.addEventListener('abort',cancel,{once:true});dialog.showModal();
    await closed;signal.throwIfAborted();
    if(dialog.returnValue!=='apply')return null;
    if(!past.length)return null;
    const overlay=document.createElement('canvas');
    overlay.width=overlay.height=size;
    const target=overlay.getContext('2d');
    for(const stroke of past)trace(target,stroke);
    return overlay;
  }finally{
    signal.removeEventListener('abort',cancel);proof.close();canvas.width=canvas.height=1;dialog.remove();
  }
}
