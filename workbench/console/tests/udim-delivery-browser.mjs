// Via m01-udim-pack.mjs --workbench. Compare native, CLI and persistent job receipts.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import net from 'node:net';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {arachneCliPath} from '../paint-tools.mjs';
import {createHash} from 'node:crypto';
import {commit,read} from '../store.mjs';
import {importModelProject} from '../model-registration.mjs';

export async function verifyAtlasReceipt(store,input,layout,expected){
  const {id}=await importModelProject(input,await mkdtemp(store+'/tiles-'),'glb',{name:'M-01 UDIM',preserveTextures:true});
  for(const entry of Object.values(layout))entry.size=4096;
  commit(id,read(id).revision,d=>{d.paint.textureLayout=layout;return d;},'设置瓦片');
  const revision=read(id).revision;
  const socket=net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address(),base='http://127.0.0.1:'+port;
  await new Promise(resolve=>socket.close(resolve));
  const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
    stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
      ARACHNE_DATA_DIR:store,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
  });
  const stopped=once(server,'close');
  let browser;
  try{
    for(let i=0;i<200;i++){
      if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
      await delay(100);
    }
    const out=path.join(store,'via-cli.glb');
    const {stdout}=await promisify(execFile)(arachneCliPath(),
      ['export','glb','--project',id,'--size','4096','--output',out,'--data-dir',store,'--json']);
    const receipt=JSON.parse(stdout);
    assert.equal(receipt.sha256,createHash('sha256').update(await readFile(out)).digest('hex'));
    assert.deepEqual(receipt.udimAtlases,expected);
    console.log('PASS native CLI',receipt.udimAtlases);
    browser=await chromium.launch({headless:true,executablePath:process.env.ARACHNE_BROWSER,
      args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1400,height:920}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/paint.html?project='+id,{waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
    await page.getByText('文件',{exact:true}).first().click();
    await page.locator('#open-delivery').click();
    assert.ok(await page.locator('#delivery-atlas-hint').isVisible());
    const details=page.locator('#downloads .delivery-atlases').first();
    await details.locator('summary').click({timeout:10000});
    const text=await details.innerText();
    for(const value of ['Porcelain','4095 × 4095','3 列 3 行','每块 1365 px'])assert.ok(text.includes(value),text);
    const dialog=page.locator('#delivery-dialog');
    if(process.env.ARACHNE_ATLAS_CAPTURE)await dialog.screenshot({path:process.env.ARACHNE_ATLAS_CAPTURE});
    for(const width of [920,490,360]){
      await page.setViewportSize({width,height:820});
      assert.ok(await details.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    }
    assert.deepEqual(errors,[]);
    assert.equal(read(id).revision,revision);
    console.log('PASS delivery dialog, compact and narrow layouts, revision unchanged');
  }finally{
    await browser?.close();
    server.stdin.end();
    await stopped;
  }
}
