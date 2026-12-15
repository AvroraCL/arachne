import sharp from 'sharp';
// Run after building the native and WASM kernels. Always edit an isolated copy.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {unzipSync} from 'fflate';
import {createTestRun} from './test-run-directory.mjs';

await using store=await createTestRun('addons-m01-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
    ARACHNE_DATA_DIR:store.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
const stopped=once(server,'close');
async function until(check){
  for(let i=0;i<600;i++){
    const result=await check();if(result)return result;
    await delay(200);
  }
  throw Error('M-01 表面操作超时');
}
const cli=async(...args)=>JSON.parse((await promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
  ['project',...args,'--data-dir',store.path,'--json'])).stdout);
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const {project}=await cli('open',path.resolve('../../examples/m01/M-01.arcd'));
  const url=base+'/api/projects/'+project;
  const read=async(id=project)=>(await fetch(base+'/api/projects/'+id)).json();
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1450,height:900}});
  const errors=[];
  page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
  page.on('console',msg=>{if(msg.type()==='error')console.error(msg.text());});
  page.on('download',f=>console.log('download',f.suggestedFilename()));
  page.on('response',r=>{if(r.status()>=400&&r.url().includes('/paint/'))errors.push(r.status()+' '+r.url());});
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const button=name=>page.getByRole('button',{name,exact:true});
  async function tool(name){
    await button('表面工具').click();
    await page.getByRole('menuitem',{name,exact:true}).click();
  }
  const addon=id=>page.locator('dialog[data-addon="'+id+'"]');
  async function extension(input){
    const response=await fetch(base+'/api/extensions',{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Arachne-Panel':'extensions'},body:JSON.stringify(input)});
    if(!response.ok)throw Error(await response.text());
    return response.json();
  }
  async function enable(id){
    assert.equal((await extension({action:'inspect',id})).enabled,false);
    await extension({action:'enable',id});
    const receipt=await extension({action:'run',command:id+'.inspect',project});
    assert.ok(receipt.data.materials.includes('Porcelain'));
  }
  await enable('wt-skin');
  await enable('art-ballot');
  await page.reload();
  await page.locator('[data-area-mode=material]:enabled').click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const snap=async name=>{
    if(process.env.ARACHNE_ADDON_SHOTS)await page.screenshot({path:path.join(process.env.ARACHNE_ADDON_SHOTS,name+'.png')});
  };
  const before=await read();
  await tool('战雷涂装导出');
  const wt=addon('wt-skin');
  const size=process.argv.includes('--4k')?4096:512;
  await wt.getByLabel('输出尺寸').selectOption(String(size));
  await wt.getByLabel('游戏贴图名称').first().fill('m01');
  await snap('wt');
  const pending=page.waitForEvent('download',{timeout:150000});
  await wt.getByText('导出并校验').click();
  const download=await pending;
  const files=unzipSync(await fs.readFile(await download.path()));
  assert.deepEqual(Object.keys(files),['m01_c.dds','m01_n.dds','m01.blk']);
  const blk=new TextDecoder().decode(files['m01.blk']);
  for(const name of ['m01_c.dds','m01_n.dds']){
    const header=new DataView(files[name].buffer,files[name].byteOffset);
    assert.equal(header.getUint32(16,true),size);
    assert.equal(header.getUint32(28,true),Math.log2(size)+1);
    assert.ok(blk.includes('"'+name+'"'));
  }
  const res=await fetch(url+'/paint/live',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:before.revision,resolution:size,format:'pbr8'})});
  const p=new Uint8Array(await res.arrayBuffer());
  assert.equal(p.length,size*size*15);
  for(let i=0;i<size*size;i+=271){
    const a=i*15,b=128+i*4;
    assert.deepEqual([...files['m01_c.dds'].subarray(b,b+4)],[p[a+2],p[a+1],p[a],p[a+13]]);
    assert.deepEqual([...files['m01_n.dds'].subarray(b,b+4)],[p[a+3],p[a+6],255-p[a+4],p[a+7]]);
  }
  await wt.getByLabel('关闭').click();
  assert.equal((await read()).revision,before.revision);
  console.log('PASS M-01 DDS, BLK and material channels',size);
  await tool('AI 候选盲选');
  const ab=addon('art-ballot');
  for(const [suffix,background] of [['一','#c45321'],['二','#4074b0']]){
    const buffer=await sharp({create:{width:240,height:180,channels:4,background}}).png().toBuffer();
    await ab.getByLabel('候选图'+suffix).setInputFiles({name:'test'+suffix+'.png',mimeType:'image/png',buffer});
  }
  await ab.getByText('开始盲选').click();
  await ab.getByLabel('选择 B').check();
  assert.ok(!(await ab.textContent()).includes('test一.png'));
  await ab.getByText('记录并揭晓').click();
  await ab.getByText(/逐项评分/).waitFor();
  const scores=ab.locator('select');
  assert.equal(await scores.count(),10);
  for(let i=0;i<10;i++)await scores.nth(i).selectOption(i<5?'3':'4');
  await snap('blind');
  await ab.getByText('记录并揭晓').click();
  const result=await page.evaluate(key=>JSON.parse(localStorage.getItem(key))[0],'arachne.art-ballots.'+project);
  assert.equal(result.selected,'B');
  assert.equal((await read()).revision,before.revision);
  await ab.getByText('将 B 添加为贴花').click();
  await ab.waitFor({state:'detached'});
  const after=await read();
  assert.equal(after.paint.layers.length,before.paint.layers.length+1);
  assert.equal(after.paint.assets[after.paint.layers.at(-1).image].name,result.options[1].source);
  console.log('PASS blind comparison and selection',result.options[1].source);
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
