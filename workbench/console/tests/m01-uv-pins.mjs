// Use two fresh copies to verify isolated storage with identical geometry.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

await using store=await createTestRun('m01-uv-pins-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
    ARACHNE_DATA_DIR:store.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
const stopped=once(server,'close');
async function until(check,label){
  for(let i=0;i<300;i++){
    const result=await check();if(result)return result;
    await delay(125);
  }
  throw Error('等待超时 '+label);
}
const open=async()=>JSON.parse((await promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
  ['project','open',path.resolve('../../examples/m01/M-01.arcd'),'--data-dir',store.path,'--json'])).stdout).project;
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false),'服务');
  const project=await open(),other=await open();
  assert.notEqual(project,other);
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const ctx=await browser.newContext({viewport:{width:1570,height:940}}),errors=[];
  ctx.on('page',p=>p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);}));
  const page=await ctx.newPage();
  const ui=p=>{
    const editor=p.locator('.editor-area[data-editor=uv]:visible').first();
    const stage=editor.locator('.uv-stage'),summary=editor.locator('.uv-count');
    const key=async k=>{await stage.focus();await p.keyboard.press(k);};
    const pins=async()=>Number(/固定 (\d+)/.exec(await summary.textContent())?.[1]??0);
    const menu=async label=>{
      await editor.locator('.uv-toolbar button:visible').filter({hasText:/^UV$/}).first().click();
      await p.getByRole('menuitem',{name:label,exact:true}).click();
    };
    const slot=async name=>{
      await editor.locator('.uv-texture-set button:visible').first().click();
      await p.getByRole('option',{name,exact:true}).click();
      await until(async()=>/^UV \d/.test(await summary.textContent()),'切换纹理集');
    };
    async function load(id){
      await p.goto(base+'/paint.html?project='+id,{waitUntil:'domcontentloaded'});
      await p.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
      if(!await editor.isVisible()){
        const dock=p.locator('.editor-area[data-editor=shader]:visible').first();
        await dock.getByRole('button',{name:'编辑器类型',exact:true}).click();
        await p.getByRole('option',{name:'UV 编辑器',exact:true}).click();
      }
      await until(async()=>/^UV \d/.test(await summary.textContent()),'UV 加载');
    }
    return {editor,key,pins,menu,slot,load,stage,summary};
  };
  const a=ui(page);
  await a.load(project);
  await a.key('1');await a.key('a');await a.key('p');
  const full=await a.pins();
  console.log('pin all',full,await a.summary.textContent());
  assert.ok(full>0);
  await a.key('Alt+a');await a.key('Shift+p');
  assert.equal(await a.stage.getAttribute('data-uv-count'),String(full));
  await a.slot('Signal');assert.equal(await a.pins(),0);
  await a.slot('Porcelain');assert.equal(await a.pins(),full);
  console.log('returned to primary material',full);
  await a.menu('复制为新 UV 通道');
  await until(async()=>(await a.summary.textContent()).startsWith('UV 2'),'第二通道');
  assert.equal(await a.pins(),0);
  const revision=async()=>(await (await fetch(base+'/api/projects/'+project)).json()).revision;
  const rev=await revision();
  await a.key('a');await a.key('p');assert.equal(await a.pins(),full);
  await a.key('Alt+p');assert.equal(await a.pins(),0);
  await a.key('p');
  await a.slot('Signal');assert.equal(await a.pins(),0);
  await a.slot('Porcelain');assert.equal(await a.pins(),full);
  assert.match(await a.summary.textContent(),/^UV 2 /);
  await until(()=>page.evaluate(()=>/"uvChannel":\{[^}]*"set":1/.test(localStorage.getItem('arachne-area-workspaces-v1'))),'保存第二通道');
  const tab=await ctx.newPage(),b=ui(tab);
  await b.load(project);
  console.log('second tab',await b.summary.textContent());
  assert.match(await b.summary.textContent(),/^UV 2 /);
  assert.equal(await b.pins(),full);
  await b.menu('清除固定点');
  await until(async()=>await a.pins()===0,'跨标签取消固定');
  await a.key('Shift+p');await a.key('a');await a.key('p');
  await until(async()=>await b.pins()===full,'跨标签恢复固定');
  await tab.close();
  await a.menu('清除固定点');
  await a.menu('UV 1（涂装）');
  await until(async()=>await a.pins()===full,'首通道独立固定点');
  await a.load(other);
  assert.equal(await a.pins(),0);
  await a.load(project);
  assert.equal(await a.pins(),full);
  await a.menu('清除固定点');
  await a.load(project);
  assert.equal(await a.pins(),0);
  assert.equal(await revision(),rev);
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 UV pin, unpin and selection, multiple materials, UV channels, tabs, other project and reload');
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
