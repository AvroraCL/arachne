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
async function local(id,name){
  const response=await (await caches.open('arachne-soundtrack-v1')).match(url(id));
  if(!response)throw Error('本机缺少音频，请替换或静音 '+name);
  return response;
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

// Offsets are in the source timeline, independent of export stride.
export function mixBlock(layers,first,count){
  const data=new Float32Array(count*2);
  for(const {buffer,offset,volume} of layers){
    const from=Math.max(0,offset-first),to=Math.min(count,offset+buffer.length-first);
    for(let ch=0;ch<2;ch++){
      const samples=buffer.getChannelData(Math.min(ch,buffer.numberOfChannels-1));
      for(let i=from;i<to;i++)data[ch*count+i]+=samples[i+first-offset]*volume;
    }
  }
  for(let i=0;i<data.length;i++)data[i]=Math.min(1,Math.max(-1,data[i]));
  return data;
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
    const blob=await (await local(track.id,track.name)).blob();
    await attach(doc,track.id,blob);
    return {...track,packed:true};
  }
  async function mix(tracks,start,fps,samples,cancelled=()=>false){
    const layers=[],project=projectId();
    const key=t=>t.packed?project+'/'+t.id:t.id;
    for(const k of decoded.keys())if(!tracks.some(t=>key(t)===k))decoded.delete(k);
    for(const t of tracks){
      const offset=Math.round((t.start-start)*rate/fps);
      if(t.muted||!t.volume||offset>=samples||offset+t.duration*rate<=0)continue;
      if(cancelled())break;
      const k=key(t);
      if(!decoded.has(k)){
        const bytes=t.packed?await packedBytes(project,t):await (await local(t.id,t.name)).arrayBuffer();
        if(cancelled())break;
        const buffer=await context().decodeAudioData(bytes);
        if(cancelled())break;
        decoded.set(k,buffer);
      }
      layers.push({buffer:decoded.get(k),offset,volume:t.volume});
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
    for(const {buffer,offset,volume} of layers){
      const when=Math.max(offset/rate,elapsed),skip=when-offset/rate;
      if(skip>=buffer.duration||when>=length)continue;
      const source=c.createBufferSource(),level=c.createGain();
      source.buffer=buffer;level.gain.value=volume;
      source.connect(level).connect(c.destination);nodes.push([source,level]);
      source.start(now+(when-elapsed),skip,length-when);
    }
  }
  return {load,changeStorage,start,stop,mix,dispose(){stop();ctx?.close();decoded.clear();}};
}
