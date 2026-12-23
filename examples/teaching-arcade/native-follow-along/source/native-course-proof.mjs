// Always run on a restored copy. The CLI talks to an opted-in, real workbench
// through the same local transport as a visible desktop session.
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {parseArgs,promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {launchRenderBrowser} from '../render-browser.mjs';
import {createTestRun} from '../tests/test-run-directory.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {validateFlow} from '../public/ui-flow.mjs';
import {compareShot,startMovie} from './ui-artifacts.mjs';

const {values:options}=parseArgs({options:{
  from:{type:'string',default:'../../examples/ui/m01.json'},archive:{type:'string',default:'../../examples/m01/M-01.arcd'},
  out:{type:'string',default:'test-data/ui-report'},baseline:{type:'string'},limit:{type:'string',default:'0.002'},
  gestures:{type:'boolean'},native:{type:'boolean'},teach:{type:'boolean'},video:{type:'boolean'},speed:{type:'string',default:'1'},verify:{type:'boolean'}
}});
const out=path.resolve(options.out),limit=Number(options.limit);
if(!(limit>=0&&limit<=1)||options.baseline&&path.resolve(options.baseline)===out)throw Error('请检查截图目录与差异阈值');
if(options.native&&options.baseline)throw Error('原生回放无需浏览器测试驱动，不提供截图对比');
const script=validateFlow(JSON.parse(await fs.readFile(options.from,'utf8')));
const root=path.resolve(import.meta.dirname,'..');
const cli=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
await using run=await createTestRun('ui-flow-');
await fs.mkdir(out,{recursive:true});
const write=(key,data)=>fs.writeFile(path.join(out,key+'.json'),JSON.stringify(data,null,2));
await write('script',script);
const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const {port}=socket.address();await new Promise(resolve=>socket.close(resolve));
const base='http://127.0.0.1:'+port;
const child=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:root,stdio:['ignore','ignore','pipe'],windowsHide:true,
  env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
let browser,page,id,invite,logs='',movie,report;
const errors=[],shots=[];
child.stderr.on('data',chunk=>logs=(logs+chunk).slice(-8000));
async function readRetry(fn){let error;for(let i=0;i<6;i++)try{return await fn();}catch(e){error=e;await delay(200*(i+1));}throw error;}
const doc=async()=>readRetry(async()=>await (await fetch(base+'/api/projects/'+id)).json());
async function invoke(...args){
  const result=await promisify(execFile)(cli,['ui',...args,'--project',id,'--data-dir',run.path,'--json'],
    {cwd:root,windowsHide:true,maxBuffer:5000000,timeout:620000}).catch(e=>{
      if(e.code===6)return e;
      throw Error(e.stderr||e.message);
    });
  return JSON.parse(result.stdout);
}
async function checkpoint(point){
  const saved=await doc();
  if(saved.revision!==point.revision)throw Error('工作台和工程修订不一致');
  const name=point.name+'.png';
  // Reserve fixed widths for volatile telemetry, keeping surrounding labels,
  // geometry/selection statistics and the save-state indicator in the diff.
  const png=await page.screenshot({path:path.join(out,name),style:
    '#project-last-save{width:64px!important} #paint-tool-tip,#project-last-save,[data-stat="resources"]{visibility:hidden!important} [data-stat="resources"]{width:215px!important}'});
  const item={...point};shots.push(item);
  if(options.baseline){
    const expected=await fs.readFile(path.join(options.baseline,name));
    const {ratio,diff}=await compareShot(page,png,expected);
    item.difference=ratio;
    if(ratio>limit){
      await fs.writeFile(path.join(out,point.name+'-diff.png'),diff);
      throw Error('截图差异 '+ratio+' 超过 '+limit);
    }
  }
}
async function clickControl(button){
  const area=await button.getAttribute('data-area-mode');
  if(!area)return button.click();
  // A workspace switch rebuilds the editors in place. Check the actual
  // selection on this exact button, without waiting for a page navigation.
  await button.click({noWaitAfter:true,timeout:15000});
  await button.and(page.locator('[aria-pressed="true"]')).waitFor({timeout:15000});
}
async function setup(){
  const deadline=Date.now()+30000;
  while(!await fetch(base+'/api/health').then(r=>r.ok,()=>false)){
    if(child.exitCode!==null||Date.now()>deadline)throw Error('服务启动失败 '+logs);
    await delay(100);
  }
  const response=await fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip'},body:await fs.readFile(options.archive)});
  const project=await response.json();
  if(!response.ok||!project.id)throw Error('工程恢复失败 '+(project.error||response.status));
  id=project.id;
  return openWorkbench();
}
async function openWorkbench(){
  browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1600,height:960},deviceScaleFactor:1,reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  // Navigating away from a software-rendered 4K scene can outlast a control interaction.
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')logs=(logs+'\n'+m.text()).slice(-8000);});
  if(!options.native)await page.exposeFunction('arachneTestInput',async({op,token,value,point,scrub})=>{
    if(op==='checkpoint')return checkpoint(point);
    const locator=page.locator('[data-flow-hit="'+token+'"]');
    if(op==='click')await clickControl(locator);
    else if(scrub){
      await locator.press('F2');
      const editor=page.locator('.workspace-range-editor');
      await editor.fill(String(value));await editor.press('Enter');
    }else{
      await locator.fill(String(value));
      if(await locator.count())await locator.blur();
    }
  });
  invite=await invoke('connect');
  if(!invite.passed||invite.project!==id||new URL(invite.url).origin!==base)throw Error('未取得本机协作链接');
  await page.goto(invite.url,{waitUntil:'domcontentloaded'});
  await page.locator('.agent-status[data-state=ready]').waitFor({timeout:30000});
  if(new URL(page.url()).hash||await page.locator('#open-ui-flow,.flow-dock').count())
    throw Error('链接未清理或仍存在用户录制面板');
  const query=await invoke('query','--prefix','workspace.');
  if(query.controls?.length!==4)throw Error('工作区控件未就绪');
  if(options.verify&&query.workspace==='modeling'&&await page.locator('.editor-viewport:visible').count())
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:30000});
  return query.revision;
}
async function disconnect(){
  if(!(await invoke('disconnect')).disconnected)throw Error('未断开协作');
  await page.locator('.agent-status').waitFor({state:'detached'});
  if(!options.verify)return;
  const key=new URL(invite.url).hash.slice('#agent='.length);
  const reuse=await fetch(base+'/api/projects/'+id+'/ui/connect?ticket='+key);
  await reuse.body.cancel();
  if(reuse.status!==403)throw Error('已用链接未失效');
}
async function verify(){
  const assert=(await import('node:assert/strict')).default;
  const recorded=path.join(out,'recorded.json');
  await invoke('record');
  await clickControl(page.locator('[data-area-mode=material]'));
  await page.locator('[data-flow="texture.diameter"]').waitFor({state:'attached'});
  const input=page.locator('[data-flow="texture.diameter"]');
  if(!await input.isVisible())await page.locator('[data-flow="texture.expand"]').click();
  await input.fill('37');await input.blur();
  const result=await invoke('stop','--output',recorded);
  assert.ok(result.steps>=3);
  await input.fill('18');await input.blur();
  await clickControl(page.locator('[data-area-mode=modeling]'));
  const rejected=await invoke('run','--from',recorded,'--if-revision','9999999');
  assert.equal(rejected.passed,false);
  const replay=await invoke('run','--from',recorded);
  assert.ok(replay.passed,replay.error);
  assert.equal(await input.inputValue(),'37');
  const probe=path.join(out,'probe.json');
  await fs.writeFile(probe,JSON.stringify({version:1,steps:[{op:'checkpoint',name:'recovery'},
    {op:'assert',target:'texture.diameter',path:'value',equals:38}]}));
  const failure=await invoke('run','--from',probe);
  assert.equal(failure.passed,false);assert.equal(failure.step,2);assert.equal(failure.observed,37);
  await input.fill('38');await input.blur();
  const resumed=await invoke('resume');assert.equal(resumed.passed,true);assert.equal(resumed.trace.length,1);
  await fs.writeFile(probe,JSON.stringify({version:1,steps:[{op:'pause',ms:30000},
    {op:'set',target:'texture.diameter',value:99}]}));
  const playing=invoke('run','--from',probe);
  await page.locator('.agent-status[data-state=playing]').waitFor();
  const cancelled=await invoke('cancel');assert.ok(cancelled.requested);
  assert.equal((await playing).passed,false);
  assert.equal(await input.inputValue(),'38');
  console.log('录制、修订保护、回放、断言失败、恢复和取消通过');
}
try{
  const revision=await setup();
  // Exercise every native key sequence in a real workbench. Persist actual
  // snapshots after each accepted mutation; never manufacture intermediate mesh.
  if(process.env.ARCADE_COURSE){
    const assert=(await import('node:assert/strict')).default;
    const {createHash}=await import('node:crypto');
    const course=JSON.parse(await fs.readFile(process.env.ARCADE_COURSE,'utf8'));
    const steps=course.steps;assert(steps.length>0);
    await clickControl(page.locator('[data-area-mode=modeling]'));
    const canvas=page.locator('.editor-viewport[data-state=ready]:visible').first().locator('canvas').first(),rows=page.locator('[data-scene-object-id]');
    await canvas.waitFor({timeout:30000});await rows.first().waitFor({timeout:30000});
    const before=await doc();let after=before;const record=path.join(out,'recorded.json');await invoke('record');
    const receipts=[];let activeId=null;
    async function snapshot(i){
      const glb=await readRetry(()=>fetch(base+'/api/projects/'+id+'/paint/model-glb',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:after.revision})}));
      if(!glb.ok)throw Error(await glb.text());const bytes=Buffer.from(await glb.arrayBuffer()),file=String(i).padStart(3,'0')+'.glb';
      await fs.writeFile(path.join(out,file),bytes);return {file,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
    async function choose(id){
      const row=page.locator('[data-scene-object-id="'+id+'"]');
      await row.waitFor({timeout:30000});await row.locator('.editor-layer-name').click();await canvas.focus();const box=await canvas.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    }
    const initial=await snapshot(0);
    for(const [i,step] of steps.entries()){
      if(step.select!==undefined){await choose(step.select);activeId=step.select;}
      const sourceId=activeId,oldIds=await rows.evaluateAll(ns=>ns.map(n=>Number(n.dataset.sceneObjectId)));
      const rev=after.revision,n=await rows.count();
      await canvas.waitFor({timeout:30000});await canvas.focus();
      for(const k of step.keys){await page.keyboard.press(k);await delay(90);}
      const deadline=Date.now()+30000;do{after=await doc();if(after.revision>rev)break;await delay(125);}while(Date.now()<deadline);
      assert.equal(after.revision,rev+1,'native mutation failed at '+i+' '+step.keys.join(' '));
      await canvas.waitFor({timeout:30000});
      if(step.keys[0].toLowerCase()==='shift+d'){
        await page.waitForFunction(({n})=>document.querySelectorAll('[data-scene-object-id]').length===n+1,{n},{timeout:20000});
        const added=(await rows.evaluateAll(ns=>ns.map(n=>Number(n.dataset.sceneObjectId)))).filter(id=>!oldIds.includes(id));assert.equal(added.length,1);activeId=added[0];
      }
      const evidence=await snapshot(i+1);
      receipts.push({title:step.title,select:step.select??null,keys:step.keys,sourceId,activeId,before:rev,after:after.revision,objectCount:await rows.count(),...evidence});
      console.log('native accepted',i+1,'/',steps.length,step.keys.join(' '));
      await write('course-proof',{title:course.title,initial,before:before.revision,after:after.revision,receipts});
      if(step.keys[0].toLowerCase()==='shift+d'){await canvas.focus();const box=await canvas.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);}
    }
    const stopped=await invoke('stop','--output',record),recorded=JSON.parse(await fs.readFile(record,'utf8'));
    await fs.copyFile(path.join(out,receipts.at(-1).file),path.join(out,'final.glb'));
    // Save the original editable workbench project, not a reconstruction from GLB.
    const save=await promisify(execFile)(cli,['project','save','--project',id,'--output',path.join(out,'final.arcd'),'--data-dir',run.path,'--json'],{cwd:root,timeout:120000,maxBuffer:5000000});
    await write('save-proof',JSON.parse(save.stdout));
    await write('course-proof',{title:course.title,initial,before:before.revision,after:after.revision,stopped,recordedSteps:recorded.steps.length,receipts});
    await disconnect();report={passed:true,initial:{revision:before.revision},final:{revision:after.revision},trace:receipts,checkpoints:[]};
  }else{
  if(options.video)movie=await startMovie(page,path.join(out,'lesson.webm'));
  report=await invoke('run','--from',path.resolve(options.from),'--if-revision',String(revision),
    ...(options.teach||options.video?['--teach','--speed',options.speed]:[]));
  if(movie){await movie();movie=null;}
  if(!report.passed)throw Error('第 '+report.step+' 步 '+report.error);
  if((await doc()).revision!==report.final.revision)throw Error('工程回读失败');
  if(options.verify){
    await verify();
    // Reopen the same saved revision in a clean software renderer. A split
    // shouldn't inherit outstanding GPU work from the recording and replay.
    await disconnect();
    await browser.close();
    page=null;
    if(await openWorkbench()!==report.final.revision)throw Error('重开后的工程修订不一致');
    console.log('已在新的工作台重开同一工程，修订',report.final.revision);
    await (await import('../tests/viewport-cli-integration.mjs')).verifyViewport({page,invoke,doc,folder:run.path,out});
  }
  if(options.gestures)report.gestures=await (await import('../tests/ui-gesture-integration.mjs')).verifyGestures({page,invoke,doc,out});
  await disconnect();
  if(options.verify){
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode="material"]:enabled').waitFor({timeout:30000});
    if(await page.locator('.agent-status,#open-ui-flow,.flow-dock').count())throw Error('普通页面不应接入协作');
  }
  const final=await doc();const glb=await fetch(base+'/api/projects/'+id+'/paint/model-glb',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:final.revision})});if(!glb.ok)throw Error(await glb.text());await fs.writeFile(path.join(out,'final.glb'),Buffer.from(await glb.arrayBuffer()));
  }
  if(errors.length)throw Error(errors.join(' · '));
  console.log('通过',report.trace.length,'步',report.checkpoints.length,'个检查点',out);
}catch(e){
  process.exitCode=1;
  report={...report,passed:false,reason:e.message,logs};
  console.error(e.stack?.slice(0,850),errors,logs.slice(-600));
  if(page){
    await page.screenshot({path:path.join(out,'failure.png'),timeout:4000}).catch(()=>{});
    await fs.writeFile(path.join(out,'failure.txt'),await page.locator('body').ariaSnapshot({timeout:4000}).catch(()=>''));
    await write('failure-project',await doc().catch(()=>null));
  }
}finally{
  child.kill();
  await browser?.close();
  if(child.exitCode===null&&child.signalCode===null)await once(child,'exit');
  await write('report',{...report,shots,errors});
}
