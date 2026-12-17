// Run after installing workbench/console's development dependencies.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium}=createRequire(new URL('../workbench/console/package.json',import.meta.url))('playwright-core');
const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER});
const base=process.argv[2]||'http://127.0.0.1:8784/';
const page=await browser.newPage({viewport:{width:1440,height:976}});
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('response',r=>{if(r.status()>=400)errors.push(r.url())});
page.setDefaultTimeout(6500);
const el=s=>page.locator(s);
const snap=async file=>{if(process.env.SCR)await page.screenshot({path:process.env.SCR+'/guide-'+file+'.jpg',quality:90});};
try{
 await page.goto(base);
 await snap('desktop');
 await page.keyboard.press('Control+k');
 await el('#finder input').fill('岛间距');
 await el('.results a').first().waitFor();
 await page.keyboard.press('Enter');
 await page.waitForURL(/uv.html#s2/);
 await el('.language').click();
 await page.waitForURL(/en\/uv.html#s2/);
 await el('summary').click();
 await el('.versions a').last().click();
 await page.waitForURL(/next\/en\/uv.html#s2/);
 assert.equal(await el('[data-frame]').count(),3);
 await el('[data-frame]').last().click();
 assert.match(await el('.demo').getAttribute('src'),/stretch-after\.jpg$/);
 await page.goto(base+'next/materials.html#s6');
 await el('[data-frame]').last().click();
 assert.match(await el('.demo').getAttribute('src'),/manual-uv\.jpg$/);
 await page.goto(base+'uv.html');
 assert.equal(await el('[data-frame]').count(),3);
 await page.goto(base+'next/en/shortcuts.html');
 await el('#filter').fill('backspace');
 assert.equal(await el('tbody tr:visible').count(),1);
 await page.goto(base+'shortcuts.html');
 await el('#filter').fill('backspace');
 assert.equal(await el('tbody tr:visible').count(),1);
 await page.goto(base+'m01.html');
 await el('[data-frame]').nth(2).click();
 await el('.demo').click();
 assert.match(await el('#lightbox img').getAttribute('src'),/top.jpg/);
 await page.keyboard.press('Escape');
 await page.goto(base+'r17.html');
 await el('.compare input').press('ArrowRight');
 assert.equal(await el('.compare').evaluate(e=>e.style.getPropertyValue('--split')),'51%');
 await snap('r17');
 await page.goto(base+'en/cli.html#s13');
 assert.match(await el('#s13').innerText(),/arachne export glb/);
 await el('.language').click();
 await page.waitForURL(/\/cli.html#s13/);
 assert.match(await el('#s13').innerText(),/arachne export glb/);
 for(const p of ['s09.html','en/s09.html','next/s09.html','next/en/s09.html']){
   await page.goto(base+p);
   const charts=el('main img[src*="s09-"][src$=".svg"]');
   assert.equal(await charts.count(),2);
   for(const width of [320,768,1280,1632]){
     await page.setViewportSize({width,height:810});
     assert.ok(await charts.evaluateAll(images=>images.every(img=>{
       const rect=img.getBoundingClientRect(),column=img.closest('main').getBoundingClientRect();
       return img.naturalWidth>0 && rect.width>0 && rect.left>=column.left && rect.right<=column.right+1;
     })),width+' '+p);
   }
   await charts.first().press('Enter');
   assert.ok(await el('#lightbox').isVisible());
   await page.keyboard.press('Escape');
 }
 for(const width of [320,390,768,960,1280,1440]){
   await page.setViewportSize({width,height:810});
   for(const p of ['','en/','next/en/','en/cli.html','sequence.html','next/en/sequence.html','next/model.html','shortcuts.html','render.html','m01.html']){
     await page.goto(base+p);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+p);
     const label=await el('.language').innerText();
     assert.equal(label.trim(),p.includes('en/')?(width<=690?'中文':'简体中文'):(width<=690?'EN':'English'));
     if(width===390&&p==='en/')await snap('mobile');
   }
 }
 await page.setViewportSize({width:375,height:810});
 await el('.mobile').click();
 await el('nav a[href="r17.html"]').click();
 await page.waitForURL(/r17.html/);
 assert.deepEqual(errors,[]);
 console.log('PASS navigation, search, versions, shortcuts, zoom, comparison, bilingual CLI and mobile widths');
}finally{await browser.close()}
