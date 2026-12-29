import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';
import {projectTemplates} from '../public/project-templates.mjs';
import {modelTemplates} from '../public/model-templates.mjs';
import {primitiveGlb} from '../primitive-model.mjs';

await using run=await createTestRun('阿拉克涅-开始界面-');
const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const {port}=socket.address();await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port;
const child=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:'inherit',
  env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
let browser;
try{
  const deadline=Date.now()+30000;
  while(!await fetch(origin+'/api/health').then(r=>r.ok,()=>false)){
    if(child.exitCode!==null||Date.now()>deadline)throw Error('工作台启动失败');
    await delay(100);
  }
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1320,height:850}}),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  const card=page.locator('#welcome-card'),modal=page.locator('#welcome-dialog');
  const click=id=>page.locator('#'+id).click();
  const file=page.locator('.app-menus summary').filter({hasText:/^文件$/});
  const recentTrigger=page.locator('#file-recent-trigger'),recents=page.locator('#file-recent-options');
  const recentItems=recents.getByRole('menuitem');
  const clearRecent=recents.getByRole('menuitem',{name:'清空最近记录',exact:true});
  const template=name=>card.getByRole('button',{name,exact:true}).click();
  const close=async dialog=>{
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  };

  await page.goto(origin);
  await page.locator('#welcome-none').waitFor();
  assert.equal(await page.locator('#welcome-resume').isVisible(),false);
  const cover=card.locator('.welcome-cover');
  const settings=page.locator('#settings-dialog');
  const editCover=async()=>{
    await click('open-settings');await settings.waitFor();await click('settings-tab-interface');
  };
  assert.equal(await cover.getAttribute('data-cover'),'default');
  await editCover();
  await click('cover-m01');await click('cancel-settings');
  assert.equal(await cover.getAttribute('data-cover'),'default');
  await editCover();
  await page.locator('#cover-file').setInputFiles(path.resolve(import.meta.dirname,'../public/welcome-m01.jpg'));
  await page.locator('#cover-preview[src^="data:image/jpeg"]').waitFor();
  await click('save-settings');await settings.waitFor({state:'hidden'});
  await page.reload();
  await page.locator('.welcome-cover[data-cover=custom]').waitFor();
  await editCover();await click('cover-default');await click('save-settings');
  await page.locator('.welcome-cover[data-cover=default]').waitFor();
  await page.locator('#welcome-none').waitFor();
  if(process.env.ARACHNE_WELCOME_SHOT)await card.screenshot({path:process.env.ARACHNE_WELCOME_SHOT});
  console.log('PASS splash custom image, cancel, reload and reset');
  await file.click();await recentTrigger.press('ArrowRight');
  await recents.getByText('暂无最近的工程').waitFor();
  assert.ok(await recentItems.first().isDisabled());
  assert.ok(await clearRecent.isDisabled());
  await file.click();
  assert.doesNotMatch(await card.innerText(),/…|\.{3}/);
  assert.equal(await card.locator('button svg').count(),await card.locator('button').count());
  assert.equal(await card.locator('#welcome-templates button').count(),6);
  const saveDialog=page.locator('#project-copy-dialog');
  async function nameProject(name){
    await saveDialog.waitFor();
    assert.equal(await page.locator('#project-copy-title').innerText(),'保存工程');
    await page.fill('#project-copy-name',name);
    await click('save-project-copy');
    await saveDialog.waitFor({state:'hidden'});
    const saved=await read();
    assert.equal(saved.name,name);
    assert.equal(saved.untitled,undefined);
  }
  await template('常规');
  const title='测试工程 · <立方体> · 右侧外壳材质与灯光调整';
  assert.equal(await page.locator('#new-paint-dialog').isVisible(),false);
  await page.waitForURL(url=>url.searchParams.has('project'));
  const direct=page.url();
  const read=async()=>await (await fetch(origin+'/api/projects/'+new URL(page.url()).searchParams.get('project'))).json();
  const general=await read();
  assert.ok(general.paint.renderCamera);
  assert.equal(general.paint.renderLighting.lights.length,1);
  assert.equal(general.untitled,true);
  await click('open-welcome');
  await page.locator('#welcome-none').waitFor();
  await close(modal);
  await click('project-save-button');
  await close(saveDialog);
  const autosave=await page.request.post(origin+'/api/projects/'+general.id+'/paint/save-checkpoint',{data:{revision:general.revision}});
  assert.ok(autosave.ok(),await autosave.text());
  assert.equal((await read()).untitled,true);
  await page.reload();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
  assert.equal(await card.isVisible(),false);
  await page.keyboard.press('Control+s');
  await nameProject(title);
  assert.equal(page.url(),direct);
  assert.equal((await read()).id,general.id);
  const savedAgain=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/paint/save-checkpoint'));
  await click('project-save-button');
  assert.ok((await savedAgain).ok());
  assert.equal(await saveDialog.isVisible(),false);
  await click('open-welcome');
  const recent=card.getByRole('button',{name:title,exact:true});
  await recent.waitFor();
  await close(modal);
  await click('open-welcome');await modal.waitFor();
  await page.mouse.click(12,120);await modal.waitFor({state:'hidden'});

  await page.goto(origin);
  await modal.waitFor();
  await template('继续上次会话');
  await card.waitFor({state:'hidden'});
  assert.equal(page.url(),direct);
  await page.goto(direct+'&welcome=1');
  await modal.waitFor();
  await recent.click();
  await card.waitFor({state:'hidden'});
  for(const [button,dialog] of [['open','open-project'],['import','paint-import'],['settings','settings']]){
    await click('open-welcome');await click('welcome-'+button);
    await close(page.locator('#'+dialog+'-dialog'));
  }
  await click('open-welcome');
  const chooser=page.waitForEvent('filechooser');
  await click('welcome-model');await (await chooser).setFiles([]);
  await click('new-paint-close');
  await click('open-welcome');await template('建模');
  await page.waitForURL(url=>url.searchParams.has('project')&&url.href!==direct);
  const ready=page.locator('.editor-viewport[data-state=ready]').first();
  await ready.waitFor();
  await page.reload();
  await ready.waitFor();
  const rows=page.locator('[data-scene-object-id]');
  assert.equal(await rows.count(),0);
  assert.equal(await ready.getAttribute('data-meshes'),'0');
  const canvas=ready.locator('canvas').first(),item=name=>page.getByRole('menuitem',{name,exact:true});
  await canvas.press('Shift+a');await item('网格').click();
  for(const label of Object.values(modelTemplates))assert.ok(await item(label).isEnabled());
  async function change(label,action){
    const response=page.waitForResponse(r=>r.url().endsWith('/paint/'+label));
    await action();
    const r=await response;assert.ok(r.ok(),await r.text());
  }
  await change('mesh-edit',()=>item('立方体').click());
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);
  await click('open-welcome');
  await card.getByRole('button',{name:'未命名 · 建模',exact:true}).waitFor();
  await close(modal);
  await click('project-save-button');
  await nameProject('建模测试');
  await change('undo',()=>canvas.press('Control+z'));
  assert.equal((await read()).name,'建模测试');
  await rows.first().waitFor({state:'hidden'});
  await ready.waitFor();
  assert.equal(await ready.getAttribute('data-meshes'),'0');
  console.log('常规、空场景、添加网格及撤销通过');
  const modeling=page.url();
  await file.click();await recentTrigger.press('ArrowRight');
  await recents.locator('[aria-current=true]').getByText('建模测试').waitFor();
  assert.ok(await recentItems.first().isDisabled());
  assert.equal(await recents.locator('button:focus span').textContent(),title);
  await page.keyboard.press('Enter');
  await page.waitForURL(direct);await ready.waitFor();
  await page.reload();await ready.waitFor();
  await file.click();await recentTrigger.hover();await recents.waitFor();
  assert.deepEqual(await recentItems.allTextContents(),[title,'建模测试','清空最近记录']);
  assert.equal(await recentItems.first().getAttribute('aria-current'),'true');
  await recents.getByRole('menuitem',{name:'建模测试'}).click();
  await page.waitForURL(modeling);await ready.waitFor();
  await click('open-welcome');await recent.click();
  await page.waitForURL(direct);
  await modal.waitFor({state:'hidden'});
  await page.goto(origin+'/paint.html?project=missing-project');
  await recent.waitFor();
  await page.setViewportSize({width:420,height:540});
  const box=await card.boundingBox();
  assert.ok(box.x>=0&&box.x+box.width<=420,JSON.stringify(box));
  assert.ok(await recent.locator('span').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight));
  await recent.click();
  await page.waitForURL(direct);
  await page.setViewportSize({width:1320,height:850});
  for(const key of ['material','texture','drawing','product']){
    const {label,area}=projectTemplates[key];
    const old=page.url();
    await click('open-welcome');await template(label);
    await page.waitForURL(url=>url.href!==old);
    await page.locator('[data-area-mode='+area+'][aria-pressed=true]').waitFor();
    const {paint,untitled}=await read();
    assert.equal(untitled,true);
    if(key!=='drawing')await ready.waitFor();
    if(key==='material')await page.locator('.editor-area[data-editor=shader]').waitFor();
    if(key==='texture'){
      assert.equal(paint.layers.at(-1).kind,'paint');
      await page.getByRole('button',{name:'交互模式',exact:true}).filter({hasText:'材质绘制'}).waitFor();
    }
    if(key==='drawing'){
      const [image]=Object.values(paint.imageDocuments);
      assert.deepEqual([image.width,image.height,image.layers[0].kind],[2048,2048,'pixel']);
      await page.getByLabel('图像文档画布',{exact:true}).waitFor();
    }
    if(key==='product'){
      assert.ok(paint.renderCamera&&paint.renderLighting.ground.enabled);
      assert.equal(paint.renderLighting.lights.length,3);
      assert.equal(paint.renderPreset.framing,'saved');
      await page.locator('.camera-frame-hud').waitFor();
      assert.match(await page.locator('.camera-hud-size').innerText(),/2400.*1800/);
      assert.deepEqual([paint.renderPreset.width,paint.renderPreset.height],[2400,1800]);
    }
    console.log(label+'通过');
  }
  const original=await read();
  await page.keyboard.press('Control+Shift+s');
  await saveDialog.waitFor();
  assert.equal(await page.locator('#project-copy-title').innerText(),'另存为工程');
  await page.fill('#project-copy-name','产品副本');
  await click('save-project-copy');
  await saveDialog.waitFor({state:'hidden'});
  const copy=await read();
  assert.notEqual(copy.id,original.id);
  assert.equal(copy.name,'产品副本');
  assert.equal(copy.untitled,undefined);
  assert.ok((await page.request.get(origin+'/api/projects/'+original.id).then(r=>r.json())).untitled);
  const trigger=page.locator('#file-new-trigger'),options=page.locator('#file-new-options');
  await file.click();
  await trigger.hover();await options.waitFor();
  assert.deepEqual(await options.getByRole('menuitem').allInnerTexts(),[...Object.values(projectTemplates).map(t=>t.label),'自定义']);
  assert.equal(await options.locator('button svg').count(),7);
  await recentTrigger.hover();await recents.waitFor();
  assert.equal(await options.isVisible(),false);
  assert.deepEqual(await recentItems.allTextContents(),['产品副本',title,'建模测试','清空最近记录']);
  await page.locator('#file-import-trigger').hover();
  await recents.waitFor({state:'hidden'});
  await page.locator('#file-import-options').waitFor();
  assert.equal(await options.isVisible(),false);
  await trigger.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.equal(await options.locator('button:focus').innerText(),'建模');
  await page.keyboard.press('Escape');
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  assert.ok(await trigger.isVisible());
  await trigger.press('Enter');
  await options.getByRole('menuitem',{name:'自定义'}).click();
  await close(page.locator('#new-paint-dialog'));
  for(const [key,{label,area}] of Object.entries(projectTemplates)){
    const old=page.url();
    await file.click();await trigger.press('ArrowRight');
    await options.getByRole('menuitem',{name:label,exact:true}).click();
    await page.waitForURL(url=>url.href!==old);
    await page.locator('[data-area-mode='+area+'][aria-pressed=true]').waitFor();
    await page.waitForFunction(()=>!document.querySelector('#open-welcome').disabled);
    assert.equal(await trigger.isVisible(),false);
    assert.equal(await page.locator('#new-paint-dialog').isVisible(),false);
    const draft=await read();
    assert.equal(draft.untitled,true);
    assert.equal(draft.name,'未命名 · '+label);
    if(key==='drawing')await page.getByLabel('图像文档画布',{exact:true}).waitFor();
  }
  console.log('文件菜单六种模板直达、自定义、悬停切换、方向键及 Esc 通过');
  const imported=await fetch(origin+'/api/projects/model-import?name=product&projectTemplate=product',{
    method:'POST',headers:{'Content-Type':'model/gltf-binary'},body:await primitiveGlb('cylinder')
  });
  const studio=await imported.json();
  assert.ok(imported.ok,studio.error);
  assert.equal(studio.paint.renderLighting.lights.length,3);
  assert.ok(studio.paint.renderCamera);

  await page.goto(direct);await ready.waitFor();
  const catalog=async()=>await (await page.request.get(origin+'/api/projects')).json();
  const before=await catalog(),active=await read();
  const removeEntry=page.getByRole('menuitem',{name:'从最近记录中移除',exact:true});
  await click('open-welcome');
  const previous=card.getByRole('button',{name:'建模测试',exact:true});
  await previous.click({button:'right'});
  await removeEntry.waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await previous.isVisible());
  await previous.click({button:'right'});await removeEntry.click();
  await previous.waitFor({state:'hidden'});
  await recent.waitFor();
  assert.ok(await modal.isVisible());
  await close(modal);
  await file.click();await recentTrigger.press('ArrowRight');
  await recents.getByText('建模测试',{exact:true}).waitFor({state:'hidden'});
  const currentRow=recents.locator('[aria-current=true]');
  await currentRow.click({button:'right',force:true});await removeEntry.click();
  await recents.waitFor({state:'hidden'});
  assert.equal(page.url(),direct);
  assert.deepEqual(await read(),active);
  assert.deepEqual(await catalog(),before);
  await page.reload();await ready.waitFor();
  await click('open-welcome');
  await card.getByText('产品副本',{exact:true}).waitFor();
  assert.equal(await previous.count(),0);
  assert.equal(await recent.count(),0);
  await close(modal);
  await file.click();await recentTrigger.press('ArrowRight');
  assert.deepEqual((await recentItems.allTextContents()).sort(),['产品副本','product','清空最近记录'].sort());
  console.log('开始界面及文件菜单右键移除、取消、当前工程保留和刷新通过');
  await clearRecent.click();
  await recents.waitFor({state:'hidden'});
  assert.equal(page.url(),direct);
  assert.deepEqual(await read(),active);
  assert.deepEqual(await catalog(),before);
  await page.reload();await ready.waitFor();
  await file.click();await recentTrigger.press('ArrowRight');
  await recents.getByText('暂无最近的工程').waitFor();
  assert.ok(await clearRecent.isDisabled());
  await file.click();
  await click('open-welcome');await page.locator('#welcome-none').waitFor();
  assert.equal(await page.locator('#welcome-recent-items button').count(),0);
  await click('welcome-open');
  const all=page.locator('#open-project-dialog');
  await all.getByText(title,{exact:true}).waitFor();
  await all.getByText('建模测试',{exact:true}).click();
  await page.waitForURL(modeling);await ready.waitFor();
  await file.click();await recentTrigger.press('ArrowRight');
  await recents.getByText('建模测试',{exact:true}).waitFor();
  assert.deepEqual(await recentItems.allTextContents(),['建模测试','清空最近记录']);
  console.log('清空最近记录、刷新后保持空列表、保留全部工程与重新打开通过');

  // Exercise the Windows caption path without opening a native desktop menu.
  await page.addInitScript(()=>{
    window.arachneDesktop={openTitleMenu(){throw Error('文件菜单应在工作台内打开');},notifyProject(){},fileCommand(){}};
  });
  await page.reload();await ready.waitFor();
  await file.click();
  await page.getByRole('button',{name:'显示工程目录',exact:true}).waitFor();
  await recentTrigger.press('ArrowRight');
  await recents.getByText('建模测试',{exact:true}).waitFor();
  await currentRow.click({button:'right',force:true});await removeEntry.click();
  await recents.waitFor({state:'hidden'});
  await click('open-welcome');await page.locator('#welcome-none').waitFor();
  assert.equal(page.url(),modeling);
  assert.deepEqual(await catalog(),before);
  console.log('模拟 Windows 标题栏移除最后一条记录通过');
  await page.goto(direct);await ready.waitFor();
  await canvas.click();
  // Inspect the actual render camera. Outliner rows survive even if the
  // projection clips every object after deletion.
  await page.evaluate(async()=>{
    const {Scene}=await import('three'),after=Scene.prototype.onAfterRender;
    Scene.prototype.onAfterRender=function(renderer,scene,camera,...args){
      after.call(this,renderer,scene,camera,...args);
      if(renderer.domElement.parentElement?.dataset.meshes!=='0')return;
      const grid=scene.getObjectByName('Viewport grid'),objects=[];
      if(!grid)return;
      scene.traverseVisible(child=>{
        const target=child.userData.sceneHelperTarget;
        if(target&&child.position.clone().setFromMatrixPosition(child.matrixWorld)
          .project(camera).toArray().every(v=>Math.abs(v)<=1))objects.push(target.kind);
      });
      window.emptyFrame={grid:grid.visible,eye:camera.position.toArray(),objects:objects.sort()};
    };
  });
  await change('mesh-edit',()=>canvas.press('Delete'));
  await page.waitForFunction(()=>window.emptyFrame?.objects.length===2);
  const frame=await page.evaluate(()=>window.emptyFrame);
  assert.ok(frame.grid);
  assert.deepEqual(frame.objects,['camera','light']);
  const viewportBox=await canvas.boundingBox();
  await page.mouse.move(viewportBox.x+viewportBox.width/2,viewportBox.y+viewportBox.height/2);
  await page.mouse.down({button:'middle'});
  await page.mouse.move(viewportBox.x+viewportBox.width*.6,viewportBox.y+viewportBox.height*.55,{steps:4});
  await page.mouse.up({button:'middle'});
  await page.waitForFunction(eye=>window.emptyFrame.eye.some((v,i)=>Math.abs(v-eye[i])>.1),frame.eye);
  const distance=await page.evaluate(()=>Math.hypot(...window.emptyFrame.eye));
  await page.mouse.wheel(0,500);
  await page.waitForFunction(d=>Math.hypot(...window.emptyFrame.eye)>d+.1,distance);
  console.log('删除最后一个网格后，地面网格、相机、主光及旋转和缩放通过');
  assert.deepEqual(errors,[]);
  console.log('开始界面通过首次启动、模板、新建、指定工程、会话恢复、文件入口、窄屏和失效链接检查');
}finally{
  await browser?.close();
  if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
}
