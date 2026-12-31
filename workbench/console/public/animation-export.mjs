import {sequenceId,frameDirectory,sequenceArchives} from './animation-sequence.mjs';
import {framePlan} from './animation-edit.mjs';
import {aacTiming,aacPriming} from './animation-aac.mjs';
import {audioTracks,mixBlock,rate} from './animation-audio.mjs';
import {compositeAnimation,mp4Header,nextAvcLevel} from './uv-selection-geometry.mjs';

const opusBlock=960,opusDelay=312;
async function encodeSound(audio,clip,start,duration,mp4,cancelled){
  const samples=Math.round(duration*rate);
  const layers=await audio.mix(audioTracks(clip),start,clip.fps,samples,cancelled);
  if(!layers.length)return {packets:[],priming:0};
  const config={codec:mp4?'mp4a.40.2':'opus',numberOfChannels:2,sampleRate:rate,bitrate:128000};
  // Keep the leading pre-skip and end trim on separate packets. Decoders
  // can drop one of the two trims if a very short clip uses a single block.
  if(!mp4&&samples<=opusBlock-opusDelay)config.opus={frameDuration:10000};
  if(!globalThis.AudioEncoder||!(await AudioEncoder.isConfigSupported(config)).supported)
    throw Error('此浏览器不支持 '+(mp4?'AAC':'Opus')+' 编码，请换格式或取消混入音频');
  const timing=mp4?await aacTiming(config):null;
  const packets=[],step=mp4?1024:opusBlock;
  const padded=samples+(timing?.tail??0);
  let failure;
  const encoder=new AudioEncoder({output(chunk){
    const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
    packets.push({data,time:chunk.timestamp,duration:chunk.duration});
  },error:e=>{failure=e;}});
  try{
    encoder.configure(config);
    for(let i=0;i<padded;i+=step){
      if(failure)throw failure;
      if(cancelled())throw Error('已停止导出');
      const n=Math.min(step,padded-i),valid=Math.min(n,Math.max(0,samples-i));
      let data=mixBlock(layers,i,valid);
      if(valid<n){
        const silence=new Float32Array(n*2);
        silence.set(data.subarray(0,valid));silence.set(data.subarray(valid),n);data=silence;
      }
      const frame=new AudioData({format:'f32-planar',sampleRate:rate,numberOfChannels:2,
        numberOfFrames:n,timestamp:Math.round(i*1e6/rate),data});
      try{encoder.encode(frame);}finally{frame.close();}
      while(encoder.encodeQueueSize>64&&!failure&&!cancelled())await new Promise(r=>setTimeout(r,5));
    }
    await encoder.flush();
    if(failure)throw failure;
    if(!packets.length)throw Error('音频编码失败');
    return {packets,priming:mp4?aacPriming(timing,packets,samples,rate):0};
  }finally{if(encoder.state!=='closed')encoder.close();}
}

function movie(width,height,fps,step,duration,packets,priming,credits){
  const chunks=[],sync=[];
  let avcc,previous=-1;
  return {
    output(chunk,metadata){
      const config=metadata?.decoderConfig?.description;
      if(config)avcc??=Array.from(new Uint8Array(config));
      if(chunk.timestamp<=previous)throw Error('当前编码器不支持顺序输出，请改用 WebM');
      previous=chunk.timestamp;
      const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
      chunks.push(data);
      if(chunk.type==='key')sync.push(chunks.length);
    },
    finish(){
      if(chunks.length!==Math.ceil(duration/step)||!avcc)throw Error('H.264 编码不完整，请改用 WebM');
      const header=mp4Header({width,height,fps,step,duration,avcc,sync,priming,credits,
        video:chunks.map(c=>c.length),audio:packets.map(p=>p.data.length)});
      return new Blob([header,...chunks,...packets.map(p=>p.data)],{type:'video/mp4'});
    }
  };
}

// WebM timecodes are relative to each cluster and use milliseconds.
const bytes=(n,size=1)=>Uint8Array.from({length:size},(_,i)=>Math.floor(n/256**(size-i-1))&255);
function headerBytes(id,length){
  let n=1;
  while(length>=128**n-1)n++;
  return [bytes(id,Math.ceil(id.toString(16).length/2)),bytes(128**n+length,n)];
}
function element(id,body){
  const data=typeof body==='string'?new TextEncoder().encode(body):body;
  return new Blob([...headerBytes(id,data instanceof Blob?data.size:data.length),data]);
}
// Stage the encoded bytes until their cluster is flushed. Registering two
// nested Blobs for each video frame and every Opus packet stalls the browser.
function blockParts(id,track,time,flags,data){
  return [...headerBytes(id,4+data.length),Uint8Array.of(track,time>>8,time,flags),data];
}
const group=(id,...children)=>element(id,new Blob(children.flat()));
const num=(id,n)=>element(id,bytes(n,Math.max(1,Math.ceil(n.toString(16).length/2))));
// VP8 does not carry the encoder's complete RGB conversion metadata.
// RFC 9559, Colour. Leave unspecified values to the decoder.
function webmColour(space){
  if(!space)return [];
  const fields=[];
  for(const [id,name] of [[0x55b1,'matrix'],[0x55ba,'transfer'],[0x55bb,'primaries']]){
    const code=space[name]==='bt709'?1:space[name]==='smpte170m'?6:null;
    if(code)fields.push(num(id,code));
  }
  if(typeof space.fullRange==='boolean')fields.push(num(0x55b9,space.fullRange?2:1));
  return fields.length?[group(0x55b0,...fields)]:[];
}
export function webm(width,height,fps,count,packets,durationFrames=count){
  const header=group(0x1a45dfa3,num(0x4286,1),num(0x42f7,1),num(0x42f2,4),num(0x42f3,8),
    element(0x4282,'webm'),num(0x4287,2),num(0x4285,2));
  const duration=new DataView(new ArrayBuffer(8));duration.setFloat64(0,durationFrames*1000/fps);
  const info=group(0x1549a966,num(0x2ad7b1,1000000),element(0x4d80,'Arachne'),element(0x5741,'Arachne'),
    element(0x4489,new Uint8Array(duration.buffer)));
  const sampleRate=new DataView(new ArrayBuffer(8));sampleRate.setFloat64(0,rate);
  const sound=packets.length?[group(0xae,num(0xd7,2),num(0x73c5,2),num(0x83,2),element(0x86,'A_OPUS'),
    element(0x63a2,Uint8Array.of(79,112,117,115,72,101,97,100,1,2,opusDelay&255,opusDelay>>8,128,187,0,0,0,0,0)),
    num(0x56aa,opusDelay*1e9/rate),num(0x56bb,80000000),group(0xe1,element(0xb5,new Uint8Array(sampleRate.buffer)),num(0x9f,2)))]:[];
  const tracks=space=>group(0x1654ae6b,group(0xae,num(0xd7,1),num(0x73c5,1),num(0x83,1),num(0x23e383,Math.round(1e9/fps)),
    element(0x86,'V_VP8'),group(0xe0,num(0xb0,width),num(0xba,height),...webmColour(space))),...sound);
  const parts=[info],cues=[];
  let offset=info.size,blocks=[],start=0,written=0;
  // Opus encodes complete packets, including the decoder pre-skip.
  // Discard the final padding so the decoded samples end on the video cut.
  const packetSamples=packets[0]?.duration?Math.round(packets[0].duration*rate/1e6):opusBlock;
  const pad=packets.length*packetSamples-opusDelay-Math.round(durationFrames*rate/fps);
  let cursor=0;
  function drain(before){
    while(cursor<packets.length){
      const {data,time}=packets[cursor],ms=Math.round((time-packets[0].time)/1000);
      if(ms>=before)break;
      if(ms-start>30000){flush(false);start=ms;}
      if(cursor===packets.length-1&&pad>0){
        const block=blockParts(0xa1,130,ms-start,0,data);
        blocks.push(group(0xa0,block,element(0x75a2,bytes(Math.round(pad*1e9/rate),4))));
      }else blocks.push(blockParts(0xa3,130,ms-start,128,data));
      cursor++;
    }
  }
  function flush(cue=true){
    if(!blocks.length)return;
    const cluster=group(0x1f43b675,num(0xe7,start),...blocks);
    parts.push(cluster);if(cue)cues.push(group(0xbb,num(0xb3,start),group(0xb7,num(0xf7,1),num(0xf1,offset))));
    offset+=cluster.size;blocks=[];
  }
  return {
    output(chunk,metadata){
      if(!written){
        const track=tracks(metadata?.decoderConfig?.colorSpace);
        parts.push(track);offset+=track.size;
      }
      const time=Math.round(chunk.timestamp/1000),key=chunk.type==='key';
      drain(time);
      if(key){flush();start=time;}
      const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
      // The last sampled frame can cover less than the track's default duration.
      if(written===count-1&&durationFrames<count){
        if(!key)throw Error('末帧编码失败，请调整帧步长');
        const ms=Math.max(1,Math.round(durationFrames*1000/fps)-time);
        const block=blockParts(0xa1,129,time-start,0,data);
        blocks.push(group(0xa0,block,num(0x9b,ms)));
      }else blocks.push(blockParts(0xa3,129,time-start,key?128:0,data));
      written++;
    },
    finish(){
      drain(Infinity);flush();
      if(written!==count)throw Error('视频编码丢帧，请改用 PNG 序列');
      return new Blob([header,group(0x18538067,...parts,group(0x1c53bb6b,...cues))],{type:'video/webm'});
    }
  };
}
export function download(blob,name){
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
// Keep interrupted sequences on this device. A revision, camera or render
// setting change gets a different namespace. Never mix two revisions.
async function checkpoint(stamp,video){
  if(!globalThis.caches)throw Error('浏览器存储不可用，请关闭断点续渲');
  // A sparse video resume used to cache stale repeats after a hit.
  const id=await sequenceId(video?'video-v2:'+stamp:stamp);
  const prefix='arachne-sequence-v1-'+JSON.parse(stamp)[0]+'-';
  const name=prefix+id;
  const cache=await caches.open(name);
  const url=n=>new URL('/animation-cache/'+id+'/'+n,location.origin).href;
  return {
    async read(n){return (await cache.match(url(n)))?.blob();},
    async save(n,png){await cache.put(url(n),new Response(png));},
    async clear(){await caches.delete(name);}
  };
}
export async function exportFrames({type,width,height,clip,audio,progress,cancelled,draw,stamp,options={},cache,directory}){
  const {start,end,fps,count,step}=framePlan(clip,options);
  const span=end-start+1;
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  // Pick a readback-friendly canvas before the first draw. Switching canvas
  // backends after several reads can otherwise change rounding on resume.
  const composite=options.composite?.length?canvas.getContext('2d',{willReadFrequently:true}):null;
  let encoder,failure,mux,sequence,cacheFrame;
  const video=type==='webm'||type==='mp4';
  cache??=!directory&&options.resume?await checkpoint(stamp,video):null;
  let previous;
  const check=()=>{if(cancelled())throw Error('已停止导出');if(failure)throw failure;};
  try{
    check();
    if(video){
      const mp4=type==='mp4';
      const config={codec:'vp8',width,height,framerate:fps,bitrate:Math.max(128000,Math.round(width*height*Math.min(60,fps)*.18))};
      if(options.bitrate)config.bitrate=options.bitrate;
      if(!globalThis.VideoEncoder)throw Error('此浏览器不支持视频编码，请使用 PNG 序列');
      if(mp4){
        Object.assign(config,{latencyMode:'realtime',avc:{format:'avc'}});
        let level=nextAvcLevel(width,height,fps,0);
        while(level){
          config.codec='avc1.4200'+level.toString(16);
          if((await VideoEncoder.isConfigSupported(config)).supported)break;
          level=nextAvcLevel(width,height,fps,level);
        }
        if(!level)throw Error('此浏览器不支持 '+width+' × '+height+'、'+Number(fps.toPrecision(5))+' fps 的 H.264 编码，请降低分辨率、帧率或换格式');
      }else if(!(await VideoEncoder.isConfigSupported(config)).supported)
        throw Error('此浏览器不支持 VP8 编码，请换格式或使用 PNG 序列');
      const {packets,priming}=options.sound?await encodeSound(audio,clip,start,span/clip.fps,mp4,cancelled):{packets:[],priming:0};
      check();
      mux=mp4?movie(width,height,clip.fps,step,span,packets,priming,options.credits):webm(width,height,fps,count,packets,span/step);
      encoder=new VideoEncoder({output:(chunk,metadata)=>{
        try{mux.output(chunk,metadata);}catch(e){failure=e;}
      },error:e=>{failure=e;}});encoder.configure(config);
    }else{
      sequence=directory?await frameDirectory(directory,stamp,options.resume):await sequenceArchives(download,undefined,options.matte?'exr':'png');
    }
    for(let i=0;i<count;i++){
      check();
      const n=start+i*step;
      if(directory&&await sequence.complete(n)){progress(i+1,count,'已续用');continue;}
      let png=await cache?.read(n);
      progress(i+1,count,png?'已续用':'');
      check();
      const rendered=!png&&await draw(n,canvas);
      check();
      const repeated=rendered===true;
      if(!png&&options.matte){
        if(!(rendered instanceof Blob))throw Error('缺少遮罩帧');
        png=rendered;
        await cache?.save(n,png);
      }
      // Cached and repeated frames already include the node chain.
      if(!png&&!repeated&&composite){
        const image=composite.getImageData(0,0,width,height);
        compositeAnimation(image.data,width,height,options.composite);
        composite.putImageData(image,0,0);
      }
      check();
      // Cache hits never replace the last actively drawn canvas or its PNG.
      // Video frames drawn here still go straight to the encoder without a round trip.
      const cached=png;
      if(!png&&(!encoder||cache)){
        if(!repeated)previous=null;
        png=previous||await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        check();
        if(!png)throw Error(encoder?'帧缓存编码失败':'PNG 编码失败');
        previous=png;
        await cache?.save(n,png);
        check();
      }
      if(encoder){
        const bitmap=cached?await createImageBitmap(cached):null;
        const timestamp=Math.round(i*1e6/fps);
        const stop=Math.min((i+1)*step,span);
        let frame;
        try{
          check();
          if(bitmap&&(bitmap.width!==width||bitmap.height!==height))throw Error('缓存帧尺寸错误');
          // Feeding decoded PNGs directly can change the encoder's YUV
          // matrix mid-stream. Keep a separate canvas so cache hits cannot
          // overwrite the last live pose used by repeated frames.
          if(bitmap){
            if(!cacheFrame){
              cacheFrame=document.createElement('canvas');
              cacheFrame.width=width;cacheFrame.height=height;
            }
            const ctx=cacheFrame.getContext('2d',{willReadFrequently:!!composite});
            ctx.globalCompositeOperation='copy';
            ctx.drawImage(bitmap,0,0);
          }
          frame=new VideoFrame(bitmap?cacheFrame:canvas,{timestamp,duration:Math.round(stop*1e6/clip.fps)-timestamp});
        }finally{bitmap?.close();}
        const partial=i===count-1&&span%step!==0;
        try{encoder.encode(frame,{keyFrame:partial||i%Math.max(1,Math.round(fps*2))===0});}finally{frame.close();}
        if(encoder.encodeQueueSize>6)await encoder.flush();
      }else{
        await sequence.save(n,png);
      }
      if(i%8===0)await new Promise(r=>setTimeout(r,0));
    }
    if(encoder){await encoder.flush();check();download(mux.finish(),'Arachne-'+start+'-'+end+'.'+type);await cache?.clear?.();}
    else{check();sequence.close?.();await cache?.clear();}
  }finally{if(encoder&&encoder.state!=='closed')encoder.close();canvas.width=canvas.height=1;if(cacheFrame)cacheFrame.width=cacheFrame.height=1;}
}
