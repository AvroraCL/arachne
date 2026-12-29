import {audioTracks,dragSound,soundWindow,rate} from './animation-audio.mjs';

// Draw the audio lanes only on layout or clip changes. During playback a
// separate playhead moves over the retained waveform, as on the dope sheet.
export function mountWaveform({body,wave,sound,plot,s,x,inverse,shadeOutside}){
  const line=document.createElement('div');
  line.className='motion-wave-head';line.hidden=true;plot.append(line);
  wave.tabIndex=0;
  wave.title='单击定位播放头，拖动波形移动音轨，拖动两端裁切，Esc 取消';
  let drag=null,layout,previous,token,lane,pending=false;
  const cancelled=()=>drag&&(drag.clip!==s.clip||drag.revision!==s.document?.revision||
    drag.frame!==s.frame||s.playing||s.exporting||drag.index!==s.soundIndex);
  const cursor=()=>{
    if(wave.hidden||!layout)return;
    const p=x(s.frame);
    line.hidden=p<0||p>layout.w;
    if(!line.hidden)line.style.transform='translateX('+Math.round(p)+'px)';
  };
  const trackRange=t=>{
    const trim=soundWindow(t),start=x(t.start),px=layout.span*s.clip.fps/rate;
    return {...trim,start,px,end:start+trim.length*px};
  };
  function paint(c,a,row){
    const {length,head,fadeIn,fadeOut,start,end,px}=trackRange(a);
    if(end<=0||start>=layout.w||!length)return;
    const y=lane*row,color=a.muted?'#888':row%2?'#7db2e2':'#6ecab0';
    const active=row===s.soundIndex;
    c.save();c.beginPath();c.rect(start,y,end-start,lane);c.clip();
    c.fillStyle=color+(active?'48':'24');c.fillRect(start,y,end-start,lane);
    const scale=layout.span*s.clip.fps*a.duration/Math.max(1,a.peaks.length);
    const origin=start-head*px;
    c.fillStyle=color;
    for(let i=0;i<a.peaks.length;i++){
      const left=origin+i*scale;
      if(left+scale<start)continue;
      if(left>=end)break;
      const amp=(lane/2-2)*a.peaks[i];
      c.fillRect(left,y+lane/2-amp,Math.max(1,scale),1+2*amp);
    }
    if((fadeIn||fadeOut)&&lane>=10){
      const high=y+2,low=y+lane-2;
      c.beginPath();c.moveTo(start,fadeIn?low:high);
      c.lineTo(start+fadeIn*px,high);c.lineTo(end-fadeOut*px,high);c.lineTo(end,fadeOut?low:high);
      c.strokeStyle='#fff9';c.stroke();
    }
    if(active&&end-start>=18){
      c.fillStyle='#ffffff90';
      c.fillRect(start,y+1,2,lane-2);c.fillRect(end-2,y+1,2,lane-2);
    }
    c.restore();
  }
  function render(){
    const tracks=audioTracks(s.clip),height=lane*tracks.length;
    const c=wave.getContext('2d');
    c.setTransform(layout.ratio,0,0,layout.ratio,0,0);
    c.clearRect(0,0,layout.w,height);
    tracks.forEach((a,i)=>paint(c,drag?.index===i?drag.next:a,i));
    shadeOutside(c,height,s.clip.start,s.clip.end+1,'#0005');
    if(drag?.next!==drag?.track){
      const t=drag.next,r=trackRange(t);
      const text=drag.part==='move'?'第 '+t.start+' 帧':(r.length/rate).toFixed(3)+' s';
      c.font='12px system-ui';c.textBaseline='middle';
      const width=c.measureText(text).width+12;
      const p=Math.max(0,Math.min(layout.w-width,(drag.part==='tail'?r.end:r.start)+5));
      const y=Math.max(9,Math.min(height-9,(drag.index+.5)*lane));
      c.fillStyle='#161b20ed';c.fillRect(p,y-9,width,18);c.fillStyle='#fff';c.fillText(text,p+6,y);
    }
  }
  function release(){
    const old=drag;drag=null;
    if(old&&wave.hasPointerCapture(old.id))wave.releasePointerCapture(old.id);
    wave.style.cursor='';
    return old;
  }
  function cancel(restore=false){
    if(!drag)return;
    const revert=restore&&!cancelled(),old=release();
    if(revert&&old.previousIndex!==s.soundIndex)s.focusSound(old.previousIndex);
    else render();
  }
  function draw({graph,w,span,range,reason}){
    const tracks=audioTracks(s.clip);
    wave.hidden=sound.hidden=!tracks.length||graph;
    if(wave.hidden){line.hidden=true;release();token=null;return;}
    const ratio=devicePixelRatio||1;
    const key=[w,range.start,range.end,s.clip.fps,ratio,s.soundIndex].join('/');
    if(drag&&(reason==='escape'||cancelled()||token!==key)){release();token=null;}
    if(s.clip===previous&&key===token){cursor();return;}
    previous=s.clip;token=key;layout={w,span,ratio};
    lane=Math.min(38,Math.floor(90/tracks.length));
    const height=lane*tracks.length;
    body.style.setProperty('--wave-height',height+'px');
    wave.width=Math.round(w*ratio);wave.height=Math.round(height*ratio);
    sound.replaceChildren();sound.title=tracks.map(a=>a.name).join('\n');
    if(lane>=14)tracks.forEach((a,index)=>{
      const label=document.createElement('button');label.type='button';
      label.textContent='♫  '+a.name;label.title=a.name;
      label.style.height=lane+'px';if(a.muted)label.style.opacity=.55;
      label.setAttribute('aria-pressed',index===s.soundIndex);
      label.onclick=()=>{if(!s.exporting)s.focusSound(index);};
      sound.append(label);
    });
    else sound.textContent=tracks.length+' 条音轨';
    render();cursor();
  }
  function hit(e){
    const index=Math.floor(e.offsetY/lane),track=audioTracks(s.clip)[index];
    if(!track)return;
    const {start,end}=trackRange(track),p=e.offsetX;
    if(p<start-2||p>end+2)return;
    const wide=end-start>=18;
    const part=wide&&p<start+6?'head':wide&&p>end-6?'tail':'move';
    return {part,track,index};
  }
  wave.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||drag||pending||!layout||s.exporting)return;
    e.preventDefault();s.stop();wave.focus({preventScroll:true});
    const item=hit(e);
    if(!item){s.seek(inverse(e.offsetX));return;}
    const previousIndex=s.soundIndex;
    s.focusSound(item.index);
    wave.setPointerCapture(e.pointerId);
    drag={...item,previousIndex,next:item.track,id:e.pointerId,x:e.clientX,at:inverse(e.offsetX),frame:s.frame,
      clip:s.clip,revision:s.document?.revision};
    wave.style.cursor=item.part==='move'?'grabbing':'ew-resize';
  };
  wave.onpointermove=e=>{
    if(!drag){
      const item=hit(e);
      wave.style.cursor=!item?'crosshair':item.part==='move'?'grab':'ew-resize';
      return;
    }
    if(drag.id!==e.pointerId)return;
    if(cancelled()){cancel();return;}
    const delta=e.clientX-drag.x;
    if(!drag.moved&&Math.abs(delta)<3)return;
    drag.moved=true;
    const frames=Math.round(delta/layout.span);
    if(drag.frames===frames)return;
    drag.frames=frames;
    drag.next=dragSound(drag.track,drag.part,frames,s.clip.fps);
    render();
  };
  wave.onpointerup=async e=>{
    if(!drag||drag.id!==e.pointerId)return;
    if(cancelled()){cancel();return;}
    const old=release();
    if(!old.moved){s.seek(old.at);return;}
    if(old.next===old.track){render();return;}
    const sounds=audioTracks(old.clip).map((t,i)=>i===old.index?old.next:t);
    pending=true;
    try{await s.write({...old.clip,audio:undefined,sounds});}
    finally{pending=false;if(wave.isConnected&&!wave.hidden)render();}
  };
  wave.onpointercancel=wave.onlostpointercapture=e=>{if(drag?.id===e.pointerId)cancel(true);};
  return {draw,cursor,cancel,get active(){return !!drag;},dispose:release};
}
