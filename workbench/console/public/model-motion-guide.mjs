import {meshGuideDirection} from './uv-selection-geometry.mjs';

// Screen-space cues only. Never add helpers to the scene, picker or render.
export function createMotionGuide(view,signal){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.classList.add('model-motion-guide');
  svg.setAttribute('aria-hidden','true');
  svg.style.display='none';
  svg.innerHTML='<path class="axis"/><path class="tether"/><path class="direction" d="M-10 0H-21l5 -4m-5 4l5 4M10 0H21l-5 -4m5 4l-5 4"/>';
  const [axis,line,arrow]=svg.children;
  view.append(svg);
  signal.addEventListener('abort',()=>svg.remove(),{once:true});
  return (type,basis,pointer)=>{
    if(!basis||!pointer){svg.style.display='none';return;}
    const {left,top,width,height}=view.getBoundingClientRect();
    const x=pointer.clientX-left,y=pointer.clientY-top,cx=basis.cx-left,cy=basis.cy-top;
    if(![x,y,cx,cy].every(Number.isFinite)){svg.style.display='none';return;}
    const dir=meshGuideDirection(type,basis,pointer);
    line.setAttribute('d',`M${cx} ${cy}L${x} ${y}`);
    arrow.style.display=dir?'':'none';
    if(dir)arrow.setAttribute('transform',`translate(${x} ${y}) rotate(${Math.atan2(dir[1],dir[0])*180/Math.PI})`);
    if(dir&&(type==='extrude'||type==='loop')){
      const span=Math.hypot(width,height)+Math.hypot(cx,cy);
      const dx=dir[0]*span,dy=dir[1]*span;
      axis.setAttribute('d',`M${cx-dx} ${cy-dy}L${cx+dx} ${cy+dy}`);
    }else axis.removeAttribute('d');
    svg.style.display='';
  };
}
