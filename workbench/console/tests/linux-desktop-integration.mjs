// Run the installed or extracted desktop and CLI as an ordinary user with an isolated XDG profile.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {_electron as electron} from 'playwright-core';
import {APP_VERSION} from '../public/app-version.mjs';
import {createTestRun} from './test-run-directory.mjs';

const exec=promisify(execFile);
const portable=process.argv[2]==='--portable';
const sample=path.resolve(import.meta.dirname,'../../../examples/poster/vase.arcd');
await using run=await createTestRun('Linux 桌面-');

async function extractPortable(){
  const cwd=path.resolve(process.env.ARACHNE_PACKAGE_OUTPUT_DIR||path.join(import.meta.dirname,'../release'));
  const name='Arachne-'+APP_VERSION+'-linux-x64',archive=name+'.tar.gz';
  const checksum=(await fs.readFile(path.join(cwd,archive+'.sha256'),'utf8')).trim();
  assert.match(checksum.slice(0,64),/^[a-f0-9]{64}$/);
  assert.equal(checksum.slice(64),'  '+archive);
  await exec('sha256sum',['-c',archive+'.sha256'],{cwd});
  const dir=path.join(run.path,'portable bundle');
  await fs.mkdir(dir);
  await exec('tar',['-xzf',archive,'-C',dir,'--no-same-owner'],{cwd});
  assert.deepEqual(await fs.readdir(dir),[name]);
  const root=path.join(dir,name);
  const link=await fs.readlink(path.join(root,'arachne'));
  assert.equal(link,'resources/workspace/workbench/console/arachne');
  assert.equal((await fs.stat(path.join(root,'chrome-sandbox'))).mode&0o6000,0);
  console.log('PASS portable archive checksum, extraction, CLI link and helper permissions',archive);
  return path.join(root,'arachne-desktop');
}

assert.notEqual(process.getuid(),0,'Run the Linux desktop tests as a regular user');
const executablePath=portable?await extractPortable():path.resolve(process.argv[2]||'/usr/bin/arachne-desktop');
const cli=path.join(path.dirname(executablePath),'arachne');
const profile=path.join(run.path,'arachne');
const env={...process.env,XDG_DATA_HOME:run.path,XDG_CONFIG_HOME:path.join(run.path,'config'),
  XDG_CACHE_HOME:path.join(run.path,'cache'),PATH:'/usr/bin:/bin'};
for(const key of ['ARACHNE_USER_DATA_DIR','ARACHNE_DATA_DIR','ARACHNE_BROWSER','ARACHNE_PAINT_KERNEL',
  'ARACHNE_NODE','ELECTRON_RUN_AS_NODE'])delete env[key];
const invoke=async(...args)=>JSON.parse((await exec(cli,[...args,'--json'],{env,timeout:180000})).stdout);
const hash=data=>createHash('sha256').update(data).digest('hex');
if(portable){
  for(const key of ['apparmor_restrict_unprivileged_userns','unprivileged_userns_clone']){
    const value=await fs.readFile('/proc/sys/kernel/'+key,'utf8').catch(()=>'unavailable');
    console.log(key,value.trim());
  }
}
const {stdout}=await exec(cli,['--version'],{env,timeout:30000});
assert.equal(stdout.trim(),'arachne '+APP_VERSION);
console.log('PASS CLI version',stdout.trim());
const args=['--use-angle=swiftshader','--enable-unsafe-swiftshader',sample];
const desktop=await electron.launch({executablePath,env,timeout:45000,args}).catch(async error=>{
  // Playwright may only report "Process failed to launch". Capture native
  // startup diagnostics from a direct launch without the debugger attached.
  if(portable){
    try{await exec(executablePath,args,{env,timeout:10000,killSignal:'SIGKILL'});}
    catch(probe){console.error('Direct launch:',probe.signal,probe.code,probe.stderr);}
  }
  throw error;
});
try{
  const page=await desktop.firstWindow();
  await page.waitForURL(/127\.0\.0\.1:\d+\/paint\.html\?project=/);
  if(portable){
    const state=await desktop.evaluate(({app,BrowserWindow})=>({
      executable:app.getPath('exe'),
      disabled:app.commandLine.hasSwitch('no-sandbox'),
      renderer:BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/paint.html?project=')).webContents.getOSProcessId()
    }));
    assert.equal(state.executable,executablePath+'.bin');
    assert.equal(state.disabled,false);
    const status=await fs.readFile('/proc/'+state.renderer+'/status','utf8');
    assert.match(status,/^Seccomp:\s+2$/m,'Expected a filtered renderer');
    assert.match(status,/^NoNewPrivs:\s+1$/m,'Expected an unprivileged renderer');
    console.log('PASS extracted Electron binary, renderer seccomp and no-new-privileges');
  }
  const id=new URL(page.url()).searchParams.get('project');
  assert.equal(await desktop.evaluate(({app})=>app.getPath('userData')),path.join(profile,'desktop'));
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
  assert.equal(await page.evaluate(()=>typeof window.arachneDesktop?.choosePath),'function');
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
  await desktop.close();
}
const offline=await invoke('project','open',sample);
assert.equal(offline.name,'釉彩 青花瓷瓶');
console.log('PASS offline project import with bundled Node');
