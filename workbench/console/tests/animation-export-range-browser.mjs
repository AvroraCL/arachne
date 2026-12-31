// Validate in-memory video exports without writing any downloads.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const hardware=process.env.ARACHNE_TEST_HARDWARE==='1';
const args=hardware?(await import('../render-browser.mjs')).hardwareRenderArgs():[];
const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args});
try{
  const page=await browser.newPage();
  await page.route('**/*',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/three-addons/"}}</script><video></video>'});
    if(/^three-addons\/[\w./-]+\.js$/.test(name))return route.fulfill({contentType:'application/javascript',
      path:fileURLToPath(new URL('../node_modules/three/examples/jsm/'+name.slice('three-addons/'.length),import.meta.url))});
    if(name==='three.module.js'||name==='three.core.js')return route.fulfill({contentType:'application/javascript',
      path:fileURLToPath(new URL('../node_modules/three/build/'+name,import.meta.url))});
    if(!/^[\w.-]+\.(mjs|wasm)$/.test(name))return route.abort();
    const path=name==='uv-selection-kernel.wasm'&&process.env.ARACHNE_TEST_UV_WASM||
      fileURLToPath(new URL('../public/'+name,import.meta.url));
    return route.fulfill({path,contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  if(hardware){
    const errors=await page.evaluate(async()=>{
      const {gpuExposure}=await import('/animation-gpu-exposure.mjs');
      const {createExposure}=await import('/uv-selection-geometry.mjs');
      const width=337,height=183;
      const c=document.createElement('canvas');
      c.width=width;c.height=height;
      const ctx=c.getContext('2d');
      const read=()=>ctx.getImageData(0,0,width,height).data;
      const errors=[];
      for(const [blur,temporal] of [[false,true],[true,false],[true,true]]){
        const gpu=gpuExposure(width,height,blur,temporal);
        if(!gpu)throw Error('GPU exposure unavailable');
        const wasm=createExposure(width,height,blur,temporal);
        let max=0;
        try{
          for(let frame=0;frame<6;frame++){
            const count=blur?4:1,reset=frame===0||frame===3;
            let pixels;
            for(let i=0;i<count;i++){
              ctx.fillStyle=frame<3?'#303030':'#363636';
              ctx.fillRect(0,0,width,height);
              ctx.fillStyle=frame%2?'#d16531':'#d66732';
              ctx.fillRect(11+frame*4+i,37,111,58);
              pixels=read();
              if(blur)wasm.add(pixels,1/count);
              gpu.sample(c,i,count);
            }
            wasm.finish(pixels,.65,reset);
            gpu.finish(ctx,.65,reset);
            const result=read();
            for(let i=0;i<pixels.length;i++)max=Math.max(max,Math.abs(result[i]-pixels[i]));
          }
        }finally{gpu.dispose();wasm.dispose();}
        errors.push(max);
      }
      return errors;
    });
    assert.ok(errors.every(value=>value<=1),String(errors));
    console.log('PASS GPU temporal, shutter, cuts and partial motion blocks',errors);
  }
  const cases=await page.evaluate(async()=>{
    const {exportFrames}=await import('/animation-export.mjs');
    const {mp4Header}=await import('/uv-selection-geometry.mjs');
    const mp4=mp4Header({width:128,height:128,fps:25,step:3,duration:5,avcc:[1,1,1,1,1,1,1],sync:[1],
      priming:0,video:[64,32],audio:[]});
    const {soundtrack,rate}=await import('/animation-audio.mjs');
    // PCM silence. The sole audio clip begins immediately after the export range.
    const wav=new Uint8Array(44+rate*2),header=new DataView(wav.buffer);
    const put=(at,tag)=>wav.set(new TextEncoder().encode(tag),at);
    put(0,'RIFF');header.setUint32(4,wav.length-8,true);put(8,'WAVEfmt ');
    header.setUint32(16,16,true);header.setUint16(20,1,true);header.setUint16(22,1,true);
    header.setUint32(24,rate,true);header.setUint32(28,2*rate,true);header.setUint16(32,2,true);
    header.setUint16(34,16,true);put(36,'data');header.setUint32(40,2*rate,true);
    const audio=soundtrack();
    try{
      const track=await audio.load(new File([wav],'silence.wav'),11,{embedded:true});
      const video=document.querySelector('video'),cases=[];
      HTMLAnchorElement.prototype.click=function(){video.src=this.href;};
      const h264=await VideoEncoder.isConfigSupported({codec:'avc1.42002a',width:128,height:128,framerate:25,
        bitrate:128000,latencyMode:'realtime',avc:{format:'avc'}});
      const types=h264.supported?['webm','mp4']:['webm'];
      for(const type of types)for(const step of [3,9,1]){
        const frames=[];
        let samples,layers;
        const loaded=new Promise((resolve,reject)=>{
          video.onloadedmetadata=()=>resolve(video.duration);
          video.onerror=()=>reject(Error(video.error?.message));
        });
        await exportFrames({type,width:128,height:128,clip:{start:1,end:25,fps:25,sounds:[track]},
          options:{start:6,end:10,step,sound:true},progress(){},cancelled:()=>false,
          audio:{async mix(...args){samples=args[3];const result=await audio.mix(...args);layers=result.length;return result;}},
          draw(frame,canvas){
            frames.push(frame);
            const ctx=canvas.getContext('2d');
            ctx.fillStyle='rgb('+frame*20+' 0 0)';
            ctx.fillRect(0,0,128,128);
          }
        });
        const duration=await loaded;
        const sought=new Promise(resolve=>video.onseeked=resolve);
        video.currentTime=.19;await sought;
        const ctx=document.createElement('canvas').getContext('2d');
        ctx.drawImage(video,0,0);
        const red=ctx.getImageData(32,32,1,1).data[0];
        cases.push({type,step,frames,samples,layers,duration,red});
      }
      const audioCuts=[];
      const decoder=new OfflineAudioContext(2,1,rate);
      for(const [fps,end,step] of [[24,1,1],[25,5,3],[60,7,4],[120,1,1]]){
        await exportFrames({type:'webm',width:128,height:128,clip:{start:1,end,fps,sounds:[{...track,start:1}]},
          options:{step,sound:true},audio,progress(){},cancelled:()=>false,
          draw(_n,canvas){canvas.getContext('2d').fillRect(0,0,128,128);}
        });
        const bytes=await (await fetch(video.src)).arrayBuffer();
        const decoded=await decoder.decodeAudioData(bytes);
        audioCuts.push([fps,end,decoded.length]);
      }
      const aacCuts=[];
      const aac=globalThis.AudioEncoder&&await AudioEncoder.isConfigSupported({
        codec:'mp4a.40.2',numberOfChannels:2,sampleRate:rate,bitrate:128000});
      if(h264.supported&&aac?.supported){
        for(const [fps,end,step] of [[120,1,1],[24,5,2],[25,12,3],[60,29,1]]){
          const length=Math.round(end*rate/fps),signal=decoder.createBuffer(1,length,rate);
          const plane=signal.getChannelData(0);plane[72]=.7;plane[length-100]=-.7;
          await exportFrames({type:'mp4',width:128,height:128,clip:{start:1,end,fps},
            options:{step,sound:true},audio:{mix:async()=>[{buffer:signal,volume:1,offset:0}]},
            progress(){},cancelled:()=>false,draw(_n,c){c.getContext('2d').fillRect(0,0,128,128);}});
          const bytes=await (await fetch(video.src)).arrayBuffer();
          const decoded=await decoder.decodeAudioData(bytes);
          const channel=decoded.getChannelData(0);
          const left=channel.subarray(0,length/2),right=channel.subarray(length/2);
          aacCuts.push({fps,length,actual:channel.length,
            first:left.indexOf(Math.max(...left)),last:right.indexOf(Math.min(...right))+left.length});
        }
      }
      const resumed=[];
      for(const type of types){
        // After cancelling, keep a hole before a cached frame. The first
        // uncached frame after the hit repeats the last actively drawn pose.
        const saved=new Map(),clip={start:1,end:3,fps:25};
        let cancel=false;
        const cache={read:n=>saved.get(n),save(n,png){saved.set(n,png);if(n===2)cancel=true;}};
        const draw=(n,canvas)=>{
          if(n===3)return true;
          const ctx=canvas.getContext('2d');
          ctx.fillStyle=n===2?'#00ff00':'#ff0000';
          ctx.fillRect(0,0,128,128);
        };
        const job={type,width:128,height:128,clip,cache,draw,progress(){},cancelled:()=>cancel};
        try{await exportFrames(job);throw Error('expected cancellation');}
        catch(error){if(!error.message.includes('已停止导出'))throw error;}
        saved.delete(1);cancel=false;
        const ready=new Promise((resolve,reject)=>{
          video.onloadeddata=resolve;
          video.onerror=()=>reject(Error(video.error?.message));
        });
        await exportFrames(job);
        await ready;
        const ctx=document.createElement('canvas').getContext('2d');
        const colors=[];
        for(const time of [.02,.06,.1]){
          const seek=new Promise(resolve=>video.onseeked=resolve);
          video.currentTime=time;await seek;
          ctx.drawImage(video,0,0);
          const [r,g]=ctx.getImageData(32,32,1,1).data;
          colors.push(r>g?'red':'green');
        }
        resumed.push({type,colors,reusedPng:saved.has(1)&&saved.get(1)===saved.get(3)});
      }
      const {blankComposition}=await import('/composition-project.mjs');
      const {createComposition}=await import('/composition-engine.mjs');
      const formats=[];
      for(const [width,height,fps,level] of [[1920,1080,24,'2a'],[1920,1440,50,'33'],
        [3840,2160,30,'33'],[3840,2160,60,'34'],[2160,3840,25,'33']]){
        // Skip sizes unsupported by this browser even with a sufficient level.
        const bitrate=22000000;
        if(!(await VideoEncoder.isConfigSupported({codec:'avc1.4200'+level,width,height,framerate:fps,
          bitrate,latencyMode:'realtime',avc:{format:'avc'}})).supported)continue;
        const {project,assets}=blankComposition();
        Object.assign(project,{width,height,fps,length:1,background:'#cc3300'});
        const engine=await createComposition(project,assets);
        try{
          const ready=new Promise((resolve,reject)=>{
            video.onloadeddata=resolve;
            video.onerror=()=>reject(Error(video.error?.message));
          });
          await engine.exportVideo({type:'mp4',bitrate});
          await ready;
          const seek=new Promise(resolve=>video.onseeked=resolve);
          video.currentTime=.5/fps;
          await seek;
          const ctx=document.createElement('canvas').getContext('2d');
          ctx.drawImage(video,0,0);
          formats.push({width,height,fps,decoded:[video.videoWidth,video.videoHeight],
            duration:video.duration,red:ctx.getImageData(10,10,1,1).data[0]});
        }finally{engine.dispose();}
      }
      const support=VideoEncoder.isConfigSupported,probes=[];
      let unsupported;
      try{
        VideoEncoder.isConfigSupported=async config=>{probes.push(config.codec);return {supported:false};};
        await exportFrames({type:'mp4',width:3840,height:2160,clip:{start:0,end:1,fps:60},cancelled:()=>false});
      }catch(e){unsupported=e.message;}
      finally{VideoEncoder.isConfigSupported=support;}
      return {results:cases,header:Array.from(mp4),formats,probes,unsupported,resumed,audioCuts,aacCuts};
    }finally{audio.dispose();}
  });
  const receipt=await page.evaluate(async()=>{
    const {frameDirectory,sequenceId}=await import('/animation-sequence.mjs');
    const root=await navigator.storage.getDirectory(),stamp='sequence-'+crypto.randomUUID();
    const name='Arachne-'+await sequenceId(stamp);
    const seq=await frameDirectory(root,stamp,true);
    try{
      let reads=0;
      const held=new Blob([Uint8Array.of(7)]);
      held.arrayBuffer=async()=>{reads++;return Blob.prototype.arrayBuffer.call(held);};
      await seq.save(1,held);
      await seq.save(2,held);
      await seq.save(3,new Blob([Uint8Array.of(8)]));
      const reopened=await frameDirectory(root,stamp,true);
      const valid=await Promise.all([1,2,3,4].map(n=>reopened.complete(n)));
      const folder=await root.getDirectoryHandle(name);
      const stream=await (await folder.getFileHandle('frame_000002.png')).createWritable();
      await stream.write(Uint8Array.of(9));await stream.close();
      return {reads,valid,damaged:await reopened.complete(2)};
    }finally{await root.removeEntry(name,{recursive:true});}
  });
  assert.deepEqual(receipt,{reads:1,valid:[true,true,true,false],damaged:false});
  const shutter=await page.evaluate(async()=>{
    const {createSession}=await import('/animation-session.mjs');
    const {unzipSync}=await import('three/addons/libs/fflate.module.js');
    let zip;
    HTMLAnchorElement.prototype.click=function(){zip=this.href;};
    const frames=async()=>Object.values(unzipSync(new Uint8Array(await (await fetch(zip)).arrayBuffer()))).map(b=>Array.from(b));
    async function run(mode){
      const animation={start:1,end:mode==='dense'?8191:5,fps:24,tracks:[]};
      const paint={animation};
      if(mode==='dense')animation.tracks.push({kind:'object',target:'*',keys:Array.from({length:8192},(_,i)=>({
        frame:i,values:[i,0,0,0,0,0,1,1,1],interpolation:'linear'
      }))});
      else if(mode==='ocean')paint.renderLighting={world:{ocean:{}}};
      else if(mode!=='static')animation.simulation={kind:0,n:24,frames:48,fps:24,seed:1,gravity:9.81,wind:.1};
      if(mode==='cut'||mode==='dense')animation.markers=[{name:'Cut',frame:3,camera:[2,1,2,0,0,0,0,1,0,30,2,0]}];
      const project={document:{id:'shutter',revision:1,paint},subscribe:()=>()=>{}};
      let times=[],time;
      const view={readCamera:()=>({eye:[1,1,1],target:[0,0,0],up:[0,1,0],fov:40,orthoHeight:2}),prepareSimulation(){},setAnimationPaint(){},
        animationFrame(pose,_playing,_clip,frame){
          time=mode==='dense'&&pose?pose.find(p=>p.kind==='object').values[0]:frame;
        },
        beginAnimationExport(){return {draw(canvas){
          times.push(time);
          const ctx=canvas.getContext('2d');
          ctx.fillStyle='rgb('+Math.round((mode==='static'?1:time)*40)+' 0 0)';ctx.fillRect(0,0,64,64);
        },close(){}};}
      };
      const s=createSession(project,()=>view,e=>{throw e;});
      const detach=s.attach(()=>{});
      await Promise.resolve();
      const render=(cancel,start=1,end=5)=>s.output('png',64,64,n=>{if(cancel&&n===3)s.cancel();},
        {start,end,step:1,blur:2,shutter:1,samples:2,resume:true});
      try{
        await render(false);
        const full=times,reference=await frames();times=[];
        try{await render(true);throw Error('cancel ignored');}catch(e){if(!e.message.includes('已停止导出'))throw e;}
        const partial=times;times=[];
        await render(false);
        const resumed=times,saved=await frames();times=[];
        await render(false,2,4);
        const trim=times;
        let sparse;
        if(mode==='dense'){
          times=[];
          const key=animation.tracks[0].keys[6144],values=key.values;
          let reads=0;
          Object.defineProperty(key,'values',{get(){reads++;return values;}});
          await s.output('png',64,64,()=>{},{start:1,end:8191,step:4095});
          sparse={times,reads};
        }
        return {mode,full,partial,resumed,trim,sparse,matched:JSON.stringify(reference)===JSON.stringify(saved)};
      }finally{detach();}
    }
    return [await run('physics'),await run('ocean'),await run('cut'),await run('dense'),await run('static')];
  });
  for(const {mode,full,partial,resumed,trim,sparse,matched} of shutter){
    if(mode==='dense')assert.deepEqual(sparse,{times:[1,4096,8191],reads:0});
    assert.ok(matched,mode+' PNG data changed after resume');
    if(mode==='static'){assert.deepEqual(full,[1]);continue;}
    const left=mode==='cut'||mode==='dense'?3:2.75;
    assert.deepEqual(full,[1,1.25,1.75,2.25,left,3.25,3.75,4.25,4.75,5]);
    assert.deepEqual(partial,full.slice(0,4),'cancelling before frame 3 must skip both shutter samples');
    assert.deepEqual(partial.concat(resumed),full);
    assert.deepEqual(trim,[2,2.25,left,3.25,3.75,4]);
  }
  console.log('PASS dense animation, physics and ocean shutter samples respect export boundaries, cuts and interrupted PNG resumes');
  const header=Buffer.from(cases.header);
  assert.equal(header.readUInt32BE(header.indexOf('mvhd')+20),5);
  assert.deepEqual(Array.from({length:6},(_,i)=>header.readUInt32BE(header.indexOf('stts')+4+i*4)),[0,2,1,3,1,2]);
  console.log('Formats:',[...new Set(cases.results.map(c=>c.type))]);
  for(const result of cases.results){
    assert.deepEqual(result.frames,({1:[6,7,8,9,10],3:[6,9],9:[6]})[result.step]);
    assert.ok(Math.abs(result.red-20*result.frames.at(-1))<8,JSON.stringify(result));
    assert.equal(result.samples,9600);
    assert.equal(result.layers,0);
    assert.ok(Math.abs(result.duration-.2)<.00001);
  }
  for(const [fps,end,count] of cases.audioCuts)assert.equal(count,Math.round(48000*end/fps),'WebM sample count at '+fps+' fps');
  for(const c of cases.aacCuts){
    console.log('MP4 AAC',c);
    assert.ok(Math.abs(c.first-72)<=4&&Math.abs(c.last-(c.length-100))<=4,JSON.stringify(c));
  }
  for(const {type,colors,reusedPng} of cases.resumed){
    assert.deepEqual(colors,['red','green','red'],type);
    assert.ok(reusedPng,type+' re-encoded an unchanged frame after a cache hit');
  }
  assert.deepEqual(cases.probes,['avc1.420034','avc1.42003c','avc1.42003d','avc1.42003e']);
  assert.match(cases.unsupported,/3840 × 2160.*60 fps.*H.264/);
  for(const {width,height,fps,decoded,duration,red} of cases.formats){
    assert.deepEqual(decoded,[width,height]);
    assert.ok(Math.abs(duration-1/fps)<.00001);
    assert.ok(Math.abs(red-204)<8,JSON.stringify(cases.formats));
    console.log('PASS MP4',width,height,fps);
  }
  console.log('PASS frame stride preserves the exact audio and video end boundary');
}finally{await browser.close();}
