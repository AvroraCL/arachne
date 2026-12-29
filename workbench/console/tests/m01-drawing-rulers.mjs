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
  assert.equal((await read()).revision,initial.revision);
});
