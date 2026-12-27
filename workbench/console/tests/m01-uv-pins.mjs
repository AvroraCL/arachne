// Use two fresh copies to verify isolated storage with identical geometry.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {pinStorageKey,decodePins} from '../public/uv-pins.mjs';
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
  const atlas=page.locator('.uv-atlas-dialog'),apply=atlas.getByRole('button',{name:'应用',exact:true});
  const relax=page.locator('.uv-relax-dialog'),override=relax.locator('[name=override]');
  await a.key('1');await a.key('Alt+a');
  await a.menu('松弛 UV');
  await relax.locator('table').waitFor();
  const adaptive=relax.locator('[name=adaptive]');
  assert.ok(await adaptive.isChecked());
  const means=async()=>(await relax.locator('tr').nth(1).locator('td').allTextContents()).slice(1).map(s=>parseFloat(s));
  const [before,after]=await means();
  console.log('Adaptive Porcelain',await relax.locator('output').textContent(),before,after);
  assert.ok(after<before);
  assert.ok(await apply.isEnabled());
  await adaptive.uncheck();
  console.log('Original Porcelain',await relax.locator('output').textContent(),await relax.locator('tr').nth(1).innerText());
  assert.equal(await apply.isDisabled(),true);
  await override.check();assert.equal(await apply.isEnabled(),true);
  await adaptive.check();await adaptive.uncheck();
  assert.ok(await apply.isDisabled()&&!await override.isChecked());
  await override.check();
  await b.key('1');await b.key('a');await b.key('p');
  await until(async()=>await a.pins()===full,'预览期间固定点已变更');
  await apply.click();
  await relax.getByText('工程或固定点已变化，请重新预览松弛').waitFor();
  await relax.getByRole('button',{name:'取消'}).click();
  assert.equal(await revision(),rev);
  await a.key('a');await a.key('p');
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
  await a.key('1');await a.key('a');await a.key('p');
  await a.key('u');
  await atlas.getByText('全部 UV 岛均含固定点').waitFor();
  assert.equal(await apply.isDisabled(),true);
  await atlas.locator('[name=protect]').uncheck();
  await atlas.locator('[type=submit]:enabled').waitFor();
  await atlas.getByRole('button',{name:'取消',exact:true}).click();
  await a.menu('UV 2');
  await until(async()=>(await a.summary.textContent()).startsWith('UV 2'),'选择第二通道');
  const layout=async()=>{
    const response=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{method:'POST',headers:{
      Origin:base,'Content-Type':'application/json'},body:JSON.stringify({
        revision:await revision(),uvMaterial:'Porcelain',uvSet:1,preview:true})});
    assert.ok(response.ok);return response.json();
  };
  const stored=async data=>decodePins(await page.evaluate(key=>localStorage.getItem(key),pinStorageKey(project,'Porcelain',1)),
    data.pinTopology,data.layout.reduce((n,p)=>n+p.vertices.length,0));
  const bounds=()=>a.editor.getByLabel('UV 画布').boundingBox();
  const initial=(await layout()).layout.flatMap(p=>p.vertices);
  const target=2113; // LF_Guard, one interior vertex with six incident triangles.
  const box=await bounds();
  const selectVertex=i=>page.mouse.click(box.x+initial[i][0]*box.width,box.y+initial[i][1]*box.height);
  await selectVertex(1839); // LF_Shoulder, all sampled steps worsen stretch.
  await a.menu('松弛 UV');
  await relax.getByText('本次未找到降低拉伸的步长').waitFor();
  assert.ok(await apply.isDisabled());
  await adaptive.uncheck();
  assert.ok(await override.isVisible());
  await relax.getByRole('button',{name:'取消'}).click();
  assert.equal(await revision(),rev);
  await selectVertex(target);
  await a.key('p');
  await a.menu('松弛 UV');
  await relax.getByText('没有可移动的内部顶点').waitFor();
  assert.equal(await apply.isDisabled(),true);
  await relax.getByRole('button',{name:'取消'}).click();
  await a.key('Alt+p');
  await a.menu('松弛 UV');
  await relax.locator('table').waitFor();
  assert.ok(await adaptive.isChecked());
  const previewPixels=()=>relax.locator('canvas').evaluate(canvas=>{
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let visible=0;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i])visible++;
    return visible;
  });
  const lines=await previewPixels();
  assert.ok(lines>0);
  const improved=await means();
  assert.ok(improved[1]<improved[0]);
  await adaptive.uncheck();
  assert.ok((await means())[1]>=improved[1]);
  await adaptive.check();
  assert.deepEqual(await means(),improved);
  assert.equal(await previewPixels(),lines);
  console.log('Local',await relax.locator('output').textContent(),await relax.locator('tr').nth(1).innerText());
  assert.equal(await apply.isEnabled(),true);
  await relax.locator('[name=original]').check();
  await relax.locator('[name=original]').uncheck();
  await apply.click();
  await relax.waitFor({state:'detached'});
  await until(async()=>await revision()===rev+1&&/^UV 2/.test(await a.summary.textContent()),'松弛写入');
  const original=await layout();
  const edited=original.layout.flatMap(p=>p.vertices);
  assert.notDeepEqual(initial[target],edited[target]);
  assert.deepEqual(initial.with(target,edited[target]),edited);
  console.log('PASS M-01 UV relax warns on regression, respects pins, changes one selected vertex');
  const canvas=await bounds();
  const point=original.layout.flatMap(p=>p.vertices).find(([x,y])=>x>.3&&x<.7&&y>.3&&y<.7);
  await a.key('1');await a.key('Alt+a');
  await page.mouse.click(canvas.x+point[0]*canvas.width,canvas.y+point[1]*canvas.height);
  await a.key('p');
  assert.equal(await a.pins(),1);
  const [id]=await stored(original);
  const pinned=original.layout.flatMap(p=>p.vertices)[id];
  console.log('M-01 protected vertex',id,pinned);
  await a.key('Alt+a');
  for(const command of ['自动打包','自动展开']){
    const start=await revision();
    await a.menu(command);
    assert.ok(await atlas.locator('[name=protect]').isChecked());
    await atlas.locator('[type=submit]:enabled').waitFor();
    console.log(command,await atlas.locator('output').textContent());
    await apply.click();
    await atlas.waitFor({state:'detached'});
    await until(async()=>await revision()===start+1&&await a.pins()===1,'应用后继续固定');
    const next=await layout();
    const active=await stored(next);assert.equal(active.size,1);
    assert.deepEqual(next.layout.flatMap(p=>p.vertices)[[...active][0]],pinned);
    assert.notDeepEqual(next.layout,original.layout);
  }
  await a.load(project);
  await until(async()=>await a.pins()===1,'重开后保留重新编号的固定点');
  await a.menu('UV 1（涂装）');
  await until(async()=>await a.pins()===full,'其他通道切缝不影响原固定点');
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 protects a complete island during pack and unwrap, preserving pins across channel-specific row splits');
  await a.menu('清除固定点');
  await a.key('n');
  await a.editor.getByRole('tab',{name:'检查'}).click();
  const issues=a.editor.locator('.uv-issue-nav'),jump=issues.getByLabel('定位高拉伸岛');
  const next=issues.getByLabel('下一个高拉伸岛'),previous=issues.getByLabel('上一个高拉伸岛');
  const local=issues.getByLabel('预览当前岛高拉伸面的松弛');
  const startRevision=await revision();
  await jump.click();
  console.log('Stretch',await jump.innerText(),await a.summary.innerText());
  assert.match(await jump.innerText(),/^1 \/ 64/);
  assert.equal(await a.stage.getAttribute('data-uv-count'),'264');
  const joint=issues.getByLabel('联合校正所选岛');
  await next.click({modifiers:['Shift']});
  assert.equal(await a.stage.getAttribute('data-uv-count'),'528');
  await joint.click();
  await atlas.locator('[type=submit]:enabled').waitFor();
  assert.match(await atlas.locator('output').textContent(),/固定 76 岛.*528 → 0/);
  assert.equal(await atlas.locator('.uv-atlas-report tbody tr').count(),2);
  assert.equal(await atlas.locator('[name=partial]').count(),0);
  await atlas.getByRole('button',{name:'取消'}).click();
  assert.equal(await revision(),startRevision);
  await previous.click();
  assert.ok(await joint.isHidden());
  assert.equal(await a.stage.getAttribute('data-uv-count'),'264');
  const correct=issues.getByLabel('预览当前岛的比例校正和重新打包');
  await correct.click();
  await atlas.locator('[type=submit]:enabled').waitFor();
  const result=await atlas.locator('output').textContent();
  console.log('Correct',result);
  assert.match(result,/固定 77 岛/);
  assert.match(result,/264 → 0/);
  // Bounding boxes alone leave ~14% of the original area. Curved
  // neighbours have room for more without changing their UVs.
  assert.ok(Number(/校正后面积约为原来的 (\d+)%/.exec(result)?.[1])>=20);
  assert.equal(await atlas.locator('[name=partial]').count(),0);
  await atlas.getByRole('button',{name:'取消'}).click();
  await previous.click();
  assert.match(await jump.innerText(),/^64 \/ 64/);
  await next.click();await next.click();await next.click();
  assert.match(await jump.innerText(),/^3 \/ 64/);
  assert.equal(await a.stage.getAttribute('data-uv-count'),'50');
  await local.click();
  await relax.locator('table').waitFor();
  console.log('Local high stretch',await relax.locator('output').textContent(),await means());
  assert.ok(await apply.isEnabled());
  await relax.getByRole('button',{name:'取消'}).click();
  assert.equal(await revision(),startRevision);
  await a.editor.locator('button.uv-issue').filter({hasText:'拉伸 ≥'}).click();
  assert.equal(await a.stage.getAttribute('data-uv-count'),'4263');
  await a.menu('自动打包');
  await atlas.locator('[name=share]').check();
  await atlas.locator('[name=correct]').check();
  await atlas.locator('[type=submit]:enabled').waitFor();
  const report=atlas.locator('.uv-atlas-report');
  const firstRow=report.locator('tbody tr').first();
  assert.match(await atlas.locator('output').textContent(),/4263 → 588/);
  const beforePage=await firstRow.innerText();
  assert.match(beforePage,/× → .+×/);
  await report.getByRole('button',{name:'下一页'}).click();
  assert.notEqual(await firstRow.innerText(),beforePage);
  await report.getByRole('button',{name:'上一页'}).click();
  assert.equal(await firstRow.innerText(),beforePage);
  await firstRow.hover();
  await atlas.locator('[name=keepSize]').check();
  await atlas.getByText(/放不下原尺寸/).waitFor();
  assert.ok(await atlas.locator('[name=correct]').isChecked());
  assert.ok(await apply.isDisabled());
  await atlas.locator('[name=partial]').uncheck();
  assert.ok(await atlas.locator('[name=share]').isDisabled());
  assert.ok(await report.isHidden());
  await atlas.getByRole('button',{name:'取消'}).click();
  assert.equal(await revision(),startRevision);
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 highest-stretch chart navigation, local relaxation and all high-stretch faces');
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
