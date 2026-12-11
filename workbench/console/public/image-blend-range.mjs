const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
export const toneStops=['暗部隐藏','暗部全显','亮部全显','亮部隐藏'];

// A joined point moves both thresholds. Pulling it apart creates a feather.
export function moveTonePoint(start,index,delta,split=false){
  const stops=[...start],first=index<2?0:2,last=first+1;
  if(start[first]===start[last]){
    if(split)index=delta>0?last:first;
    else{
      const value=clamp(start[first]+delta,start[first-1]??0,start[last+1]??255);
      stops[first]=stops[last]=value;
      return stops;
    }
  }
  stops[index]=clamp(start[index]+delta,start[index-1]??0,start[index+1]??255);
  return stops;
}

export function createToneBand({label,stops,disabled,begin,preview,finish}){
  const band=document.createElement('fieldset'),legend=document.createElement('legend');
  band.className='document-blend-range';legend.textContent=label;
  const values=document.createElement('span'),rail=document.createElement('div');
  values.className='document-tone-values';legend.append(values);
  rail.className='document-tone-rail';band.append(legend,rail);
  let drag=null,shown=[...stops],frame=null;
  const handles=toneStops.map((title,i)=>{
    const handle=document.createElement('button');
    handle.type='button';handle.className='document-tone-handle';handle.dataset.stop=String(i);
    handle.setAttribute('role','slider');handle.setAttribute('aria-label',label+' · '+title+'手柄');
    handle.title=title+' · 拖动调节，Alt / Option 拆分';handle.disabled=disabled;
    rail.append(handle);return handle;
  });
  function show(next){
    shown=next;
    const pair=i=>next[i]===next[i+1]?String(next[i]):next.slice(i,i+2).join(' / ');
    values.textContent=pair(0)+'  —  '+pair(2);
    handles.forEach((h,i)=>{
      h.style.left=(next[i]*100/255)+'%';
      h.setAttribute('aria-valuenow',String(next[i]));
      const joined=next[i]===next[i^1],first=i<2?0:2;
      h.setAttribute('aria-valuemin',String(next[(joined?first:i)-1]??0));
      h.setAttribute('aria-valuemax',String(next[(joined?first+1:i)+1]??255));
    });
  }
  function update(delta){
    const next=moveTonePoint(drag.start,drag.index,delta,drag.split);
    if(next.every((v,i)=>v===shown[i]))return;
    show(next);
    if(frame===null)frame=requestAnimationFrame(()=>{
      frame=null;if(drag&&rail.isConnected)preview(shown,drag.origin);
    });
  }
  function end(save){
    if(!drag)return;
    const {origin,pointer,start,index}=drag;drag=null;
    if(frame!==null){cancelAnimationFrame(frame);frame=null;}
    if(pointer!=null&&rail.hasPointerCapture(pointer))rail.releasePointerCapture(pointer);
    delete rail.dataset.dragging;
    const changed=save&&shown.some((v,i)=>v!==start[i]);
    if(!changed)show(start);
    finish(changed?shown:null,origin,index);
  }
  rail.onpointerdown=e=>{
    if(disabled||drag||e.button!==0)return;
    const rect=rail.getBoundingClientRect(),x=clamp((e.clientX-rect.left)*255/rect.width,0,255);
    const hit=e.target.closest('.document-tone-handle');
    const index=hit?Number(hit.dataset.stop):shown.reduce((best,v,i)=>Math.abs(v-x)<Math.abs(shown[best]-x)?i:best,0);
    e.preventDefault();handles[index].focus({preventScroll:true});
    const origin=begin();if(!origin)return;
    drag={origin,index,start:[...shown],x:e.clientX,width:rect.width,offset:hit?0:Math.round(x)-shown[index],pointer:e.pointerId,split:e.altKey};
    rail.setPointerCapture(e.pointerId);rail.dataset.dragging='';
    update(drag.offset);
  };
  function pointerDelta(e){return drag.offset+Math.round((e.clientX-drag.x)*255/drag.width);}
  rail.onpointermove=e=>{if(drag?.pointer===e.pointerId)update(pointerDelta(e));};
  rail.onpointerup=e=>{if(drag?.pointer===e.pointerId){update(pointerDelta(e));end(true);}};
  rail.onpointercancel=rail.onlostpointercapture=e=>{if(drag?.pointer===e.pointerId)end(false);};
  rail.onkeydown=e=>{
    if(e.key==='Escape'&&drag){e.preventDefault();e.stopPropagation();end(false);return;}
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)||disabled||e.ctrlKey||e.metaKey)return;
    e.preventDefault();e.stopPropagation();
    if(drag?.pointer!=null)return;
    if(!drag){
      const origin=begin();if(!origin)return;
      drag={origin,index:Number(e.target.dataset.stop),start:[...shown],delta:0,split:e.altKey};
    }
    drag.delta=e.key==='Home'?-255:e.key==='End'?255:drag.delta+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?10:1);
    update(drag.delta);
  };
  rail.onkeyup=e=>{if(drag&&drag.pointer==null&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.stopPropagation();end(true);}};
  rail.onfocusout=()=>{if(drag)end(false);};
  show(stops);
  return {band,show,cancel:()=>end(false)};
}
