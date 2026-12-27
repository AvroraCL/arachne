// Put two distinct strokes on the same visible surface, reorder them through
// the workbench and inspect the persisted texture, not just the list order.
import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';
import sharp from 'sharp';

await withUVBrowser(async({page,project,base,until})=>{
  const url=base+'/api/projects/'+project;
  const doc=async()=> (await fetch(url)).json();
  const initial=await doc(),slot=initial.source.material;
  const r=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:initial.revision,operations:[{op:'textureLayout',layout:{[slot]:{size:1024,tiles:[]}}}]})});
  assert.ok(r.ok);
  const tile=d=>d.paint.textureLayout[slot].tiles.find(t=>t.number===1001);
  const pixels=async d=>{
    const response=await fetch(url+'/paint/assets/'+tile(d).asset);
    assert.ok(response.ok,'missing active tile '+tile(d).asset);
    const bytes=await response.arrayBuffer();
    return sharp(Buffer.from(bytes)).ensureAlpha().raw().toBuffer();
  };
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
  await view.waitFor();
  const panel=page.locator('.texture-pages:visible').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  const armed=panel.locator('[data-surface]');
  await armed.click();
  const box=await view.boundingBox();
  async function write(action){
    const before=await doc();
    await action();
    await until(async()=>(await doc()).revision===before.revision+1,'commit');
    await panel.locator('[data-surface]:enabled').waitFor();
    return doc();
  }
  async function paint(ink){
    await panel.locator('[data-flow="texture.color"]').evaluate((el,value)=>{
      el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));
    },ink);
    const submitted=page.waitForRequest(r=>r.url().includes('/paint/material-maps?'));
    const result=await write(()=>page.mouse.click(box.x+box.width*.55,box.y+box.height*.44));
    const [edit]=JSON.parse((await submitted).headers()['x-udim-edits']);
    assert.equal(edit.origin.length,2);
    const layer=tile(result).layers.at(-1);
    assert.ok(!('origin' in layer));
    const {width,height}=result.paint.assets[layer.asset];
    assert.deepEqual([width,height],[1024,1024]);
    return result;
  }
  const red=await paint('#ff0000'),blue=await paint('#0000ff');
  const [a,b]=tile(blue).layers;
  assert.notEqual(a.asset,b.asset);
  await page.keyboard.press('Escape');
  const row=n=>panel.locator('[data-stroke-index="'+n+'"]');
  const menu=page.getByRole('menu',{name:'瓦片笔触操作'});
  const item=name=>menu.getByRole('menuitem',{name});
  await row(1).locator('[data-actions]').click();
  assert.ok(await item('上移一层').isDisabled());
  if(process.env.ARACHNE_BRUSH_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_BRUSH_EVIDENCE+'.png'});
  const moved=await write(()=>item('下移一层').click());
  assert.deepEqual(tile(moved).layers,[b,a]);
  const first=await pixels(red),second=await pixels(blue),third=await pixels(moved);
  let overlap=0;
  for(let i=0;i<first.length;i+=4){
    if(first[i]===255&&first[i+2]===0&&second[i]===0&&second[i+2]===255){
      assert.equal(third[i],255);assert.equal(third[i+2],0);overlap++;
    }
  }
  assert.ok(overlap>0);
  await row(1).locator('label').click({button:'right'});
  const copied=await write(()=>item('复制笔触').click());
  assert.deepEqual(tile(copied).layers,[b,a,a]);
  const hidden=await write(()=>row(2).locator('input[type=checkbox]').uncheck());
  assert.ok(!tile(hidden).layers[2].visible&&tile(hidden).layers[1].visible);
  const undo=async()=>{
    await page.locator('#undo:enabled').waitFor({state:'attached',timeout:5000});
    await page.keyboard.press('Control+z');
  };
  await write(undo);
  const undone=await write(undo);
  assert.deepEqual(tile(undone),tile(moved));
  const restored=await write(undo);
  assert.deepEqual(tile(restored),tile(blue));
  await page.locator('#redo:enabled').waitFor({state:'attached'});
  // Hold the actual response after the server advances the revision. Until
  // the workbench sees it, the stroke indices still describe the old order.
  let blocked;
  await page.route('**/paint/redo',async route=>{
    const response=await route.fetch();
    blocked=await row(1).locator('input[type=number]').isDisabled();
    await route.fulfill({response});
  },{times:1});
  const redone=await write(()=>page.keyboard.press('Control+Shift+z'));
  assert.equal(blocked,true,'stroke opacity accepted edits against a stale revision');
  assert.deepEqual(tile(redone),tile(moved));
  // Recompose once from the returned rectangles and once from disk. Both
  // should preserve partial alpha and the same immutable background.
  const reads=new Set();
  page.on('request',r=>{
    const url=new URL(r.url());
    if(url.pathname.includes('/paint/assets/'))reads.add(url.pathname.split('/').at(-1));
  });
  const changeOpacity=()=>write(async()=>{
    const field=row(1).locator('input[type=number]:enabled');
    await field.fill('47');
    await field.press('Tab');
  });
  const diameter=panel.locator('[aria-label="视口画笔直径"]');
  const maskTool=panel.locator('[data-mask-tool]');
  const edit=async()=>{
    await row(1).locator('label').click({button:'right'});
    await item('在视口编辑蒙版').click();
    await maskTool.waitFor();
    assert.equal(await armed.textContent(),'完成');
    assert.ok(await row(1).getAttribute('data-editing-mask')!==null);
  };
  const dab=()=>page.mouse.click(box.x+box.width*.55,box.y+box.height*.44);
  const softCut=async()=>{
    await edit();
    const hard=panel.locator('[aria-label="视口画笔硬度"]');
    await hard.fill('42');
    await diameter.fill('18');
    const d=await write(dab);
    const image=await pixels(d); // Undo removes the asset from the active revision.
    await hard.fill('100');
    await armed.click();
    await write(undo);
    return {d,image};
  };
  const warm=await changeOpacity();
  assert.equal(tile(warm).layers[1].opacity,47);
  assert.ok(!reads.has(a.asset)&&!reads.has(b.asset),'warm stroke read a whole layer');
  const warmCut=await softCut();
  assert.ok(!reads.has(a.asset)&&!reads.has(b.asset),'warm mask read a whole layer');
  assert.notEqual(tile(warm).asset,tile(warmCut.d).asset);
  await write(undo);
  const cleared=page.waitForResponse(r=>r.url().endsWith('/api/texture-cache')&&r.request().method()==='POST');
  await panel.locator('[data-clear]').click();
  assert.ok((await cleared).ok());
  await panel.locator('[data-surface]:enabled').waitFor();
  reads.clear();
  const cold=await changeOpacity();
  assert.ok(reads.has(a.asset)&&reads.has(b.asset),'disk fallback did not load both layers');
  assert.equal((await pixels(warm)).compare(await pixels(cold)),0);
  const coldCut=await softCut();
  assert.deepEqual(tile(warmCut.d).layers,tile(coldCut.d).layers);
  assert.equal(warmCut.image.compare(coldCut.image),0);
  console.log('PASS M-01 opacity and partial mask edits with hot and empty stroke caches');
  console.log('PASS M-01 reorder',overlap,'opaque pixels, duplicate, independent visibility and three undos');

  await write(undo);
  await edit();
  await diameter.fill('10');
  const cut=await write(dab);
  const mask=tile(cut).layers[1].mask;
  assert.ok(mask);
  assert.deepEqual(tile(cut).layers,[b,{...a,mask}]);
  const png=new Uint8Array(await (await fetch(url+'/paint/assets/'+mask)).arrayBuffer());
  assert.equal(png[24],16);
  const masked=await pixels(cut);
  let removed=0,kept=0;
  for(let i=0;i<third.length;i+=4){
    if(third[i]===255&&third[i+2]===0&&second[i]===0&&second[i+2]===255){
      if(masked[i]===0&&masked[i+2]===255)removed++;
      if(masked[i]===255&&masked[i+2]===0)kept++;
    }
  }
  assert.ok(removed>0&&kept>0);
  if(process.env.ARACHNE_BRUSH_EVIDENCE)await page.screenshot({path:process.env.ARACHNE_BRUSH_EVIDENCE+'-mask.png'});
  await page.keyboard.press('Escape');
  assert.equal(await armed.getAttribute('aria-pressed'),'false');
  assert.ok(await maskTool.isHidden());
  assert.deepEqual(tile(await write(undo)),tile(redone));
  await page.locator('#redo:enabled').waitFor({state:'attached'});
  assert.deepEqual(tile(await write(()=>page.keyboard.press('Control+Shift+z'))),tile(cut));
  await edit();
  await maskTool.locator('[data-restore]').click();
  await diameter.fill('30');
  const clean=await write(dab);
  assert.deepEqual(tile(clean).layers,[b,a]);
  assert.equal((await pixels(clean)).compare(third),0);
  await dab();
  await until(async()=>(await panel.locator('output').textContent())==='蒙版无变化','unchanged mask');
  assert.equal((await doc()).revision,clean.revision);
  await armed.click();
  assert.ok(await maskTool.isHidden());
  console.log('PASS M-01 viewport mask erased',removed,'pixels, kept',kept,'and restored the original after undo/redo');
});
