import {drawingOverlay} from './drawing-overlay.mjs';
import {documentClip} from './image-document-size.mjs';
import {documentGeometry} from './uv-selection-geometry.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

export function cropDrawing(options){
  const {doc,canvas,commit,choice}=options,{width:w,height:h}=doc;
  const [u,v,right,bottom]=documentClip(doc);
  let rect=[0,0,w,h],angle=0,drag,align=false;
  const ui=drawingOverlay({...options,title:'裁剪',finishKey:'c',apply:()=>{
    const [left,top,width,height]=rect;
    if(angle||width!==w||height!==h)return commit({left,top,width,height},angle);
  }});
  const {dialog,bar,info,surface,button,point,confirm}=ui;
  const box=document.createElement('div'),line=document.createElement('div');
  const preview=document.createElement('div'),rotated=document.createElement('canvas');
  box.className='drawing-crop-box';line.className='drawing-straight-line';
  preview.className='drawing-crop-preview';preview.hidden=line.hidden=true;
  preview.append(rotated);surface.append(preview,box,line);
  const ratios=['1:1','4:3','3:2','16:9','3:4','9:16'].map(label=>{
    const [a,b]=label.split(':');return [String(a/b),label];
  });
  const presets=choice('裁剪比例',[['0','自由比例'],['source','原始比例'],...ratios],'0',()=>{
      rect=constrain([0,0,w,h],0);draw();
    });
  const straighten=button('拉直',()=>setAlign(!align)),reset=button('重置',()=>{
    angle=0;rect=[0,0,w,h];presets.value='0';syncSelectMenu(presets);setAlign(false);draw();
  });
  straighten.title='沿画面中应当水平或垂直的线拖动，应用到关联副本';
  bar.append(presets,straighten,reset);
  function constrain(bounds,edges){
    const ratio=presets.value==='source'?w/h:Number(presets.value);
    return ratio?documentGeometry.constrainCrop(bounds,w,h,ratio,edges):bounds;
  }
  function setAlign(active){
    align=active;straighten.setAttribute('aria-pressed',String(active));
    box.classList.toggle('aligning',active);line.hidden=true;draw();
  }
  for(const [edges,x,y,cursor] of [[5,0,0,'nwse'],[4,50,0,'ns'],[6,100,0,'nesw'],[2,100,50,'ew'],
      [10,100,100,'nwse'],[8,50,100,'ns'],[9,0,100,'nesw'],[1,0,50,'ew']]){
    const handle=document.createElement('i');handle.dataset.edge=edges;
    Object.assign(handle.style,{left:x+'%',top:y+'%',cursor:cursor+'-resize'});box.append(handle);
  }
  function draw(){
    const [x,y,width,height]=rect;
    Object.assign(box.style,{left:x/w*100+'%',top:y/h*100+'%',width:width/w*100+'%',height:height/h*100+'%'});
    const matrix=new DOMMatrix(getComputedStyle(canvas).transform);
    box.style.setProperty('--handle',8/Math.hypot(matrix.a,matrix.b)+'px');
    preview.hidden=!angle;rotated.style.transform='rotate('+angle+'deg)';
    info.textContent=align?'沿水平或垂直参照线拖动':width+' × '+height+' px'+(angle?'　'+angle.toFixed(2)+'°　生成关联副本':'');
  }
  function pixel(e){
    const [x,y]=point(e);
    return documentGeometry.cropPointer(w,h,(x-u)/(right-u),(y-v)/(bottom-v));
  }
  function update(e){
    const [x,y]=pixel(e),{start:[a,b],edges,original}=drag;
    if(align){
      const dx=(x-a)*surface.offsetWidth/w,dy=(y-b)*surface.offsetHeight/h;
      line.hidden=false;
      Object.assign(line.style,{left:a/w*100+'%',top:b/h*100+'%',width:Math.hypot(dx,dy)+'px',transform:'rotate('+Math.atan2(dy,dx)+'rad)'});
      return;
    }
    if(drag.move){
      const [left,top,width,height]=original;
      rect=[Math.max(0,Math.min(w-width,left+x-a)),Math.max(0,Math.min(h-height,top+y-b)),width,height];
    }else{
      const [left,top,width,height]=original;
      const bounds=edges?[left,top,left+width,top+height]:[a,b,a,b];
      rect=constrain(documentGeometry.cropDrag(bounds,w,h,x,y,edges),edges||((x<a?1:2)|(y<b?4:8)));
    }
    draw();
  }
  surface.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    const edges=Number(e.target.dataset.edge)||0;
    // Drag inside to move. A full-size frame can be redrawn immediately.
    drag={edges,start:pixel(e),original:rect,id:e.pointerId,
      move:e.target===box&&!e.shiftKey&&(rect[2]<w||rect[3]<h)};
    surface.setPointerCapture(e.pointerId);e.preventDefault();
  };
  surface.onpointermove=e=>{if(drag?.id===e.pointerId)update(e);};
  surface.onpointerup=e=>{
    if(drag?.id!==e.pointerId)return;
    const [x,y]=pixel(e),[a,b]=drag.start;
    if(align){
      angle=Number((angle+documentGeometry.straighten(x-a,y-b)).toFixed(4));
      if(angle>45)angle-=90;
      if(angle< -45)angle+=90;
      if(angle){
        const scale=Math.min(1,2048/Math.max(w,h));
        rotated.width=Math.max(1,Math.round(w*scale));rotated.height=Math.max(1,Math.round(h*scale));
        rotated.getContext('2d').drawImage(canvas,0,0,rotated.width,rotated.height);
      }
      setAlign(false);
    }else if(x===a&&y===b)rect=drag.original;
    else update(e);
    drag=null;draw();
  };
  surface.onlostpointercapture=()=>{if(drag){rect=drag.original;drag=null;line.hidden=true;draw();}};
  surface.ondblclick=()=>{if(!align)confirm.click();};
  dialog.addEventListener('keydown',e=>{if(drag)e.preventDefault();});
  ui.show();enhanceSelectMenu(presets);setAlign(false);
}
