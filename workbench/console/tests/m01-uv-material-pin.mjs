import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const initial=await read();
  await a.load(project);
  await page.locator('.editor-area[data-editor=scene]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'纹理集',exact:true}).click({timeout:5000});
  const sets=page.getByRole('group',{name:'纹理集材质槽'});
  const focus=async name=>{
    const b=sets.getByRole('button',{name,exact:true});
    await b.click();
    await until(async()=>await b.getAttribute('aria-pressed')==='true'&&
      await a.editor.locator('select[aria-label="UV 纹理集"] option').first().textContent()===name,'选择 '+name);
  };
  const pin=async()=>{
    await a.editor.locator('.uv-toolbar button:visible').filter({hasText:/^视图$/}).first().click();
    await page.getByRole('menuitem',{name:'固定当前贴图',exact:true}).click();
  };
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-pin-'+name+'.png'});
  };
  const current=()=>a.editor.locator('select[aria-label="UV 纹理集"]').evaluate(el=>el.selectedOptions[0].textContent);
  const exportSVG=async()=>{
    const ready=page.waitForEvent('download');
    await a.menu('导出 UV 布局 SVG');
    const file=await ready;
    return [file.suggestedFilename(),await readFile(await file.path(),'utf8')];
  };
  const toggle=a.editor.getByRole('button',{name:'固定当前贴图',exact:true});
  await pin();
  assert.equal(await toggle.getAttribute('aria-pressed'),'true');
  await a.key('4');await a.key('a');
  const start=await a.summary.textContent(),svg=await exportSVG();
  console.log('before',await current(),start,svg[0]);
  await focus('Signal');
  await until(async()=>/^UV 1/.test(await a.summary.textContent()),'切换活动纹理集');
  await shot('Signal');
  const saved=await exportSVG();
  console.log('after',await current(),await a.summary.textContent(),saved[0]);
  assert.equal(await current(),'Porcelain');
  assert.equal(await a.summary.textContent(),start);
  assert.equal(saved[0],svg[0]);
  assert.ok(svg[1]===saved[1]);
  await focus('Porcelain');await focus('Signal');
  assert.equal(await current(),'Porcelain');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  await until(async()=>await current()==='Signal'&&/^UV 1/.test(await a.summary.textContent()),'取消固定后跟随活动纹理集');
  const signal=await exportSVG();assert.equal(signal[0],'Signal-UV.svg');
  assert.notEqual(signal[1].length,svg[1].length);
  await pin();
  await focus('Porcelain');
  assert.equal(await current(),'Signal');
  await shot('Porcelain');
  await page.reload({waitUntil:'domcontentloaded'});
  await until(async()=>await a.summary.isVisible()&&/^UV 1/.test(await a.summary.textContent()),'重开 UV');
  assert.equal(await current(),'Signal');
  const reopened=await exportSVG();
  assert.ok(reopened[1]===signal[1]);
  assert.equal(await toggle.getAttribute('aria-pressed'),'true');
  const originalStyle=await a.editor.getAttribute('style');
  for(const width of [820,760,650,584,551,535,524,511,490,450,430,406,388,370,350,320,260,180]){
    await a.editor.evaluate((el,n)=>Object.assign(el.style,{position:'fixed',left:'0',top:'60px',width:n+'px',height:'340px',zIndex:'1000'}),width);
    const overflow=await a.editor.locator('.area-header-tools').evaluate(async el=>{
      await new Promise(requestAnimationFrame);
      return el.scrollWidth-el.clientWidth;
    });
    assert.equal(overflow,0,'header width '+width);
    if(width>=450)assert.ok(await toggle.isVisible(),'pin visible '+width);
    else if(!await toggle.isVisible())assert.equal(await a.editor.locator('.uv-texture-set').evaluate(el=>getComputedStyle(el).outlineStyle),'solid');
    if(width===450||width===320)await shot('compact'+width);
  }
  await a.editor.evaluate((el,s)=>s===null?el.removeAttribute('style'):el.setAttribute('style',s),originalStyle);
  const menu=a.editor.locator('details.area-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button',{name:'左右分割',exact:true}).click({noWaitAfter:true});
  const editors=page.locator('.editor-area[data-editor=uv]:visible');
  await until(async()=>await editors.count()===2&&await editors.nth(1).locator('.uv-count').isVisible(),'左右 UV 区');
  const right=editors.nth(1);
  const picker=right.locator('select[aria-label="UV 纹理集"]');
  const target=()=>picker.evaluate(el=>el.selectedOptions[0]?.textContent);
  const rightPin=right.locator('.uv-pin-image');
  if(await rightPin.getAttribute('aria-pressed')==='true'){
    await right.locator('.uv-toolbar button:visible').filter({hasText:/^视图$/}).first().click();
    await page.getByRole('menuitem',{name:'固定当前贴图',exact:true}).click();
  }
  await focus('Graphite');
  await until(async()=>await target()==='Graphite'&&/^UV 1/.test(await right.locator('.uv-count').textContent()),'未固定的 UV 区跟随材质');
  await shot('dual');
  assert.equal(await current(),'Signal');
  await focus('Porcelain');
  await until(async()=>await target()==='Porcelain','未固定的 UV 区回到主材质');
  assert.equal(await current(),'Signal');
  console.log('PASS M-01 UV pin retains material, selection and exported layout independently of the active texture set');
  assert.equal((await read()).revision,initial.revision);
});
