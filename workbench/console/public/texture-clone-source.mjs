// A clone source is a surface point, never a stale position in a window.
// Reuse the viewport's picker so hidden objects and other slots cannot
// silently become donors after a zoom, orbit or workspace resize.
export function cloneSource(view,viewport,primary,slot,x,y){
  const pick=(a,b)=>{
    const hit=viewport.pickTargetUV(a,b,true);
    if(!hit||(hit.sourceMaterial??primary)!==slot)return;
    const col=Math.floor(hit.u),row=Math.floor(1-hit.v);
    if(!(col>=0&&col<10&&row>=0&&col+10*row<999))return;
    return hit;
  };
  const origin=pick(x,y);
  if(!origin)return null;
  const marker=document.createElement('span');
  marker.className='udim-clone-source';
  marker.setAttribute('aria-hidden','true');
  view.append(marker);
  let timer,disposed=false;
  function place(x,y){
    marker.hidden=false;
    marker.style.left=x+'px';
    marker.style.top=y+'px';
  }
  function locate(check=true){
    if(disposed)return null;
    const xy=viewport.screenPoint(origin.point);
    if(!xy||!view.clientWidth||!view.clientHeight){marker.hidden=true;return null;}
    const rect=view.getBoundingClientRect();
    const x=xy[0]*rect.width/view.clientWidth,y=xy[1]*rect.height/view.clientHeight;
    if(check){
      const hit=pick(rect.left+x,rect.top+y);
      if(!hit||hit.objectId!==origin.objectId||Math.abs(hit.u-origin.u)>1/32768||
         Math.abs(hit.v-origin.v)>1/32768){
        marker.hidden=true;
        return null;
      }
    }
    place(x,y);
    return [x,y];
  }
  function moved(){
    // No ray casts in the camera animation loop. Validate once it settles
    // and always recheck immediately before committing to a new stroke.
    clearTimeout(timer);
    if(locate(false))timer=setTimeout(()=>locate(),100);
  }
  view.addEventListener('viewport-camera',moved);
  const observer=new ResizeObserver(moved);
  observer.observe(view);
  moved();
  return {view,locate,place,dispose(){
    disposed=true;clearTimeout(timer);observer.disconnect();
    view.removeEventListener('viewport-camera',moved);
    marker.remove();
  }};
}
