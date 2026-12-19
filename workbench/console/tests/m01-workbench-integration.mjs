// Run from workbench/console with ARACHNE_BROWSER set to an installed Chromium browser.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import net from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

async function until(check){
  for(let i=0;i<300;i++){
    const result=await check();
    if(result)return result;
    await sleep(100);
  }
  throw Error('M-01 工作台等待超时');
}
await using run=await createTestRun('m01-workbench-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],
  env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_SERVICE_STDIN:'1'}
});
const stopped=once(server,'close');
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const result=await fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip',Origin:base},
    body:await readFile('../../examples/m01/M-01.arcd')});
  if(!result.ok)throw Error(await result.text());
  const {id}=await result.json();
  const read=async()=>await (await fetch(base+'/api/projects/'+id)).json();
  const saved=async revision=>until(async()=>{
    const doc=await read();
    if(doc.revision>revision)return doc;
  });
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
    args:process.platform==='darwin'?['--enable-gpu','--use-angle=metal']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/paint.html?project='+id,{waitUntil:'domcontentloaded'});
  const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
  const setup=page.locator('dialog.extension-dialog').getByRole('button',{name:/进入工作台|Continue/});
  await setup.or(view).first().waitFor();
  if(await setup.isVisible())await setup.click();
  await view.waitFor();
  const key=k=>page.keyboard.press(k);
  const settings=page.locator('[data-editor=renderSettings]:visible');
  await settings.locator('button[data-category=render]').click();
  await settings.getByText('视口采样',{exact:true}).click();
  await settings.locator('input[aria-label=自适应采样]').check();
  const noise=settings.locator('input[aria-label=噪波阈值]:visible');
  const initial=await noise.inputValue();
  await noise.dblclick();
  const edit=page.locator('.workspace-range-editor:visible');
  await edit.fill('0.035');await edit.press('Enter');
  const command=async name=>{
    await noise.click({button:'right'});
    await page.getByRole('menuitem',{name,exact:true}).click();
  };
  await command('收藏参数');
  await noise.locator('..').and(page.locator('[data-favorite]')).waitFor();
  await command('复制参数');
  await noise.locator('..').locator('.property-reset').click();
  assert.equal(await noise.inputValue(),initial);
  await command('粘贴参数');
  assert.equal(+await noise.inputValue(),.035);
  const original=await read();
  await view.click();await view.hover();await key('g');
  await page.locator('[data-stat=hints]').getByText('取消').waitFor();
  await key('Escape');
  await page.locator('[data-area-mode=material]').click();
  await view.waitFor();
  await page.locator('.texture-set-row[aria-label=Elastomer][aria-pressed=true]:visible').waitFor();
  await page.locator('button[data-flow="viewport.paintLayer"]:visible').first().click();
  const before=await saved(original.revision);
  await view.and(page.locator('[data-tool=paint]')).waitFor();
  await view.hover();await key(']');
  const radius=page.locator('[data-editor=viewport] [data-brush-setting=brush-radius]:visible').first();
  assert.ok(+await radius.inputValue()>.14);
  await view.click({button:'right'});
  const popup=page.getByRole('dialog',{name:'快捷笔刷'});
  await popup.getByText('柔笔').click();await key('Escape');
  assert.equal(+await radius.inputValue(),.25);
  await page.getByRole('button',{name:'二维材质绘制',exact:true}).first().click();
  const flat=page.locator('[data-editor=texturePaint]');
  const canvas=flat.locator('canvas[aria-label=材质贴图画布]');
  await canvas.waitFor();
  await until(async()=>+(await canvas.getAttribute('width'))>=512);
  await canvas.click({button:'right'});await popup.getByText('硬笔').click();await key('Escape');
  await canvas.click();
  const second=await saved(before.revision);
  const strokes=doc=>doc.paint.textureSets.Elastomer.layers.at(-1).strokes;
  assert.equal(strokes(second).length,1);
  await view.click();
  const third=await saved(second.revision);
  assert.equal(strokes(third).length,2);
  assert.deepEqual(third.paint.layers,original.paint.layers);
  await canvas.hover();await key('Control+z');
  const undo=await saved(third.revision);
  assert.deepEqual(undo.paint,second.paint);
  await page.locator('button.layer-mask:visible').first().click();
  await flat.and(page.locator('[data-status-tool=mask]')).waitFor();
  await view.and(page.locator('[data-tool=mask]')).waitFor();
  await canvas.click();
  const mask=await saved(undo.revision);
  const changed=mask.paint.textureSets.Elastomer.layers.filter((layer,index)=>
    JSON.stringify(layer)!==JSON.stringify(undo.paint.textureSets.Elastomer.layers[index]));
  assert.equal(changed.length,1);
  assert.ok(changed[0].maskStrokes?.length);
  assert.deepEqual(mask.paint.layers,original.paint.layers);
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 parameters, hints, brush palette, two painters, undo and mask isolation');
}finally{
  await browser?.close();
  server.stdin.end();await stopped;
}
