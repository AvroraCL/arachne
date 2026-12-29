import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=>(await fetch(url)).json();
  const seed=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:['large','small'].flatMap((documentId,i)=>[
      {op:'image',action:'create',documentId,patch:{name:i?'小画板':'大画板',width:i?128:8192,height:i?128:4096}},
      {op:'image',action:'addLayer',documentId,layerId:'ink',kind:'pixel'}
    ])})});
  assert.equal(seed.status,200);
  const initial=await read(),mod=process.platform==='darwin'?'Meta':'Control';
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.setViewportSize({width:978,height:730});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true}),tab=name=>ed.getByRole('tab',{name,exact:true});
  const stage=ed.locator('.document-image-stage'),top=ed.locator('.document-ruler-top');
  const guide=ed.locator('.document-guide-line'),readout=ed.locator('.document-ruler-readout');
  const cross=ed.locator('.document-origin-crosshair');
  const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('arachne-image-rulers-v1')));
  const blur=()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await tab('大画板').click();
  await top.waitFor();await canvas.waitFor();
  const b=await stage.boundingBox(),cx=Math.floor(b.x+b.width/2),cy=Math.floor(b.y+b.height/2);
  const start=async(x,y,dx,dy)=>{
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(dx,dy,{steps:4});
  };
  const end=()=>page.mouse.up();
  const add=async()=>{await start(cx,b.y+10,cx,cy);await end();};
  await add();
  const original=(await state()).guidesByDoc.large;
  assert.equal(original.length,1);
  const title=await guide.getAttribute('title');
  for(const cancel of [blur,()=>page.keyboard.press('Escape')]){
    await start(cx,cy,cx,cy+60);
    assert.ok(await readout.isVisible());
    await page.keyboard.down('Alt');
    await page.mouse.move(cx+32,cy+55);
    assert.equal(await stage.getAttribute('data-guide-dragging'),'v');
    await cancel();
    assert.ok(await readout.isHidden());
    assert.equal(await stage.getAttribute('data-guide-dragging'),null);
    await page.keyboard.up('Alt');await end();
    assert.equal(await guide.getAttribute('title'),title);
    assert.deepEqual((await state()).guidesByDoc.large,original);
  }
  await start(cx,b.y+10,cx,cy+30);await blur();await end();
  assert.equal(await guide.count(),1);
  await start(b.x+10,b.y+10,cx,cy);
  await blur();await end();
  assert.ok(await cross.isHidden());
  assert.ok(await readout.isHidden());
  await shot('drawing-ruler-cancel');
  await start(cx,cy,cx,cy+32);await end();
  assert.notEqual(await guide.getAttribute('title'),title);
  console.log('PASS M-01 guide changes commit only on release, blur and Escape cancel new guides, moves and origin');

  await start(b.x+10,b.y+10,cx+100,cy+45);await end();
  const shifted=await guide.getAttribute('title');
  assert.ok(shifted.includes(' · -'));
  await tab('小画板').click();
  await add();
  const coord=async()=>Number(/ · (-?[\d.]+) px/.exec(await guide.getAttribute('title'))[1]);
  assert.ok(Math.abs(await coord()-64)<1);
  const centered=await guide.getAttribute('title');
  await start(b.x+10,b.y+10,cx,cy);await end();
  assert.ok(Math.abs(await coord())<1);
  const origins=(await state()).originsByDoc;
  assert.deepEqual(origins.small,[64,64]);
  assert.ok(origins.large[1]>2048);
  const corner=ed.locator('.document-ruler-corner');
  await corner.dblclick();
  assert.ok(Math.abs(await coord()-64)<1);
  assert.deepEqual((await state()).originsByDoc,{large:origins.large});
  await page.reload();
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await tab('大画板').click();
  await page.waitForFunction(expected=>document.querySelector('.document-guide-line')?.title===expected,shifted);
  await tab('小画板').click();
  await page.waitForFunction(expected=>document.querySelector('.document-guide-line')?.title===expected,centered);
  await shot('drawing-ruler-small');
  assert.ok(Math.abs(await coord()-64)<1);
  console.log('PASS M-01 a moved 8K origin stays on its board after changing and resetting the 128px origin');

  await canvas.press(mod+'+r');
  assert.ok(await top.isHidden());
  await start(cx,cy,cx,b.y+11);
  assert.doesNotMatch(await readout.textContent(),/删除/);
  await end();
  assert.equal(await guide.count(),1);
  await start(cx,b.y+11,cx,b.y+b.height+2);
  assert.match(await readout.textContent(),/删除/);
  await page.keyboard.press('Escape');await end();
  await start(cx,b.y+11,cx,cy);await end();
  await canvas.press(mod+'+r');
  await start(cx,cy,cx,b.y+11);
  assert.match(await readout.textContent(),/删除/);
  await end();
  assert.equal(await guide.count(),0);
  await tab('大画板').click();
  await start(b.x+10,b.y+10,b.x+b.width-4,b.y+b.height-7);
  await shot('drawing-ruler-origin');
  const label=await readout.boundingBox();
  assert.ok(label.x>=b.x&&label.x+label.width<=b.x+b.width);
  assert.ok(label.y>=b.y&&label.y+label.height<=b.y+b.height);
  assert.match(await readout.textContent(),/原点 X: .* Y: .* px/);
  await page.keyboard.press('Escape');await end();
  console.log('PASS M-01 hidden rulers have no deletion strip, drag hints match release and both origin coordinates fit');
  assert.equal((await read()).revision,initial.revision);
});
