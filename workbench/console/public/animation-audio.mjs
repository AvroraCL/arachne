// Keep audio bytes out of project history and WASM frame batches.
export function waveform(channels,length,count=2048){
  const peaks=[];
  for(let i=0;i<count;i++){
    let value=0;
    for(const c of channels)for(let j=Math.floor(length*i/count);j<Math.floor(length*(i+1)/count);j++)value=Math.max(value,Math.abs(c[j]));
    peaks.push(Math.min(1,Math.round(value*1000)/1000));
  }
  return peaks;
}
const url=id=>new URL('/animation-audio/'+id,location.origin).href;
const trackURL=(project,id)=>'/api/projects/'+encodeURIComponent(project)+'/soundtrack/'+encodeURIComponent(id);
async function fingerprint(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
async function attach(doc,id,blob){
  const response=await fetch(trackURL(doc.id,id)+'?revision='+doc.revision,{
    method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob
  });
  if(!response.ok)throw Error((await response.json()).error||'无法在工程内保存音频');
}
async function localBytes(id,name){
  const store=await caches.open('arachne-soundtrack-v1');
  const digest=id.toLowerCase();
  const response=await store.match(url(digest))??(id!==digest&&await store.match(url(id)));
  if(!response)throw Error('本机缺少音频，请替换或静音 '+name);
  const bytes=await response.arrayBuffer();
  if(await fingerprint(bytes)!==digest)throw Error('本机音频校验失败，请重新选择文件 '+name);
  return bytes;
}
async function packedBytes(project,track){
  const response=await fetch(trackURL(project,track.id));
  if(!response.ok)throw Error('工程缺少音频，请替换或静音 '+track.name);
  const bytes=await response.arrayBuffer();
  if(await fingerprint(bytes)!==track.id)throw Error('工程音频校验失败，请重新选择文件 '+track.name);
  return bytes;
}
export const audioTracks=clip=>clip.sounds?.length?clip.sounds:clip.audio?[clip.audio]:[];
export const rate=48000;

// The first retained sample sits on track.start. Keep hidden source samples
// available for extending a cut and for changing the scene's frame rate.
export function soundWindow(track,total=Math.round(track.duration*rate)){
  const {head=0,tail=0,fadeIn=0,fadeOut=0}=track.cut??{};
  const length=Math.max(0,total-head-tail);
  const rise=Math.min(length,fadeIn);
  return {head,tail,length,fadeIn:rise,fadeOut:Math.min(length-rise,fadeOut)};
}
export function soundEdit(track,changes){
  const total=Math.round(track.duration*rate);
  const cut={head:0,tail:0,fadeIn:0,fadeOut:0,...track.cut,...changes};
  if(Object.values(cut).some(v=>!Number.isSafeInteger(v)||v<0)||cut.head+cut.tail>=total)
    throw Error('裁切后需保留一段音频');
  const length=total-cut.head-cut.tail;
  // When trimming inward, first shorten the fade at that edge.
  const near='tail' in changes||'fadeOut' in changes?'fadeOut':'fadeIn';
  const far=near==='fadeIn'?'fadeOut':'fadeIn';
  cut[far]=Math.min(length,cut[far]);
  cut[near]=Math.min(cut[near],length-cut[far]);
  return Object.values(cut).some(v=>v)?cut:undefined;
}
export function cutToFrame(track,edge,frame,fps){
  const {head,length,tail}=soundWindow(track);
  const n=Math.round((frame-track.start+(edge==='tail'?1:0))*rate/fps);
  if(n<1||n>=length)throw Error('请将播放头移到音轨要剪切的位置');
  return edge==='head'?{start:frame,cut:soundEdit(track,{head:head+n})}:
    {cut:soundEdit(track,{tail:tail+length-n})};
}

// Edge drags move in timeline frames but retain sub-frame source offsets.
export function dragSound(track,part,frames,fps){
  if(!Number.isInteger(frames)||!frames||!(fps>0))return track;
  const {head,tail,length}=soundWindow(track);
  const limit=(n,min,max)=>Math.max(min,Math.min(max,n));
  const position=limit(track.start+frames,-100000,100000);
  if(part==='move')return position===track.start?track:{...track,start:position};
  // Round the two directions symmetrically. At 29 or 59 fps a rounded
  // sample count divided by the rate can sit just below a whole frame.
  const samples=n=>Math.sign(n)*Math.round(Math.abs(n)*rate/fps);
  const whole=n=>{const q=Math.floor(n*fps/rate);return samples(q+1)<=n?q+1:q;};
  const available=whole(length-1);
  if(part==='head'){
    const delta=limit(position-track.start,-whole(head),available);
    if(!delta)return track;
    return {...track,start:track.start+delta,cut:soundEdit(track,{head:head+samples(delta)})};
  }
  if(part==='tail'){
    const delta=limit(frames,-available,whole(tail));
    if(!delta)return track;
    return {...track,cut:soundEdit(track,{tail:tail-samples(delta)})};
  }
  return track;
}

// A linear ramp has the same endpoints in Web Audio and exported PCM.
// The index is always relative to the cut, including when seeking or looping.
function gainAt(n,length,fadeIn,fadeOut){
  return n<fadeIn?n/fadeIn:n>length-fadeOut?(length-n)/fadeOut:1;
}
export function scheduleGain(gain,layer,skip,at){
  const {length,fadeIn,fadeOut,volume}=layer;
  gain.setValueAtTime(volume*gainAt(skip,length,fadeIn,fadeOut),at);
  if(fadeIn>skip)gain.linearRampToValueAtTime(volume,at+(fadeIn-skip)/rate);
  if(fadeOut){
    const flat=length-fadeOut;
    if(flat>skip&&flat>fadeIn)gain.setValueAtTime(volume,at+(flat-skip)/rate);
    gain.linearRampToValueAtTime(0,at+(length-skip)/rate);
  }
}

// Offsets are in the source timeline, independent of export stride.
export function mixBlock(layers,first,count){
  const data=new Float32Array(count*2);
  for(const {buffer,offset,volume,head=0,length=buffer.length,fadeIn=0,fadeOut=0} of layers){
    const from=Math.max(0,offset-first),to=Math.min(count,offset+length-first);
    if(from>=to)continue;
    for(let ch=0;ch<2;ch++){
      const samples=buffer.getChannelData(Math.min(ch,buffer.numberOfChannels-1));
      if(!fadeIn&&!fadeOut){
        for(let i=from;i<to;i++)data[ch*count+i]+=samples[head+i+first-offset]*volume;
      }else for(let i=from;i<to;i++){
        const n=i+first-offset;
        data[ch*count+i]+=samples[head+n]*volume*gainAt(n,length,fadeIn,fadeOut);
      }
    }
  }
  for(let i=0;i<data.length;i++)data[i]=Math.min(1,Math.max(-1,data[i]));
  return data;
}
function timelineOffset(t,start,fps,samples){
  const offset=Math.round((t.start-start)*rate/fps);
  return t.muted||!t.volume||offset>=samples||offset+soundWindow(t).length<=0?null:offset;
}

// A headless render gets a fresh browser profile. A local-only source must
// never be guessed from a path or another project's cache.
export function filmAudioPlan(clip,{start,end},mode='auto'){
  const sources=audioTracks(clip);
  if(mode==='off')return {tracks:[],skippedLocal:0};
  const samples=Math.round((end+1-start)*rate/clip.fps);
  const active=sources.filter(t=>timelineOffset(t,start,clip.fps,samples)!==null);
  const tracks=active.filter(t=>t.packed),skippedLocal=active.length-tracks.length;
  if(mode==='on'){
    if(skippedLocal)throw Error('有 '+skippedLocal+' 条音轨仅在本机缓存，请在动画属性的音频页选择「收集到工程」');
    if(!tracks.length)throw Error('所选帧内没有可混入的音轨，请检查起点、裁切、音量和静音');
  }
  return {tracks,skippedLocal};
}

export function soundtrack(projectId=()=>null){
  let ctx,token=0;
  const nodes=[],decoded=new Map();
  function context(){return ctx??=new AudioContext({sampleRate:rate});}
  async function load(file,start,{embedded=false,project}={}){
    if(file.size>64*1024*1024)throw Error('音频超过 64 MiB，请先裁剪');
    const bytes=await file.arrayBuffer();
    const id=await fingerprint(bytes);
    const audio=await context().decodeAudioData(bytes);
    const peaks=waveform(Array.from({length:audio.numberOfChannels},(_,i)=>audio.getChannelData(i)),audio.length);
    if(project){
      await attach(project,id,file);
    }else if(embedded){
      decoded.clear();
      decoded.set(id,audio);
    }else{
      const store=await caches.open('arachne-soundtrack-v1');
      await store.put(url(id),new Response(file));
    }
    return {id,name:file.name,peaks,start,volume:.75,muted:false,duration:audio.duration,...(project?{packed:true}:{})};
  }
  async function changeStorage(doc,track){
    if(track.packed){
      const bytes=await packedBytes(doc.id,track);
      const store=await caches.open('arachne-soundtrack-v1');
      await store.put(url(track.id),new Response(bytes));
      return {...track,packed:undefined};
    }
    const bytes=await localBytes(track.id,track.name);
    const id=track.id.toLowerCase();
    await attach(doc,id,bytes);
    return {...track,id,packed:true};
  }
  async function mix(tracks,start,fps,samples,cancelled=()=>false){
    const layers=[],project=projectId();
    const key=t=>t.packed?project+'/'+t.id:t.id;
    for(const k of decoded.keys())if(!tracks.some(t=>key(t)===k))decoded.delete(k);
    for(const t of tracks){
      const offset=timelineOffset(t,start,fps,samples);
      if(offset===null)continue;
      if(cancelled())break;
      const k=key(t);
      if(!decoded.has(k)){
        const bytes=t.packed?await packedBytes(project,t):await localBytes(t.id,t.name);
        if(cancelled())break;
        const buffer=await context().decodeAudioData(bytes);
        if(cancelled())break;
        decoded.set(k,buffer);
      }
      const buffer=decoded.get(k),window=soundWindow(t,buffer.length);
      if(window.length>0&&window.length+offset>0)layers.push({buffer,offset,volume:t.volume,...window});
    }
    return layers;
  }
  function stop(){
    token++;
    for(const [source,level] of nodes.splice(0)){source.stop();source.disconnect();level.disconnect();}
  }
  async function start(tracks,frame,fps,began,until){
    stop();if(!tracks.length)return;
    const n=token,c=context();await c.resume();
    const length=(until+1-frame)/fps;
    const layers=await mix(tracks,frame,fps,length*rate,()=>n!==token);
    if(n!==token)return;
    const elapsed=(performance.now()-began)/1000,now=c.currentTime;
    for(const layer of layers){
      const {buffer,offset,head}=layer;
      const when=Math.max(offset/rate,elapsed),skip=Math.max(0,Math.round(when*rate)-offset);
      if(skip>=layer.length||when>=length)continue;
      const source=c.createBufferSource(),level=c.createGain(),at=now+(when-elapsed);
      source.buffer=buffer;
      scheduleGain(level.gain,layer,skip,at);
      source.connect(level).connect(c.destination);nodes.push([source,level]);
      source.start(at,(head+skip)/rate,Math.min(length-when,(layer.length-skip)/rate));
    }
  }
  return {load,changeStorage,start,stop,mix,dispose(){stop();ctx?.close();decoded.clear();}};
}
