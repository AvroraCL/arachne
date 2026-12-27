// Simulate a slow and an unreadable page, keeping the real CLI render path,
// M-01 materials, server, Chromium and GPU shaders unchanged.
import {withUVBrowser} from './m01-uv-browser.mjs';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import assert from 'node:assert/strict';

await withUVBrowser(async({base,project,page})=>{
  const route=base+'/api/projects/'+project;
  const doc=await (await fetch(route)).json();
  async function post(path,body,type='application/json'){
    const r=await fetch(route+'/paint/'+path,{method:'POST',headers:{Origin:base,'Content-Type':type},
      body:type==='image/png'?body:JSON.stringify(body)});
    if(!r.ok)throw Error((await r.text()).slice(0,280));
    return r.json();
  }
  const options=encodeURIComponent(JSON.stringify({revision:doc.revision,name:'Delayed.png'}));
  const red=await sharp({create:{width:512,height:512,channels:3,background:'#f10819'}}).png().toBuffer();
  const {asset,document}=await post('assets?options='+options,red,'image/png');
  const green=await sharp({create:{width:1024,height:1024,channels:3,background:'#10ef10'}}).png().toBuffer();
  const extra=encodeURIComponent(JSON.stringify({revision:document.revision,name:'Trim.png'}));
  const {asset:signal,document:current}=await post('assets?options='+extra,green,'image/png');
  const layout={Porcelain:{size:512,tiles:[1001,1002,1012,1999].map(number=>({number,asset:asset.id}))},
    Signal:{size:512,tiles:[{number:1001,size:1024,asset:signal.id}]}};
  const clip={start:1,end:2,fps:24,tracks:[]};
  const {revision}=await post('commands',{revision:current.revision,operations:[{op:'textureLayout',layout},{op:'animation',clip}]});
  const html=await fs.readFile(new URL('../public/paint.html',import.meta.url),'utf8');
  const map=html.match(/<script type="importmap">.*?<\/script>/s)[0];
  await page.route(base+'/film',r=>r.fulfill({contentType:'text/html',body:map+'<body></body>'}));
  await page.goto(base+'/film');
  const trimURL=route+'/paint/assets/'+signal.id,trimReads=[];
  page.on('request',r=>{if(r.url().startsWith(trimURL))trimReads.push(r.url());});
  let phase='delayed',requests=0,sent=false;
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(route+'/paint/assets/'+asset.id+'**',async r=>{
    requests++;
    if(phase==='broken')return r.fulfill({status:404,body:'unavailable'});
    await gate;
    sent=true;
    await r.continue().catch(()=>{});
  });
  const render=()=>page.evaluate(async job=>{
    const {renderFilm}=await import('/film-render.mjs');
    return renderFilm(job);
  },{type:'png',options:{},project,revision,width:512,height:320,shots:[{frame:1},{frame:2}]});
  const file=page.waitForEvent('download',{timeout:50000});
  const timer=setTimeout(release,5000);
  try{
    const stats=await render();
    console.log('M-01 film',stats.drawn,'frames, delayed reads',requests,'released before export',sent);
    assert.equal(stats.drawn,2);
    assert.equal(sent,true);
  }finally{clearTimeout(timer);release();}
  const bytes=await fs.readFile(await (await file).path());
  if(process.env.ARACHNE_FILM_SHOT)await fs.writeFile(process.env.ARACHNE_FILM_SHOT,bytes);
  const frame=i=>sharp(bytes).extract({left:i*512,top:0,width:512,height:320}).removeAlpha().raw().toBuffer();
  const first=await frame(0);
  assert.ok(first.equals(await frame(1)));
  let shell=0,trim=0;
  for(let i=0;i<first.length;i+=3){
    const [r,g,b]=first.subarray(i,i+3);
    if(r>60&&r>g*1.7&&r>b*1.7)shell++;
    if(g>60&&g>r*1.7&&g>b*1.7)trim++;
  }
  console.log('Pixels on first frame',{shell,trim});
  assert.ok(shell>1000&&trim>100);
  assert.equal(requests,1);
  assert.deepEqual(trimReads,[trimURL],'a secondary material must not be reduced to a thumbnail');
  phase='broken';
  await assert.rejects(render(),/UDIM.*1001/);
  if(process.argv.includes('--monitor')){
    await page.goto(base+'/paint.html?project='+project);
    await page.locator('[data-area-mode=material]:enabled').first().click();
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
    const stats=page.locator('button.texture-stats');
    await page.locator('button.texture-stats.load-failed').waitFor();
    await stats.click();
    const panel=page.getByRole('region',{name:'贴图资源明细'});
    const retry=panel.getByRole('button',{name:'重新加载失败的瓦片'});
    await retry.waitFor();
    const shot=async name=>{
      if(process.env.ARACHNE_FILM_SHOT)await panel.screenshot({path:process.env.ARACHNE_FILM_SHOT+'.'+name+'.png'});
    };
    await shot('failed');
    assert.match(await panel.innerText(),/UDIM 1001/);
    phase='retry';
    await retry.click();
    await retry.waitFor({state:'hidden'});
    const rows=panel.locator('.texture-stats-colors > span');
    await rows.filter({hasText:'Porcelain'}).getByText('512 × 512',{exact:true}).first().waitFor();
    await rows.filter({hasText:'Signal'}).getByText('1024 × 1024',{exact:true}).first().waitFor();
    assert.doesNotMatch(await panel.innerText(),/加载失败|加载中/);
    console.log('M-01 workbench monitor',await panel.locator('.texture-stats-colors').innerText());
    await shot('retry');
  }
  assert.equal((await (await fetch(route)).json()).revision,revision);
  console.log('PASS M-01 waits for UDIM pages, reuses them and rejects a missing page');
});
