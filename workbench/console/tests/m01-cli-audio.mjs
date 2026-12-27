// Native CLI -> isolated capture browser -> actual encoded soundtrack.
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {readFile,access} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pulse} from './audio-pulse.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({project,data,page,base})=>{
  await page.goto(base+'/api/health'); // Use the same secure localhost context as the capture page.
  const route=base+'/api/projects/'+project;
  const read=async()=>await (await fetch(route)).json();
  const pcm=pulse(),id=createHash('sha256').update(pcm).digest('hex');
  const origin=(await read()).revision;
  const r=await fetch(route+'/soundtrack/'+id+'?revision='+origin,{method:'POST',
    headers:{'Content-Type':'application/octet-stream',Origin:base},body:pcm});
  assert.equal(r.status,201,await r.text());
  const source={id,start:2,name:'pulse.wav',muted:false,volume:.75,peaks:[.25],duration:.1,
    packed:true,cut:{head:48,tail:1152,fadeIn:48,fadeOut:480}};
  const local={...source,id:'4'.repeat(64),packed:false};
  async function store(sounds){
    const clip={start:1,end:8,fps:24,tracks:[],sounds};
    const result=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,operations:[{op:'animation',clip}]})});
    if(!result.ok)throw Error(await result.text());
  }
  const movie=(name,flags=[],range='1:5:2')=>promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
    ['animation','render','--project',project,'--data-dir',data,'--frames',range,'--json',
      '--resolution','320x240','--realtime','--output',path.join(data,name),...flags],
    {timeout:120000,env:{...process.env,ARACHNE_NODE:process.execPath,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}})
    .then(r=>JSON.parse(r.stdout));
  const decode=async name=>{
    const bytes=await readFile(path.join(data,name));
    return page.evaluate(async bytes=>{
      const c=new AudioContext({sampleRate:48000});
      try{
        const decoded=await c.decodeAudioData(Uint8Array.from(bytes).buffer);
        const first=decoded.getChannelData(0);
        let peak=0,position=-1;
        for(let i=0;i<first.length;i++)if(Math.abs(first[i])>peak){peak=Math.abs(first[i]);position=i;}
        return {peak,position,length:first.length};
      }catch(e){if(e.name==='EncodingError')return null;throw e;}
      finally{await c.close();}
    },Array.from(bytes));
  };
  await store([source,{...local,muted:true},{...local,start:7}]);
  const receipt=await movie('clip.webm',['--resume']);
  const a=await decode('clip.webm');
  console.log('M-01 CLI 1:5:2',a,receipt.audio);
  assert.ok(a?.peak>.01&&a.peak<.1,'missing trim, fade or audio');
  assert.ok(Math.abs(a.position-2016)<=4);
  assert.equal(a.length,10000);
  assert.equal(receipt.audio.mixed,1);
  assert.equal(receipt.audio.skippedLocal,0);
  const mp4Support=await page.evaluate(async()=>!!(globalThis.AudioEncoder&&globalThis.VideoEncoder
    &&(await AudioEncoder.isConfigSupported({codec:'mp4a.40.2',numberOfChannels:2,sampleRate:48000,bitrate:128000})).supported
    &&(await VideoEncoder.isConfigSupported({codec:'avc1.42001f',width:320,height:240,framerate:24,bitrate:20000000})).supported));
  if(mp4Support){
    const mp4=await movie('clip.mp4',['--audio','on'],'1:5');
    assert.equal(mp4.audio.mixed,1);
    const pcm=await decode('clip.mp4');
    console.log('M-01 CLI MP4',pcm);
    assert.ok(pcm?.peak>.001&&pcm.peak<.1);
    assert.ok(Math.abs(pcm.position-2016)<=4,'AAC priming moved the impulse to '+pcm.position);
  }
  const silent=await movie('silent.webm',['--audio','off']);
  assert.equal(silent.audio.mixed,0);
  assert.equal(await decode('silent.webm'),null);
  await store([source,local]);
  await assert.rejects(movie('unavailable.webm',['--audio','on']),e=>e.stderr.includes('收集到工程'));
  await assert.rejects(access(path.join(data,'unavailable.webm')),{code:'ENOENT'});
  const partial=await movie('excerpt.webm',[],'2:4');
  const b=await decode('excerpt.webm');
  assert.ok(b.peak>.01&&Math.abs(b.position-16)<=4);
  assert.deepEqual(partial.audio,{mixed:1,skippedLocal:1});
  console.log('PASS CLI sound auto / off / required, exact in point, stride, local-only warning and mute');
});
