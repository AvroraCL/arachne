import {pulse} from './audio-pulse.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {unzipSync,zipSync} from 'three/addons/libs/fflate.module.js';
await withUVBrowser(async({base,project,until,page,errors})=>{
  const url=id=>base+'/api/projects/'+id;
  const read=async(id=project)=>(await fetch(url(id))).json();
  const goto=async(p,id)=>{
    await p.goto(base+'/paint.html?project='+id,{waitUntil:'domcontentloaded'});
    await p.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
    await p.locator('.motion-tabs [data-tab=sound]:visible').first().click();
  };
  await goto(page,project);
  const original=await read(),bytes=pulse();
  const picker=page.locator('input[aria-label="载入音频文件"]').first();
  await picker.setInputFiles({name:'脉冲.wav',mimeType:'audio/wav',buffer:bytes});
  const edited=await until(async()=>{const d=await read();return d.revision===original.revision+1&&d;},'写入音轨');
  const track=edited.paint.animation.sounds[0];
  console.log('input',track.name,track.start,track.duration,track.id,track.packed);
  assert.equal(track.packed,true);
  const media=id=>url(id)+'/soundtrack/'+track.id;
  const post=(revision,body)=>fetch(media(project)+'?revision='+revision,{
    method:'POST',body,headers:{'Content-Type':'application/octet-stream',Origin:base}
  });
  const bad=Buffer.from(bytes);bad[100]^=1;
  assert.equal((await post(original.revision,bytes)).status,409);
  assert.equal((await post(edited.revision,bad)).status,400);
  assert.ok(Buffer.from(await (await fetch(media(project))).arrayBuffer()).equals(bytes));
  if(process.env.ARACHNE_SOUND_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_SOUND_EVIDENCE+'.png'});
  async function transfer(name){
    const before=await read();
    await page.getByRole('button',{name,exact:true}).first().click();
    const d=await until(async()=>{const p=await read();return p.revision===before.revision+1&&p;},name);
    return d;
  }
  async function archive(d){
    const job=await (await fetch(url(project)+'/paint/backup',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:d.revision,requestId:'m01-audio-archive-'+d.revision})})).json();
    assert.ok(job.id,job.error);
    const done=await until(async()=>{
      const r=await (await fetch(url(project)+'/jobs/'+job.id)).json();
      if(r.error||r.status==='failed')throw Error(r.error||'归档失败');
      return r.status==='completed'&&r;
    },'归档音轨');
    return new Uint8Array(await(await fetch(new URL(done.archiveUrl,base))).arrayBuffer());
  }
  const local=await transfer('转为仅本机');
  const {packed,...legacy}=track;
  assert.deepEqual(local.paint.animation.sounds,[legacy]);
  // A different, valid WAV under the same cache key must not silently replace
  // the original in the preview or in an export after reopening.
  const checked=await page.evaluate(async track=>{
    const {soundtrack}=await import('/animation-audio.mjs');
    const store=await caches.open('arachne-soundtrack-v1');
    const key='/animation-audio/'+track.id;
    const original=await store.match(key);
    const changed=await original.clone().arrayBuffer();
    new DataView(changed).setInt16(44+64*2,-8192,true);
    const player=soundtrack();
    try{
      await store.put(key,new Response(changed));
      const [layer]=await player.mix([track],1,24,4800);
      return layer.buffer.getChannelData(0)[64];
    }catch(e){return e.message;}
    finally{player.dispose();await store.put(key,original);}
  },legacy);
  assert.match(String(checked),/本机音频校验失败/);
  assert.equal((await fetch(media(project))).status,404);
  assert.equal(Object.keys(unzipSync(await archive(local),{filter:f=>f.name.startsWith('editable/audio/')})).length,0);
  const collected=await transfer('收集到工程');
  assert.deepEqual(collected.paint.animation.sounds,[track]);
  const zip=await archive(collected);
  const entry='editable/audio/'+track.id;
  const members=unzipSync(zip,{filter:f=>f.name.startsWith('editable/audio/')});
  assert.deepEqual(Object.keys(members),[entry]);
  assert.ok(bytes.equals(members[entry]));
  console.log('PASS cache-only opt-out, collect, exact archive bytes, digest and revision checks');
  const restore=async blob=>fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip',Origin:base},body:blob});
  const r=await restore(zip);
  if(!r.ok)throw Error(await r.text());
  const {id}=await r.json();
  const reopened=await read(id);
  assert.deepEqual(reopened.paint.animation.sounds,[track]);
  const clean=await page.context().browser().newContext({viewport:{width:1570,height:940}});
  const fresh=await clean.newPage();
  await goto(fresh,id);
  const mixed=await fresh.evaluate(async({id,clip})=>{
    const {soundtrack,audioTracks}=await import('/animation-audio.mjs');
    const a=soundtrack(()=>id);
    try{
      const [layer]=await a.mix(audioTracks(clip),1,clip.fps,4800);
      return [layer.buffer.length,layer.buffer.getChannelData(0)[64],layer.offset,layer.volume];
    }finally{a.dispose();}
  },{id,clip:reopened.paint.animation});
  assert.equal(mixed[0],4800);
  assert.ok(Math.abs(mixed[1]-.25)<1/32767);
  assert.deepEqual(mixed.slice(2),[0,.75]);
  async function setSeconds(label,seconds){
    const before=await read(id);
    const input=fresh.locator('.motion-studio:visible input[aria-label="'+label+' (s)"]').first();
    const previous=await input.elementHandle();
    await input.fill(String(seconds));
    await input.press('Tab');
    const d=await until(async()=>{const next=await read(id);return next.revision===before.revision+1&&next;},label);
    await previous.waitForElementState('hidden');
    assert.ok(Math.abs(+await input.inputValue()-seconds)<1/48000);
    return d;
  }
  await setSeconds('裁去开头',.001);
  await setSeconds('裁去结尾',.024);
  await setSeconds('淡入',.001);
  const cut=await setSeconds('淡出',.01);
  const editedTrack=cut.paint.animation.sounds[0];
  assert.deepEqual(editedTrack.cut,{head:48,tail:1152,fadeIn:48,fadeOut:480});
  assert.equal(editedTrack.id,track.id);
  const compare=await fresh.evaluate(async({id,clip})=>{
    const {soundtrack,audioTracks,rate,scheduleGain,mixBlock}=await import('/animation-audio.mjs');
    const a=soundtrack(()=>id);
    try{
      const layers=await a.mix(audioTracks(clip),1,clip.fps,4800),[t]=layers;
      const pcm=mixBlock(layers,0,4800),c=new OfflineAudioContext(1,4800,rate);
      const src=c.createBufferSource(),gain=c.createGain();
      src.buffer=t.buffer;
      scheduleGain(gain.gain,t,0,0);
      src.connect(gain).connect(c.destination);src.start(0,t.head/rate,t.length/rate);
      const out=(await c.startRendering()).getChannelData(0);
      return [pcm[16],t.length,Math.max(...out.map((x,i)=>Math.abs(x-pcm[i])))];
    }finally{a.dispose();}
  },{id,clip:cut.paint.animation});
  assert.ok(Math.abs(compare[0]-.0625)<1/32767);
  assert.equal(compare[1],3600);
  assert.ok(compare[2]<1e-6,'preview and export differ '+compare[2]);
  if(process.env.ARACHNE_SOUND_EVIDENCE)await fresh.screenshot({path:process.env.ARACHNE_SOUND_EVIDENCE+'-edit.png'});
  const dialog=fresh.locator('.motion-export[open]');
  await fresh.locator('.motion-output').first().click();
  const set=(name,value)=>dialog.locator('[aria-label="'+name+'"]:is(select,input)').evaluate((el,v)=>{
    el.value=v;el.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  await set('动画格式','webm');await set('动画输出尺寸','640×360');await set('导出终点','5');
  const download=fresh.waitForEvent('download',{timeout:60000});
  await dialog.getByRole('button',{name:'开始导出'}).click();
  const video=await download;
  if(process.env.ARACHNE_SOUND_EVIDENCE)await video.saveAs(process.env.ARACHNE_SOUND_EVIDENCE+'.webm');
  const movie=await readFile(await video.path());
  const peak=await fresh.evaluate(async bytes=>{
    const context=new AudioContext({sampleRate:48000});
    try{
      const decoded=await context.decodeAudioData(Uint8Array.from(bytes).buffer);
      return Math.max(...decoded.getChannelData(0).subarray(0,4800).map(Math.abs));
    }finally{await context.close();}
  },Array.from(movie));
  assert.ok(peak>.01&&peak<.1,'the untrimmed pulse or silence reached the export '+peak);
  console.log('PASS 48 kHz trim and fades, offline Web Audio vs PCM max error',compare[2]);
  console.log('PASS fresh browser and 5-frame M-01 WebM export, source samples',mixed[0],'audio peak',peak);
  await clean.close();

  // Damage the member, then recompute ZIP CRCs to exercise the independent archive checksum.
  const all=unzipSync(zip);
  all[entry]=bad;
  const corrupted=await restore(zipSync(all,{level:0}));
  assert.ok(!corrupted.ok);
  assert.match((await corrupted.json()).error,/指纹|校验/);
  delete all[entry];
  const missing=await restore(zipSync(all,{level:0}));
  assert.ok(!missing.ok);
  assert.match((await missing.json()).error,/损坏|缺少|缺失/);
  console.log('PASS changed and missing audio rejected before opening');
  assert.deepEqual(errors,[]);
});
