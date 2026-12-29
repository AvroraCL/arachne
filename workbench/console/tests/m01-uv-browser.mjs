import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

export async function withUVBrowser(run){
  await using store=await createTestRun('m01-uv-browser-');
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
    const project=await open();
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
    await run({base,project,page,a,until,ctx,ui,open,errors,data:store.path});
    assert.deepEqual(errors,[]);
  }finally{
    await browser?.close();server.stdin.end();await stopped;
  }
}

// The same plate is edited independently as edges in the right viewport
// and faces in the left, with a second object participating only on the left.
export async function editUVInTwoViews(page,a,until){
  await a.editor.locator('.uv-toolbar button:visible').filter({hasText:/^视图$/}).first().click();
  await page.getByRole('menuitem',{name:'固定当前贴图',exact:true}).click();
  const areas=page.locator('.editor-area[data-editor=viewport]:visible');
  const menu=areas.first().locator('details.area-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button',{name:'左右分割',exact:true}).click({noWaitAfter:true});
  const view=areas.first().locator('.editor-viewport[data-state=ready]');
  const canvas=view.locator('canvas').first();
  const peer=areas.nth(1).locator('.editor-viewport[data-state=ready]'),other=peer.locator('canvas').first();
  const edgeCount=()=>peer.getAttribute('data-element-count');
  const row=id=>page.locator('[data-scene-object-id="'+id+'"]:visible').first();
  await other.click();
  await row(2).locator('.editor-layer-name').click();
  await other.hover();await other.press('Tab');
  await until(()=>areas.nth(1).getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'右视口进入编辑模式');
  await other.press('2');await other.press('a');
  const edges=await edgeCount();
  assert.ok(Number(edges)>0);
  await canvas.click();
  await row(2).locator('.editor-layer-name').click();
  await row(3).locator('.editor-layer-name').click({modifiers:['Shift']});
  await canvas.hover();await canvas.press('Tab');
  await until(()=>areas.first().getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'进入编辑模式');
  await canvas.press('3');await canvas.press('a');
  await a.editor.getByRole('button',{name:'同步选择',exact:true}).click();
  const count=async()=>Number(await a.stage.getAttribute('data-uv-count'));
  await until(async()=>await count()===600,'双物体面');
  return {areas,view,peer,row,edgeCount,edges,count};
}
