// Real workbench, native import, browser, Python and Camo 0.6. No game assets.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

const {ARACHNE_CAMO_PYTHON:python,ARACHNE_CAMO_CLI:cli,ARACHNE_BROWSER:executablePath}=process.env;
assert.ok(python&&cli,'Set ARACHNE_CAMO_PYTHON and ARACHNE_CAMO_CLI to absolute paths');
const root=path.resolve(import.meta.dirname,'..'),example=path.resolve(root,'../../examples/camo-translator');
await using run=await createTestRun('camo-live-');
const workspace=path.join(run.path,'swatches'),data=path.join(run.path,'workbench');
const settings=path.join(workspace,'demo.json');
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address(),origin='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const py=async(...args)=>(await promisify(execFile)(python,['-X','utf8',...args],
  {cwd:example,windowsHide:true,timeout:90000})).stdout;
await py('example.py',workspace);
// Make the synthetic swatch eligible for the CLI's optional decal mask.
const projectPath=path.join(workspace,'projects/Swatches/project.json');
const project=JSON.parse(await fs.readFile(projectPath,'utf8'));
project.skin.slots.Swatch.overlay=project.skin.candidates[0].overlay=true;
await fs.writeFile(projectPath,JSON.stringify(project));
await fs.writeFile(settings,JSON.stringify({workspace,cli,arachne_port:port}));
const registration=new URL('../../../examples/camo-translator/plugin/register.mjs',import.meta.url);
const server=spawn(process.execPath,['--import',registration.href,'server.mjs','--port',String(port)],{cwd:root,windowsHide:true,
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_CAMO_SETTINGS:settings,
    ARACHNE_SERVICE_STDIN:'1',ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
const stopped=once(server,'exit');
let browser,page;
try{
  for(let i=0;i<200;i++){
    if(await fetch(origin+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<199&&server.exitCode===null,'Workbench failed to start');
    await delay(100);
  }
  const headers={Origin:origin,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(origin+url,{method:'POST',headers,body:JSON.stringify(body)});
  const denied=await fetch(origin+'/api/plugins/camo/list',{method:'POST',headers:{...headers,Origin:'https://example.org'},body:'{}'});
  assert.equal(denied.status,403);
  const imported=JSON.parse(await py('bridge.py','--settings',settings,'import','Swatches'));
  assert.equal(imported.material,'Swatch');
  const route='/api/projects/'+imported.id;
  const tiles=[1001,1002].map((number,i)=>({number,color:i?'#0d9488':'#ef4444',
    maps:{metallic:{color:'#141414'},roughness:{color:'#727272'},normal:{color:'#8040ed'}}}));
  const edit=await post(route+'/paint/commands',{revision:imported.revision,
    operations:[{op:'textureLayout',layout:{Swatch:{size:512,tiles}}}]});
  assert.ok(edit.ok,JSON.stringify(await edit.json()).slice(0,300));
  const stale=await post('/api/plugins/camo/export',{source:imported.id,revision:imported.revision});
  assert.equal(stale.status,409);
  browser=await chromium.launch({executablePath,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1600,height:1000}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(30000);
  await page.goto(imported.url);
  await page.locator('#open-texture-sets').waitFor({state:'attached'});
  const expand=page.locator('[data-flow="texture.expand"]:visible').first();
  if(!await expand.count()){
    await page.getByText('窗口',{exact:true}).first().click();
    await page.locator('#open-texture-sets').click();
  }
  await expand.click();
  await page.getByRole('button',{name:'Camo Translator',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Camo Translator'}),status=dialog.getByRole('status');
  await dialog.locator('[data-project]').selectOption('Swatches');
  await dialog.locator('[data-rows] select').first().waitFor();
  const adjustment=dialog.locator('[data-adjustment]'),decals=dialog.locator('[data-decals]');
  assert.ok(await adjustment.isVisible()&&await decals.isVisible(),'缺少色彩补偿或去除贴纸');
  assert.equal(await adjustment.inputValue(),'');
  assert.equal(await decals.isChecked(),false);
  assert.equal(await dialog.locator('[data-legacy-scale]').isVisible(),false);
  const importedAgain=page.waitForResponse(r=>r.url().endsWith('/api/plugins/camo/import'));
  await dialog.locator('[data-import]').click();
  const fresh=await (await importedAgain).json();
  assert.equal(fresh.model,'Painter.obj');
  assert.notEqual(fresh.id,imported.id);
  await status.locator('a').waitFor();
  assert.equal(await status.locator('a').getAttribute('href'),'/paint.html?project='+fresh.id);
  await dialog.locator('[data-full]').check();
  await dialog.locator('[data-size]').selectOption('512');
  await dialog.locator('[data-check]').click();
  await dialog.locator('[data-publish]').waitFor();
  assert.match(await status.textContent(),/已发送 8 张 PNG/);
  const exe=path.join(root,process.platform==='win32'?'arachne.exe':'arachne');
  const direct=async(cmd,args)=>{
    const file=path.join(workspace,'cli-args.json');
    await fs.writeFile(file,JSON.stringify(args));
    const r=await promisify(execFile)(exe,['--data-dir',data,'--json','--project',imported.id,
      'plugin','run','camo.'+cmd,'--from',file],{windowsHide:true,encoding:'utf8',timeout:150000});
    return JSON.parse(r.stdout).data;
  };
  assert.ok((await direct('textures',{})).slots.length);
  const checked=await direct('check',{project:'Swatches',selection:['Swatch'],full:true,normal:'flip-green',shared:false});
  assert.ok(checked.check_id&&checked.package);
  console.log('PASS optional Camo AEP handoff',checked.package);
  const result=page.waitForResponse(r=>r.url().endsWith('/api/plugins/camo/export'));
  await dialog.locator('[data-publish]').click();
  const receipt=await (await result).json();
  assert.ok(receipt.skin,JSON.stringify(receipt));
  await status.filter({hasText:'已生成'}).waitFor();
  assert.deepEqual(receipt.files,['swatch_c.dds','swatch_demo.blk','swatch_n.dds']);
  const pixels=await py('-c','from PIL import Image; import sys,json; im=Image.open(sys.argv[1]); print(json.dumps([im.getpixel((x,256))[:3] for x in (128,384)]))',
    path.join(receipt.skin,'swatch_c.dds'));
  assert.deepEqual(JSON.parse(pixels),[[239,68,68],[13,148,136]]);
  assert.equal(receipt.color_adjustment,null);
  assert.equal(receipt.remove_vehicle_decals,false);
  await adjustment.selectOption('full-v2');
  await decals.check();
  await dialog.locator('[data-check]').click();
  await dialog.locator('[data-publish]').waitFor();
  const changed=page.waitForResponse(r=>r.url().endsWith('/api/plugins/camo/export'));
  await dialog.locator('[data-publish]').click();
  const custom=await (await changed).json();
  assert.ok(custom.skin,JSON.stringify(custom));
  const report=JSON.parse(await fs.readFile(path.join(custom.skin,'export-report.json'),'utf8'));
  assert.equal(report.color_adjustment,'full-v2');
  assert.equal(report.remove_vehicle_decals,true);
  assert.deepEqual(errors,[]);
  const plugin=(await fetch(origin+'/api/plugins').then(r=>r.json())).plugins.find(p=>p.id==='camo');
  assert.equal((await post('/api/plugins/camo/disable',{hash:plugin.hash})).status,200);
  await assert.rejects(direct('textures',{}));
  console.log('PASS',receipt.files,JSON.parse(pixels));
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(-900));
  throw error;
}finally{
  await browser?.close();
  server.stdin.end();
  await stopped;
}
