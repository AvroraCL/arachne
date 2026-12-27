// Run via tests/m01-unsplit-rework-integration.mjs --browser.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

export async function withTransferBrowser(directory,id,check){
  const socket=net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address(),base='http://127.0.0.1:'+port;
  await new Promise(resolve=>socket.close(resolve));
  const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
    stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
      ARACHNE_DATA_DIR:directory,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
  });
  const stopped=once(server,'close');
  async function until(check,label){
    for(let i=0;i<300;i++){
      const result=await check();if(result)return result;
      await delay(125);
    }
    throw Error('等待超时 '+label);
  }

  let browser;
  try{
    await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false),'服务');
    browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1620,height:940}});
    const errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.url().includes('/paint/update-glb'))requests.push(r.url());});
    await page.goto(base+'/paint.html?project='+id,{waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=modeling]:enabled').click();
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
    const serverRead=async()=>(await fetch(base+'/api/projects/'+id)).json();
    const serverBefore=await serverRead();
    async function choose(name,buffer){
      await page.locator('.paint-menu summary').getByText('文件',{exact:true}).click();
      const chooser=page.waitForEvent('filechooser');
      await page.locator('#update-project-model').click();
      await (await chooser).setFiles({name,mimeType:'model/gltf-binary',buffer});
    }
    await check({page,choose,until,requests,serverBefore,serverRead});
    assert.deepEqual(errors,[]);
  }finally{
    await browser?.close();server.stdin.end();await stopped;
  }
}

export async function verifyTransferDialog(directory,id,next,areas,renamed){
  await withTransferBrowser(directory,id,async({page,choose,until,requests,serverBefore,serverRead})=>{
    await choose('换模检查.glb',next);
    const dialog=page.locator('.transfer-review');
    await dialog.waitFor();
    const msg=await dialog.locator('details div').textContent();
    assert.match(await dialog.locator('strong').textContent(),/涂装面匹配.*%）\n1 个面未匹配/);

    await dialog.locator('[data-focus]:enabled').waitFor();
    assert.match(await dialog.locator('[aria-pressed=true]').textContent(),/陶瓷白上盖.*#224.*旧面重叠/);
    assert.equal(await dialog.locator('canvas').count(),1);
    if(process.env.ARACHNE_REPORT_SCREENSHOT)await dialog.screenshot({path:process.env.ARACHNE_REPORT_SCREENSHOT});
    await dialog.locator('[data-focus]').click({timeout:3500});
    await dialog.locator('[data-fit]').click();
    await dialog.locator('[data-cancel]').click();
    await until(async()=>await page.locator('#status').textContent()==='已取消迁移，原工程未修改','取消状态');
    assert.equal(await dialog.count(),0);

    assert.match(msg,/模型拓扑或 UV 已改变。是否迁移涂装并更新模型？\n涂装面匹配.*\nPorcelain.*未匹配 1 面.*\n.*物体 #2.*图元 #0.*三角面 #224.*旧面重叠.*贴片/);
    assert.doesNotMatch(msg,/2\/0\/224|\[2, 0, 224\]/);
    assert.equal(requests.length,2);
    assert.ok(requests[1].endsWith('migration=preview'));
    assert.deepEqual(await serverRead(),serverBefore);
    await choose('检查多个物体.glb',areas);
    await dialog.locator('[data-focus]:enabled').waitFor();
    const samples=dialog.locator('.transfer-list button');
    assert.equal(await samples.count(),8);
    const first=await samples.first().locator('b').textContent();
    await samples.nth(1).click();
    await dialog.locator('[data-focus]:enabled').waitFor();
    assert.notEqual(await dialog.locator('[aria-pressed=true] b').textContent(),first);
    if(process.env.ARACHNE_REPORT_SCREENSHOT)await dialog.screenshot({path:process.env.ARACHNE_REPORT_SCREENSHOT.replace('.png','-areas.png')});
    const pin=dialog.locator('.transfer-pin');
    const circle=await pin.boundingBox();
    assert.equal(circle?.height,22);assert.equal(circle.width,circle.height);
    await pin.click({timeout:3500});
    assert.ok(await pin.isHidden());
    if(process.env.ARACHNE_REPORT_SCREENSHOT)await dialog.screenshot({path:process.env.ARACHNE_REPORT_SCREENSHOT.replace('.png','-focus.png')});
    await dialog.locator('[data-fit]').click();
    assert.ok(await pin.isVisible());
    await dialog.locator('[data-cancel]').click();
    await dialog.waitFor({state:'detached'});
    assert.equal(requests.length,4);
    assert.deepEqual(await serverRead(),serverBefore);
    // This file has *both* a removed triangle and a renamed material.
    // A topology retry cannot resolve the latter. Never upload it twice.
    await choose('缺少原材质.glb',renamed);
    await until(async()=>/缺少原材质.*Porcelain.*Dorsal.*Porcelain v2/.test(await page.locator('#status').textContent()),'原材质名');
    assert.equal(requests.length,5);
    assert.equal(await dialog.count(),0);
    assert.deepEqual(await serverRead(),serverBefore);
    console.log('PASS M-01 transfer inspector cancel preserved revision',serverBefore.revision);
  });
}

export async function verifyBlenderReorder(directory,id,moved,uv,both,slots){
  await withTransferBrowser(directory,id,async({page,choose,until,requests,serverBefore,serverRead})=>{
    const status=page.locator('#status');
    async function confirm(data,accept){
      const waiting=page.waitForEvent('dialog');
      await choose('Blender.glb',data);
      const modal=await waiting;
      const message=modal.message();
      if(accept)await modal.accept();else await modal.dismiss();
      assert.match(message,/Blender.*原工程顺序/);
      assert.match(message,/涂装面匹配 88,736 \/ 88,736（100%）.*8 个材质\n改动 1 个物体/);
      assert.doesNotMatch(message,/未匹配 0 面/);
      return message;
    }
    assert.match(await confirm(moved,false),/物体 #2.*顶点移动/);
    await until(async()=>await status.textContent()==='已取消迁移，原工程未修改','取消顺序恢复');
    assert.deepEqual(await serverRead(),serverBefore);
    await choose('双重改动.glb',both);
    await until(async()=>/Dorsal.*位置和 UV 同时变化/.test(await status.textContent()),'阻止双重改动');
    assert.deepEqual(await serverRead(),serverBefore);
    assert.match(await confirm(slots,false),/物体 #3.*恢复材质槽顺序/);
    await until(async()=>await status.textContent()==='已取消迁移，原工程未修改','取消材质槽恢复');
    assert.deepEqual(await serverRead(),serverBefore);
    assert.match(await confirm(uv,true),/物体 #2.*UV 调整/);
    await until(async()=>await status.textContent()==='工程模型已更新，可撤销','确认 UV 更新');
    const saved=await serverRead();
    assert.equal(saved.revision,serverBefore.revision+1);
    assert.equal(saved.paint.uvTransfers.at(-1).material,'Porcelain');
    assert.equal(requests.length,9);
    console.log('PASS M-01 Blender GLB cancel, reject, confirm');
  });
}
