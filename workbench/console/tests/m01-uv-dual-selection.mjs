import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const initial=await read();
  await a.load(project);
  const menu=a.editor.locator('details.area-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button',{name:'左右分割',exact:true}).click({noWaitAfter:true});
  const views=page.locator('.editor-area[data-editor=uv]:visible');
  const editor=index=>{
    const area=views.nth(index),stage=area.locator('.uv-stage'),summary=area.locator('.uv-count');
    const text=()=>summary.textContent();
    return {
      key:async key=>{await stage.focus();await page.keyboard.press(key);},
      count:async()=>Number(await stage.getAttribute('data-uv-count')),
      total:async()=>Number(/\/ (\d+)/.exec(await text())?.[1]),
      pins:async()=>Number(/固定 (\d+)/.exec(await text())?.[1]??0),
      text
    };
  };
  const left=editor(0),right=editor(1);
  await until(async()=>await left.total()>0&&await right.total()>0,'左右 UV 编辑器');
  await right.key('3');await right.key('a');
  const faces=await right.count();assert.ok(faces>0);
  await left.key('Alt+v');
  await until(async()=>/V 预览缝合/.test(await a.stage.locator('.uv-notice').textContent()),'可缝合接缝');
  await left.key('p');
  assert.equal(await left.pins(),2);assert.equal(await right.pins(),2);
  await left.key('Alt+Shift+l');
  assert.equal(await left.count(),2);
  const edges=await left.total();
  await left.key('v');
  const dialog=page.locator('.uv-atlas-dialog');
  await dialog.getByRole('button',{name:'应用',exact:true}).click({timeout:5000});
  await dialog.waitFor({state:'hidden'});
  const check=async(step,n)=>{
    await until(async()=>await left.total()===edges-(2-n)&&await right.total()===faces,'缝合及历史 '+step);
    console.log(step,await left.text(),await right.text());
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-dual-'+step+'.png'});
    assert.equal(await left.count(),n);assert.equal(await right.count(),faces,'the other UV viewport must retain its own face selection');
    assert.equal(await left.pins(),2);assert.equal(await right.pins(),2);
    return read();
  };
  const stitched=await check('stitched',1);
  await right.key('Control+z');
  const undo=await check('undo',2);assert.deepEqual(undo.source.files,initial.source.files);
  await left.key('Control+Shift+z');
  const redo=await check('redo',1);assert.deepEqual(redo.source.files,stitched.source.files);
  assert.equal(redo.revision,initial.revision+3);
  console.log('PASS M-01 independent UV faces, seam picks and shared pins survive cross-view undo/redo');
  await left.key('Alt+v');
  await until(async()=>/V 预览缝合/.test(await a.stage.locator('.uv-notice').textContent()),'第二条可缝合接缝');
  await left.key('Alt+Shift+l');assert.equal(await left.count(),2);
  await left.key('v');
  await dialog.getByRole('button',{name:'应用',exact:true}).click({timeout:5000});
  await dialog.waitFor({state:'hidden'});
  await until(async()=>await left.total()>0&&await left.total()<edges-1&&await right.total()===faces,'第二次缝合完成');
  console.log('second seam',await left.text(),await right.text());
  assert.equal(await left.pins(),2);assert.equal(await right.pins(),2);
  await right.key('Control+z');
  await until(async()=>await left.total()===edges-1&&await right.total()===faces,'撤销第二条缝合');
  assert.equal(await left.pins(),2);assert.equal(await right.pins(),2);
  await right.key('Control+z');
  const previous=await check('both-undone',2);
  assert.deepEqual(previous.source.files,initial.source.files);
  console.log('PASS M-01 pinned points survive two successive seam undos');
});
