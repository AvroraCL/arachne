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
const doc=async()=>{let failure;for(let i=0;i<8;i++){try{const r=await fetch(base+'/api/projects/'+id);if(r.ok)return await r.json();failure=Error('GET project '+r.status);}catch(e){failure=e;}await delay(250);}throw failure;};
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
  const response=await fetch(base+'/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workflowType:'pbr_paint',projectTemplate:'modeling',name:'Isolated UI model proof'})});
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
  console.log('blank project',revision,id);
  const waitRevision=async old=>{const deadline=Date.now()+60000;let saved;do{saved=await doc();if(saved.revision>old){if(saved.revision!==old+1)throw Error('unexpected revision '+saved.revision);return saved.revision;}await delay(150);}while(Date.now()<deadline);throw Error('revision did not advance '+old);};
  const saveGlb=async filename=>{const saved=await doc();const response=await fetch(base+'/api/projects/'+id+'/paint/model-glb',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:saved.revision})});if(!response.ok)throw Error('GLB save '+await response.text());await fs.writeFile(path.join(out,filename),Buffer.from(await response.arrayBuffer()));};
  let rev=revision;
  await clickControl(page.locator('[data-area-mode=modeling]'));
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:60000});
  await invoke('record');
  const canvas=page.locator('.editor-viewport[data-state=ready]:visible').first().locator('canvas').first();
  await canvas.focus();
  const rect=await canvas.boundingBox();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.keyboard.press('Shift+a');
  await page.locator('[data-flow="viewport.add.mesh"]:visible').waitFor({timeout:10000});
  await page.locator('[data-flow="viewport.add.mesh"]:visible').click();
  await page.locator('[data-flow="viewport.add.mesh.cube"]:visible').click();
  rev=await waitRevision(rev);console.log('created cube revision',rev);
  await page.locator('[data-scene-object-id="0"]').first().waitFor({timeout:60000});
  await page.locator('[data-scene-object-id="0"] .editor-layer-name').first().click();
  const handle=page.locator('.editor-area[data-editor=viewport] .model-sidebar-handle:visible');
  if(await handle.count())await handle.click();
  const field=axis=>page.locator('[data-flow="viewport.item.0.'+axis+'"]:visible');
  const tab=page.locator('[data-flow="viewport.sidebar.item"]:visible');
  const item=page.locator('[data-flow="viewport.sidebar.transform"]:visible');
  if(!await item.count())await tab.click();
  if(!await field('dimensions.x').count())await item.click();
  for(const [axis,v] of [['dimensions.x',.5],['dimensions.y',.5],['dimensions.z',.5],['position.z',.25]]){
    const f=field(axis);await f.waitFor({timeout:30000});
    const old=await f.inputValue();if(Number(old)===v)continue;
    await f.press('F2');const editor=page.locator('.workspace-range-editor');
    await editor.fill(String(v));await editor.press('Enter');
    rev=await waitRevision(rev);console.log('field',axis,v,rev);
  }
  const record=path.join(out,'recorded.json'),stopped=await invoke('stop','--output',record);
  await write('record-receipt',stopped);console.log('recorded',stopped);
  await saveGlb('recorded-final.glb');
  const recorded=JSON.parse(await fs.readFile(record,'utf8'));
  if(!recorded.steps.some(s=>s.target==='viewport.add.mesh.cube'&&s.writes===1))throw Error('creation missing from record');
  for(const axis of ['dimensions.x','dimensions.y','dimensions.z','position.z'])if(!recorded.steps.some(s=>s.target==='viewport.item.0.'+axis&&s.writes===1))throw Error('field missing '+axis);
  await disconnect();await browser.close();browser=null;page=null;
  const replayRev=await setup();
  report=await invoke('run','--from',record,'--if-revision',String(replayRev));
  await write('replay-receipt',report);
  if(!report.passed)throw Error('replay failed '+JSON.stringify(report));
  await saveGlb('replay-final.glb');
  await disconnect();console.log('actual native model proof done',report.final);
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
