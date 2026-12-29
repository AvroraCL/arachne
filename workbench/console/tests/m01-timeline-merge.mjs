// Bring the camera eye and zoom to one frame in both orders. The complete
// motion after the move must survive a real project save, undo and reload.
import assert from 'node:assert/strict';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import {withTimeline} from './timeline-browser.mjs';

const lens=(x,z,fov)=>[x,0,z,0,0,0,0,1,0,fov,1,0];
const eye={frame:1,values:lens(0,2,48),interpolation:'orbit',channels:[0,1,2,3,4,5,6,7,8,10,11]};
const zoom={frame:13,values:lens(0,2,48),interpolation:'linear',channels:[9]};
const end={frame:37,values:lens(2,0,72),interpolation:'linear'};
const tracks=[{kind:'camera',target:'view',keys:[eye,zoom,end]}];
await withTimeline(async({page,area,until,read,sheet,initial,press,focus})=>{
  const mod=process.platform==='darwin'?'Meta':'Control';
  const reports=[],clock=area.locator('.motion-clock');
  await page.setViewportSize({width:1540,height:920});
  await focus();
  const pick=async frame=>{
    const box=await sheet.boundingBox();
    await page.mouse.click(box.x+((frame-1)/119+.06)/1.12*box.width,box.y+42);
    assert.equal(await area.locator('[data-flow="timeline.frame"]').inputValue(),String(frame));
  };
  const change=async action=>{
    const revision=(await read()).revision;
    await action();
    return await until(async()=>{
      const doc=await read();
      if(doc.revision===revision||(await clock.innerText()).includes('正在保存'))return;
      assert.equal(doc.revision,revision+1);
      // The history endpoint can finish before the new keys reach the sheet.
      if(Number(await area.locator('.motion-track small').innerText())!==doc.paint.animation.tracks[0].keys.length)return;
      return doc.paint.animation;
    },'单次镜头修改');
  };
  const check=(clip,first)=>{
    const t=clip.tracks[0];
    assert.deepEqual(t.keys.map(k=>k.frame),[first,37]);
    assert.equal(t.keys[0].interpolation,'orbit');
    const points=[];
    for(let n=first;n<=37;n++){
      const p=sampleAnimation(clip,n)[0].values,ratio=(n-first)/(37-first);
      const turn=Math.PI/2*ratio*ratio*(3-2*ratio);
      assert.ok(Math.abs(p[0]-2*Math.sin(turn))<1e-9&&Math.abs(p[2]-2*Math.cos(turn))<1e-9);
      assert.ok(Math.abs(p[9]-(48+24*ratio))<1e-9);
      points.push(p);
    }
    return points;
  };
  for(const [from,to] of [[1,13],[13,1]]){
    await pick(from);
    const moved=await change(async()=>{
      await press('g');
      for(const k of String(to-from))await press(k);
      assert.ok((await clock.innerText()).includes((to>from?'+':'')+(to-from)+' 帧'));
      await press('Enter');
    });
    const points=check(moved,to);reports.push(points);
    if(from===1){
      const undo=await change(()=>press(mod+'+z'));
      assert.deepEqual(undo.tracks,initial.paint.animation.tracks);
    }else{
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
      await sheet.waitFor();await pick(1);
      assert.deepEqual(check((await read()).paint.animation,to),points);
    }
  }
  assert.deepEqual(reports[0][12],reports[1][18]);
  console.log('PASS M-01 camera orbit and lens stay independent in both orders, undo and reopen',reports.map(p=>p.length));
},{tracks});
