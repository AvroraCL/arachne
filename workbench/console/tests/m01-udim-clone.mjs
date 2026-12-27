// Use the real workbench, not a simulated hit. Reject background picks and
// keep the same Porcelain surface point through a resize and a camera orbit.
import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';

await withUVBrowser(async({base,page,project,until})=>{
  const url=base+'/api/projects/'+project;
  const doc=async()=> (await fetch(url)).json();
  const initial=await doc(),slot=initial.source.material;
  const r=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:initial.revision,operations:[{op:'textureLayout',layout:{[slot]:{size:512,tiles:[]}}}]})});
  if(!r.ok)throw Error((await r.text()).slice(0,220));
  const start=await doc();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
  await view.waitFor();
  const panel=page.locator('.texture-pages:visible').first(),info=panel.locator('output').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  const tool=panel.locator('select[aria-label="三维笔刷"]');
  await tool.selectOption('clone',{force:true});
  await panel.locator('[data-surface]').click();
  await page.locator('#workspace[data-texture-brush]').waitFor();
  const field=panel.locator('[data-flow="texture.diameter"]'),ring=view.locator('.udim-brush-cursor');
  const area0=await view.boundingBox();
  await page.mouse.move(area0.x+area0.width*.53,area0.y+area0.height*.48);
  await page.keyboard.press(']');
  const size=Number(await field.inputValue());
  assert.ok(size>24,'brackets adjust the armed brush before first click, got '+size);
  assert.equal((await ring.boundingBox()).width,size);
  await page.keyboard.press('[');
  assert.equal(await field.inputValue(),'24');
  const hardness=panel.locator('[data-flow="texture.hardness"]');
  for(let i=0;i<4;i++)await page.keyboard.press('Shift+[');
  assert.equal(await hardness.inputValue(),'60');
  assert.equal(await field.inputValue(),'24');
  assert.ok(Math.abs((await ring.locator('span').boundingBox()).width-14.4)<.1);
  await page.mouse.move(0,0);
  assert.equal(await ring.isVisible(),false);
  const sample=async(u,v)=>{
    const box=await view.boundingBox();
    await page.keyboard.down('Alt');
    try{await page.mouse.click(box.x+box.width*u,box.y+box.height*v);}
    finally{await page.keyboard.up('Alt');}
    return info.textContent();
  };
  const mark=view.locator('.udim-clone-source');
  const wrong=await sample(.15,.17);
  assert.equal(await mark.count(),0);
  const picked=await sample(.55,.44);
  console.log('M-01 sample',wrong,picked);
  if(process.env.ARACHNE_BRUSH_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_BRUSH_EVIDENCE+'.png'});
  assert.match(wrong,/可见/);
  assert.equal(await mark.count(),1);
  const before=await mark.boundingBox();
  await page.setViewportSize({width:1260,height:850});
  await until(async()=>Math.abs((await mark.boundingBox())?.x-before.x)>30,'follow viewport resize');
  const resized=await mark.boundingBox();
  const area=await view.boundingBox();
  const x=area.x+area.width*.5,y=area.y+area.height*.45;
  await page.mouse.move(x,y);await page.mouse.down({button:'middle'});
  await page.mouse.move(x+32,y+6,{steps:5});
  await page.mouse.up({button:'middle'});
  await until(async()=>Math.abs((await mark.boundingBox())?.x-resized.x)>1,'follow camera orbit');
  await page.waitForTimeout(350);
  const moved=await mark.boundingBox();
  assert.ok(moved);
  assert.equal((await doc()).revision,start.revision);
  if(process.env.ARACHNE_BRUSH_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_BRUSH_EVIDENCE+'-moved.png'});
  await page.mouse.click(moved.x+moved.width/2+8,moved.y+moved.height/2);
  await until(async()=>(await doc()).revision===start.revision+1,'paint at new angle');
  const changed=await doc();
  assert.equal(changed.paint.textureLayout[slot].tiles[0].layers[0].mode,'clone');
  // Turn the sampled side away. An occluding object (even from the same
  // material) must not replace the donor under the old cursor.
  await page.mouse.move(x,y);await page.mouse.down({button:'middle'});
  await page.mouse.move(x+area.height*.45,y,{steps:8});
  await page.mouse.up({button:'middle'});
  await until(async()=>await mark.isHidden(),'hide occluded source');
  await page.mouse.click(x,y);
  assert.match(await info.textContent(),/不可见/);
  assert.equal((await doc()).revision,changed.revision);
  await page.keyboard.press('Escape');
  assert.equal(await ring.count(),0);
  assert.equal(await mark.count(),0);
  await page.keyboard.press('Control+z');
  await until(async()=>(await doc()).revision===changed.revision+1,'undo clone');
  assert.deepEqual((await doc()).paint.textureLayout,start.paint.textureLayout);
  console.log('PASS M-01 clone source across resize and orbit, one-step undo');
});
