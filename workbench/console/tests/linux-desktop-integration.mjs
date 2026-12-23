// Run the installed or extracted desktop and CLI as an ordinary user with an isolated XDG profile.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium,_electron as electron} from 'playwright-core';
import {APP_VERSION} from '../public/app-version.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {verifyRenderSandbox} from './render-browser-integration.mjs';

const exec=promisify(execFile);
const portable=process.argv[2]==='--portable';
const sample=path.resolve(import.meta.dirname,'../../../examples/poster/vase.arcd');
await using run=await createTestRun('Linux 桌面-');

assert.notEqual(process.getuid(),0,'Run the Linux desktop tests as a regular user');
const executablePath=path.resolve(portable?process.argv[3]:process.argv[2]||'/usr/bin/arachne-desktop');
const cli=path.join(path.dirname(executablePath),'arachne');
const bundle=path.dirname(await fs.realpath(executablePath));
await verifyRenderSandbox(path.join(bundle,'resources/runtime/browser/chrome-headless-shell'));
const profile=path.join(run.path,'arachne');
const env={...process.env,XDG_DATA_HOME:run.path,XDG_CONFIG_HOME:path.join(run.path,'config'),
  XDG_CACHE_HOME:path.join(run.path,'cache'),PATH:'/usr/bin:/bin'};
for(const key of ['ARACHNE_USER_DATA_DIR','ARACHNE_DATA_DIR','ARACHNE_BROWSER','ARACHNE_PAINT_KERNEL',
  'ARACHNE_NODE','ELECTRON_RUN_AS_NODE'])delete env[key];
const invoke=async(...args)=>JSON.parse((await exec(cli,[...args,'--json'],{env,timeout:180000})).stdout);
const hash=data=>createHash('sha256').update(data).digest('hex');
const {stdout}=await exec(cli,['--version'],{env,timeout:30000});
assert.equal(stdout.trim(),'arachne '+APP_VERSION);
console.log('PASS CLI version',stdout.trim());
const args=['--use-angle=swiftshader','--enable-unsafe-swiftshader',sample];
const mode=portable?(await exec(executablePath,['--print-launch-mode'],{env})).stdout.trim():'electron';
const native=mode==='electron';
console.log('Linux desktop host:',mode);
let desktop,child,closed,browser,session;
try{
  let page,renderer;
  if(native){
    desktop=await electron.launch({executablePath,env,timeout:45000,args});
    page=await desktop.firstWindow();
    await page.waitForURL(/127\.0\.0\.1:\d+\/paint\.html\?project=/);
    assert.equal(await desktop.evaluate(({app})=>app.getPath('userData')),path.join(profile,'desktop'));
    const state=await desktop.evaluate(({app,BrowserWindow})=>({
      executable:app.getPath('exe'),
      disabled:['no-sandbox','disable-setuid-sandbox','disable-seccomp-filter-sandbox'].filter(flag=>app.commandLine.hasSwitch(flag)),
      renderer:BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/paint.html?project=')).webContents.getOSProcessId()
    }));
    if(portable)assert.equal(state.executable,executablePath+'.bin');
    assert.deepEqual(state.disabled,[]);
    renderer=state.renderer;
  }else{
    // Run the actual launcher under the machine's normal policy, then attach to its window.
    assert.match(mode,/^\/usr\/bin\/(google-chrome(-stable)?|chromium(-browser)?)$/);
    child=spawn(executablePath,['--remote-debugging-port=0',...args],{env,stdio:'inherit'});
    closed=once(child,'close');
    const portFile=path.join(profile,'chromium-profile','DevToolsActivePort');
    let port;
    for(let i=0;i<450&&!port;i++){
      assert.equal(child.exitCode,null,'System browser closed during startup');
      port=parseInt(await fs.readFile(portFile,'utf8').catch(()=>''),10);
      if(!port)await delay(100);
    }
    assert.ok(port,'Missing browser debugging port');
    browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
    const context=browser.contexts()[0];
    page=context.pages()[0]??await context.waitForEvent('page');
    await page.waitForURL(/127\.0\.0\.1:\d+\/paint\.html\?project=/);
    session=await browser.newBrowserCDPSession();
    const {processInfo}=await session.send('SystemInfo.getProcessInfo');
    renderer=processInfo.find(p=>p.type==='renderer')?.id;
    const browserPid=processInfo.find(p=>p.type==='browser')?.id;
    assert.ok(browserPid);
    const argv=await fs.readFile('/proc/'+browserPid+'/cmdline','utf8');
    assert.doesNotMatch(argv,/--(no-sandbox|disable-setuid-sandbox|disable-seccomp-filter-sandbox)/);
    assert.ok(argv.includes('--app='+page.url()));
  }
  assert.ok(renderer);
  const status=await fs.readFile('/proc/'+renderer+'/status','utf8');
  assert.match(status,/^Seccomp:\s+2$/m,'Expected a filtered renderer');
  assert.match(status,/^NoNewPrivs:\s+1$/m,'Expected an unprivileged renderer');
  console.log('PASS sandboxed renderer, seccomp and no-new-privileges');
  const id=new URL(page.url()).searchParams.get('project');
  const health=await page.evaluate(async()=> (await fetch('/api/health')).json());
  assert.equal(health.version,APP_VERSION);
  assert.equal(health.nativeRuntime.version,APP_VERSION);
  console.log('PASS desktop service and Rust version',APP_VERSION);
  const catalog=await invoke('project','list');
  assert.equal(catalog.dataDir,path.join(profile,'data'));
  assert.equal(catalog.projects.find(p=>p.id===id)?.name,'釉彩 青花瓷瓶');
  const setup=page.locator('dialog.extension-dialog').getByRole('button',{name:/进入工作台|Continue/});
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  await setup.or(viewport).first().waitFor();
  if(await setup.isVisible())await setup.click();
  await viewport.waitFor();
  assert.equal(await page.evaluate(()=>typeof window.arachneDesktop?.choosePath),native?'function':'undefined');
  console.log('PASS .arcd, viewport and CLI use the same XDG profile');
  if(process.env.ARACHNE_DESKTOP_SCREENSHOTS)
    await page.screenshot({path:path.join(process.env.ARACHNE_DESKTOP_SCREENSHOTS,portable?'linux-portable.png':'linux-desktop.png')});
  const png=path.join(run.path,'瓷瓶.png'),glb=path.join(run.path,'瓷瓶.glb');
  const rendered=await invoke('render','start','--project',id,'--width','256','--height','320','--samples','4','--oidn','--output',png);
  assert.equal(rendered.render.oidn,true);
  const pixels=await fs.readFile(png);
  assert.equal(hash(pixels),rendered.render.pngSha256);
  assert.deepEqual([pixels.readUInt32BE(16),pixels.readUInt32BE(20)],[256,320]);
  const model=await invoke('export','glb','--project',id,'--size','1024','--output',glb);
  const bytes=await fs.readFile(glb);
  assert.equal(bytes.toString('ascii',0,4),'glTF');
  assert.equal(hash(bytes),model.sha256);
  console.log('PASS packaged renderer, PNG and GLB checksums');
}finally{
  await desktop?.close();
  if(child){
    if(session)await session.send('Browser.close').catch(()=>child.kill());
    else child.kill();
    await browser?.close();
    const timer=setTimeout(()=>child.kill(),15000);
    try{assert.equal((await closed)[0],0,'Portable browser or service failed to exit');}
    finally{clearTimeout(timer);}
  }
}
const offline=await invoke('project','open',sample);
assert.equal(offline.name,'釉彩 青花瓷瓶');
console.log('PASS offline project import with bundled Node');
