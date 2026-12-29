import {withUVBrowser} from './m01-uv-browser.mjs';
import {pulse} from './audio-pulse.mjs';
import {fitWindow} from '../public/animation-sheet.mjs';
import assert from 'node:assert/strict';

await withUVBrowser(async({base,page,project,until,errors})=>{
  const read=async()=>(await fetch(base+'/api/projects/'+project)).json();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
  await page.locator('.motion-tabs [data-tab=sound]:visible').first().click();
  const live=page.locator('.motion-studio:visible');
  const before=await read();
  function signal(seconds){
    const buffer=pulse(seconds*48000);
    // Deterministic test impulses, spaced for visible waveform coverage.
    for(let i=100;i<seconds*48000;i+=83)buffer.writeInt16LE(4000+i%24000,44+i*2);
    return {name:seconds+'s.wav',mimeType:'audio/wav',buffer};
  }
  await live.locator('input[aria-label="载入音频文件"]').setInputFiles([signal(3),signal(2)]);
  const lanes=page.locator('.motion-sound button:visible');
  const element=page.locator('canvas.motion-wave:visible');
  await lanes.nth(1).waitFor();
  const added=await read();
  assert.equal(added.revision,before.revision+1);
  const clip=added.paint.animation,window=fitWindow(clip),rect=await element.boundingBox();
  const unit=rect.width/(window.end-window.start);
  const px=frame=>rect.x+(frame-window.start)*unit;
  const y=rect.y+rect.height*.75;
  console.log('M-01 wave',rect.width,rect.height,unit,clip.fps);
  assert.equal(clip.fps,24);
  assert.equal(clip.sounds[1].start,1);
  await page.locator('.motion-tabs [data-tab=keys]:visible').first().click();
  await page.mouse.click(px(18),y);
  const field=label=>live.locator('input[aria-label="'+label+'"]');
  await live.waitFor();
  assert.equal(await page.locator('input[aria-label="当前帧"]:visible').first().inputValue(),'18');
  assert.match(await live.locator('h4').last().textContent(),/2s.wav/);
  async function move(from,n,label,value,escape=false){
    const prev=await read(),initial=prev.revision;
    await page.mouse.move(px(from),y);
    await page.mouse.down();
    await page.mouse.move(px(from+n),y,{steps:8});
    assert.equal((await read()).revision,initial);
    if(escape==='right'){
      await page.mouse.down({button:'right'});
      await page.mouse.up({button:'right'});
    }else if(escape)await page.keyboard.press('Escape');
    await page.mouse.up();
    if(escape){
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      assert.equal((await read()).revision,initial);
      return;
    }
    await until(async()=>+await field(label).inputValue()===value,label);
    const edited=await read();
    assert.equal(edited.revision,initial+1);
    assert.deepEqual(edited.paint.animation.sounds[0],clip.sounds[0]);
    return edited.paint.animation.sounds[1];
  }
  assert.equal((await move(16,12,'音频起点',13)).start,13);
  const cut=await move(13.3,6,'裁去开头 (s)',.25);
  assert.equal(cut.start,19);assert.equal(cut.cut.head,12000);
  const tail=await move(60.7,-12,'裁去结尾 (s)',.5);
  assert.equal(tail.cut.tail,24000);
  await move(30,8,null,null,true);
  await lanes.first().click();
  await move(30,8,null,null,'right');
  assert.equal(await lanes.first().getAttribute('aria-pressed'),'true');
  await lanes.nth(1).click();
  if(process.env.ARACHNE_SOUND_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_SOUND_EVIDENCE+'.png'});
  await page.keyboard.press('Control+z');
  await until(async()=>+await field('裁去结尾 (s)').inputValue()===0,'撤销音轨裁切');
  assert.deepEqual((await read()).paint.animation.sounds[1],cut);
  await page.keyboard.press('Control+Shift+z');
  await until(async()=>+await field('裁去结尾 (s)').inputValue()===.5,'重做音轨裁切');
  assert.deepEqual((await read()).paint.animation.sounds[1],tail);
  await lanes.first().click();
  assert.match(await live.locator('h4').last().textContent(),/3s.wav/);
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 multi-lane focus, seek, move, both handles, Escape, undo and redo');
});
