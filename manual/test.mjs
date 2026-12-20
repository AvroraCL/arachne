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
 assert.equal(await el('nav a').count(),27);
 assert.equal(await el('#s3 li a').count(),14);
 await el('.tiles a[href="first.html"]').click();
 await el('#s3 input[type=range]').press('ArrowLeft');
 assert.equal(await el('.compare').evaluate(e=>e.style.getPropertyValue('--split')),'49%');
 await el('#s3 .compare').scrollIntoViewIfNeeded();
 await snap('shell');
 await page.goto(base+'index.html#s3');
 await snap('tasks');
 await el('#s3 a[href="materials.html#s11"]').click();
 assert.match(await el('#s11 h2').innerText(),/换材质/);
 await el('.language').click();
 await page.waitForURL(/en\/materials.html#s11/);
 assert.match(await el('#s11 h2').innerText(),/Assign a material/);
 await page.goto(base+'en/index.html');
 await page.keyboard.press('Control+k');
 await el('#finder input').fill('washer');
 await el('.results a').first().waitFor();
 assert.match(await el('.results a').first().getAttribute('href'),/^cad\.html/);
 await page.keyboard.press('Escape');
 await page.goto(base);
 await page.keyboard.press('Control+k');
 await el('#finder input').fill('岛间距');
 await el('.results a').first().waitFor();
 await page.keyboard.press('Enter');
 await page.waitForURL(/uv.html#s2/);
 await el('.language').click();
 await page.waitForURL(/en\/uv.html#s2/);
 await el('header summary').click();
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
 await el('#filter').fill('cmd+t');
 assert.match(await el('tbody tr:visible').allTextContents().then(a=>a.join()),/自由变换/);
 await el('#filter').fill('关键帧');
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
 for(const width of [320,390,768,960,1024,1280,1440]){
   await page.setViewportSize({width,height:810});
   for(const p of ['','en/','next/en/','en/cli.html','sequence.html','next/en/sequence.html','next/model.html','shortcuts.html','render.html','m01.html']){
     await page.goto(base+p);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+' '+p);
     const label=await el('.language').innerText();
     assert.equal(label.trim(),p.includes('en/')?(width<=690?'中文':'简体中文'):(width<=690?'EN':'English'));
     if(await el('.hero').count()){
       const covers=await el('main').evaluate(async main=>{
         const artwork=[...main.querySelectorAll('.art')];
         const sources=artwork.map(node=>getComputedStyle(node).backgroundImage);
         await Promise.all(sources.map(src=>{
           const image=new Image();
           image.src=src.match(/^url\("(.+)"\)$/)[1];
           return image.decode();
         }));
         // Check rendered glyphs, since the heading block includes whitespace.
         const range=document.createRange();
         range.selectNodeContents(main.querySelector('h1'));
         const title=range.getBoundingClientRect();
         const cover=main.querySelector('.cover').getBoundingClientRect();
         // The left 42.5% is reserved for copy. Narrow layouts stack the title below.
         return {count:new Set(sources).size,
           clear:title.right<=cover.left+cover.width*.425 || title.top>=cover.bottom};
       });
       assert.deepEqual(covers,{count:4,clear:true},width+' '+p);
       if(width===960&&p==='en/')await snap('tablet');
     }
     if(width===390&&p==='en/')await snap('mobile');
   }
 }
 // Check each new guide with a narrow viewport in both languages.
 await page.setViewportSize({width:320,height:720});
 for(const language of ['','en/']){
   for(const slug of ['first','files','retouch','nodes','motion','mmd','inspection','delivery','plugins','cad','agent-start']){
     await page.goto(base+language+slug+'.html');
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
       [...document.querySelectorAll('main img')].every(i=>i.naturalWidth>0)),language+slug);
     assert.equal(await el('.page-outline a').count(),await el('article section').count());
   }
 }
 await page.setViewportSize({width:375,height:810});
 await page.goto(base+'motion.html');
 await el('.page-outline summary').click();
 await snap('outline');
 await el('.page-outline a[href="#s3"]').click();
 await page.waitForURL(/motion\.html#s3/);
 assert.equal(await el('.page-outline').getAttribute('open'),null);
 assert.ok(await el('#s3').evaluate(s=>s.getBoundingClientRect().top>=56 && s.getBoundingClientRect().top<innerHeight));
 await page.goto(base+'shortcuts.html');
 await el('#filter').fill('快速蒙版');
 await el('.page-outline summary').click();
 assert.equal(await el('.page-outline a:visible').count(),1);
 await el('.mobile').click();
 assert.ok(await el('nav a[aria-current]').evaluate(a=>a.getBoundingClientRect().bottom<=innerHeight));
 await el('.mobile').click();
 await el('.mobile').click();
 await el('nav a[href="r17.html"]').click();
 await page.waitForURL(/r17.html/);
 // System changes, manual override, language/version changes and storage.
 const scheme=()=>el('html').getAttribute('data-theme');
 const setTheme=mode=>el('.theme select').selectOption(mode);
 const art=()=>el('.chapter-art').evaluate(e=>getComputedStyle(e).backgroundImage);
 await page.emulateMedia({colorScheme:'dark'});
 await el('html[data-theme=dark]').waitFor();
 assert.match(await art(),/night-ch-r17.webp/);
 await page.goto(base+'next/en/cad.html');
 await snap('dark-mobile');
 await setTheme('light');
 assert.equal(await scheme(),'light');
 assert.doesNotMatch(await art(),/night-ch-/);
 await page.goto(base+'uv.html');
 assert.equal(await scheme(),'light');
 await page.setViewportSize({width:1440,height:918});
 await snap('chapter');
 await setTheme('dark');
 await page.emulateMedia({colorScheme:'light'});
 await page.reload();
 assert.equal(await scheme(),'dark');
 await snap('chapter-dark');
 await page.goto(base+'s09.html');
 await el('main img[src*="efficiency"]').scrollIntoViewIfNeeded();
 assert.ok(await el('.chapter-art').evaluate(node=>node.previousElementSibling.matches('h1+p')));
 await snap('chart');
 await page.goto(base);
 await snap('dark');
 await el('.search').click();
 await el('#finder input').fill('材质');
 await el('.results a').first().waitFor();
 await snap('dark-search');
 await page.keyboard.press('Escape');
 await setTheme('auto');
 assert.equal(await scheme(),'light');
 assert.deepEqual(errors,[]);
 console.log('PASS navigation, search, versions, shortcuts, zoom, comparison, bilingual CLI and mobile widths');
}finally{await browser.close()}
