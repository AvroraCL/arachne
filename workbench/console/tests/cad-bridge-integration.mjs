// Run from workbench/console with an OCP-equipped ARACHNE_PLUGIN_PYTHON.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {arachneCliPath} from '../paint-tools.mjs';
import os from 'node:os';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cad-bridge-'));
const root=path.resolve('../../examples/plugins/cad-bridge');
const exec=promisify(execFile);
const bin=arachneCliPath();
const data=path.join(dir,'data');
const cli=async(...args)=>JSON.parse((await exec(bin,[...args,'--data-dir',data,'--json'],{cwd:dir,timeout:180000})).stdout);
const json=(file,v)=>fs.writeFile(path.join(dir,file),JSON.stringify(v));
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port,base='http://127.0.0.1:'+port;
await new Promise(r=>probe.close(r));
let server;
async function create(name,parts){
  const file=name+'.json';
  await cli('project','create','--file',file,'--name',name);
  await json('parts.json',parts);
  await cli('part','add','--file',file,'--from','parts.json');
  await cli('project','save','--file',file,'--output',name+'.arcd');
}
const plugin=(...args)=>cli('plugin',...args);
const run=(id,command,...args)=>plugin('run','cad-bridge.'+command,'--project',id,...args);
async function ui(input){
  const r=await fetch(base+'/api/extensions',{method:'POST',headers:{Origin:base,'X-Arachne-Panel':'extensions','Content-Type':'application/json'},body:JSON.stringify(input)});
  const res=await r.json();if(!r.ok)throw Error(res.error);return res;
}
try{
  console.log(dir);
  await fs.mkdir(data);
  await create('original',[{name:'Washer',shape:'ring',size:[.030,.004,.030],radius:.005,
    rotation:[23,37,69],position:[.023,.034,-.018]}]);
  const original=await fs.readFile(path.join(dir,'original.arcd'));
  const resize=await cli('part','resize','--archive','original.arcd','--name','Washer','--radius','0.006','--output','adjusted.arcd');
  assert.equal(resize.before.id,resize.after.id);
  assert.equal(resize.before.radius,.005);assert.equal(resize.after.radius,.006);
  assert.deepEqual(original,await fs.readFile(path.join(dir,'original.arcd')));
  await create('assembly',[
    {name:'Housing',shape:'cube',size:[.05,.02,.05],bevel:.002},
    {name:'Bore',shape:'cylinder',size:[.012,.04,.012]},
    {name:'Dial',shape:'cylinder',position:[.07,0,0],size:[.02,.01,.02],bevel:.001}]);
  await create('UV-Cylinder',[{name:'Sleeve',shape:'cylinder',size:[.04,.01,.04]}]);
  const collectionOps=['difference','union','intersection'];
  for(const type of collectionOps)await create('Collection-'+type,[
    {name:'Base',shape:'cube',size:[.02,.02,.02]},
    {name:'ToolA',shape:'cube',position:[-.015,0,0],size:[.02,.02,.02]},
    {name:'ToolB',shape:'cube',position:[.015,0,0],size:[.02,.02,.02]}]);
  server=spawn(process.execPath,['server.mjs','--port',String(port)],{stdio:['pipe','inherit','inherit'],env:{...process.env,
    ...(process.env.CAD_MANAGED_TEST?{HOME:process.env.CAD_MANAGED_TEST,ARACHNE_PLUGIN_PYTHON:''}:{}),
    ARACHNE_SERVICE_STDIN:'1',ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:data}});
  for(let i=0;i<180;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<179&&server.exitCode===null,'service failed');await delay(120);
  }
  const {project}=await cli('project','open','adjusted.arcd');
  const id='cad-bridge',file=id+'.arcplugin';
  await plugin('pack',root,'--output',path.join(dir,file));
  await plugin('install',path.join(dir,file));
  const {pending}=await ui({action:'inspect',id});
  await ui({action:'approve',id,token:pending.token,trust:pending.digest});
  const check=await run(project,'check');
  console.log('check',check.data);
  assert.equal(check.data.parts[0].bore,12);
  await json('iges.json',{format:'IGES'});
  assert.ok(!(await run(project,'export','--preview')).artifact);
  for(const ext of ['step','iges']){
    const r=await run(project,'export','--output','Washer.'+ext,...(ext==='iges'?['--from','iges.json']:[]));
    assert.equal(r.data.solidCount,1);assert.equal(r.committed,false);
    assert.equal(r.artifact.bytes,(await fs.stat(path.join(dir,'Washer.'+ext))).size);
    console.log('Exported',r.artifact);
  }
  await assert.rejects(run(project,'export','--output','Washer.step'));
  await cli('export','glb','--project',project,'--size','512','--output','Washer.glb');
  console.log('GLB complete');
  const assembly=(await cli('project','open','assembly.arcd')).project;
  async function apply(operation,target=assembly){
    const {revision}=await cli('project','history','--project',target);
    await json('edit.json',{revision,operation});
    await cli('mesh','--project',target,'--request','edit.json');
  }
  await apply({type:'difference',node:0,primitive:0,cutter:1});
  const result=await run(assembly,'export','--output','Assembly.step');
  assert.equal(result.data.partCount,2);
  console.log('Assembly',result.data);
  await apply({type:'subdivide',node:2,primitive:0,count:1});
  const stale=await run(assembly,'check');
  assert.equal(stale.data.issues[0].name,'Dial');
  await assert.rejects(run(assembly,'export','--output','Invalid.step'));
  await assert.rejects(fs.stat(path.join(dir,'Invalid.step')));
  await json('skip.json',{skip:true});
  const partial=await run(assembly,'export','--from','skip.json','--output','Partial.step');
  assert.equal(partial.data.partCount,1);
  console.log('Skip',partial.data);
  await apply({type:'addPrimitive',shape:'cylinder',scale:.01,position:[.2,.3,.4]});
  const added=(await run(assembly,'check')).data;
  assert.equal(added.partCount,2);
  assert.deepEqual(added.parts[1].size,[16,20,16]);
  const edited=(await cli('project','open','original.arcd')).project;
  assert.equal((await run(edited,'check')).data.parts[0].bore,10);
  await apply({type:'subdivide',node:0,primitive:0,count:1},edited);
  const changed=(await run(edited,'check')).data;
  assert.equal(changed.partCount,0);
  assert.equal(changed.issues[0].name,'Washer');
  await assert.rejects(run(edited,'export','--output','Stale.step'));
  const sleeve=(await cli('project','open','UV-Cylinder.arcd')).project;
  await apply({type:'uvAtlas',method:'unwrap',material:'Default',angle:1,margin:4,rotate:true},sleeve);
  const unwrapped=(await run(sleeve,'check')).data;
  assert.deepEqual(unwrapped.issues,[]);
  assert.deepEqual(unwrapped.parts[0].size,[40,10,40]);
  await run(sleeve,'export','--output','Sleeve.step');
  for(const type of collectionOps){
    const stem='Collection-'+type;
    const target=(await cli('project','open',stem+'.arcd')).project;
    await apply({type,node:0,primitive:0,cutter:1,cutters:[1,2]},target);
    const preview=(await run(target,'check')).data;
    assert.deepEqual(preview.issues,[]);
    assert.deepEqual(preview.parts.map(p=>p.name),['Base']);
    for(const ext of ['step','iges']){
      const result=await run(target,'export','--output',stem+'.'+ext,...(ext==='iges'?['--from','iges.json']:[]));
      assert.equal(result.data.partCount,1);
      assert.equal(result.data.solidCount,type==='intersection'?2:1);
    }
  }
  const verification=await exec(process.env.ARACHNE_PLUGIN_PYTHON??'python3',['-I','tests/cad-bridge-verify.py',dir]);
  console.log(verification.stdout);
  if(process.env.CAD_BROWSER==='1'){
    const {chromium}=await import('playwright-core');
    const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    try{
      const page=await browser.newPage({viewport:{width:1440,height:900}});
      page.setDefaultTimeout(20000);
      page.on('dialog',d=>d.accept());
      page.on('pageerror',e=>console.error(e.message));
      async function open(id){
        await page.goto(base+'/paint.html?project='+id);
        await page.locator('#open-settings:enabled').waitFor();
        if(await page.locator('#welcome-card:visible').count())await page.keyboard.press('Escape');
        const viewport=page.locator('.editor-area[data-editor=viewport]:visible').first();
        const tab=viewport.locator('[data-plugin-tab="aep.cad-bridge"]:visible').first();
        const handle=viewport.locator('.model-sidebar-handle:visible');
        await tab.or(handle).first().waitFor();
        if(!await tab.isVisible())await handle.click();
        await tab.click();
        return page.locator('.extension-dialog');
      }
      try{
        const form=await open(project);
        await form.getByRole('combobox',{name:'插件命令'}).selectOption('export');
        const [download]=await Promise.all([page.waitForEvent('download'),form.locator('.extension-run:visible').click()]);
        await download.saveAs(path.join(dir,'Desktop.step'));
        assert.match(await fs.readFile(path.join(dir,'Desktop.step'),'utf8'),/MANIFOLD_SOLID_BREP/);
        await form.screenshot({path:path.join(dir,'export.png')});
        const check=await open(edited);
        await check.locator('.extension-run:visible').click();
        await check.getByText(/Washer.*subdivide/).first().waitFor();
        await check.screenshot({path:path.join(dir,'preflight.png')});
        console.log('UI export and preflight passed');
      }catch(e){await page.screenshot({path:path.join(dir,'failed.png')});throw e;}
    }finally{await browser.close();}
  }
}finally{
  if(server&&server.exitCode===null){const closed=once(server,'close');server.stdin.end();await closed;}
  if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')await fs.rm(dir,{recursive:true,force:true});
}
