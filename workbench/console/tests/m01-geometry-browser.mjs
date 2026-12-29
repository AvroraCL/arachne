import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  page.setDefaultTimeout(8000);
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const search=page.getByRole('searchbox',{name:'搜索物体',exact:true});
  await search.fill('陶瓷白上盖');
  await tree.locator('[data-scene-object-id]:visible .editor-layer-name').filter({hasText:'陶瓷白上盖'}).first().click();
  await page.getByRole('button',{name:'物体',exact:true}).first().click();
  await page.getByRole('menuitem',{name:'形变与简化'}).hover();
  await page.getByRole('menuitem',{name:'几何节点',exact:true}).click();
  const dialog=page.locator('dialog:visible').filter({has:page.locator('.geometry-editor')});
  const stage=dialog.locator('.shader-stage'),panel=dialog.locator('.gn-inspect');
  const status=dialog.locator('[role=alert]');
  await stage.waitFor();
  await until(async()=>/预览失败|组输出/.test(await status.innerText()),'初次预览');
  if(process.env.ARACHNE_GEOMETRY_PROOF)await page.screenshot({path:process.env.ARACHNE_GEOMETRY_PROOF});

  assert.match(await panel.innerText(),/3 实例/);

  const card=type=>stage.locator('.shader-node[data-type='+type+']');
  const action=name=>dialog.getByRole('button',{name,exact:true});
  const wait=async text=>until(async()=> (await panel.innerText()).includes(text),'检查节点 '+text);
  async function drag(from,to){
    const center=async b=>{const {x,y,width,height}=await b.boundingBox();return [x+width/2,y+height/2];};
    await page.mouse.move(...await center(from));await page.mouse.down();
    await page.mouse.move(...await center(to),{steps:6});await page.mouse.up();
  }
  const add=async name=>{
    await stage.press('Shift+a');
    const search=dialog.getByRole('searchbox',{name:'搜索节点'});
    await search.fill(name);await search.press('Enter');
  };
  const area=await stage.boundingBox();
  await page.mouse.move(area.x+4,area.y+4);await page.mouse.down();
  await page.mouse.move(area.x+area.width-3,area.y+area.height-3,{steps:4});await page.mouse.up();
  assert.equal(await stage.locator('.shader-node.selected').count(),3);
  await stage.click({position:{x:6,y:8}});
  await card('line').locator('input').first().fill('4');
  await wait('4 实例');
  await card('line').locator('.shader-node-title').click();
  await add('合并几何');
  assert.equal(await card('join').count(),1);
  await drag(card('source').locator('.shader-port'),card('join').locator('[data-input=other]'));
  await wait('5 实例');
  assert.equal(await stage.locator('path').count(),4);
  await card('join').locator('[data-input=other]').click({button:'right'});
  await until(async()=>/未连接/.test(await status.innerText()),'断开输入');
  await action('预览线性阵列').click();await wait('4 实例');
  await panel.locator('select').selectOption('1');
  assert.equal(await panel.locator('tr').count(),9);
  await action('返回最终输出').click();
  await action('撤销节点编辑').click();await wait('5 实例');
  await action('预览线性阵列').click();await wait('4 实例');
  assert.match(await status.innerText(),/中间预览/);
  if(process.env.ARACHNE_GEOMETRY_PROOF)await page.screenshot({path:process.env.ARACHNE_GEOMETRY_PROOF.replace('.png','-join.png')});
  const save=page.waitForRequest(req=>req.url().includes('/paint/mesh-edit')&&req.postDataJSON()?.preview===false);
  await dialog.locator('[type=submit]').click();assert.equal((await save).postDataJSON().geometryViewer,undefined);
  await dialog.waitFor({state:'hidden',timeout:30000});
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:45000});
  await search.fill('陶瓷白上盖');
  await until(async()=>await tree.locator('[data-scene-object-id]:visible').count()===5,'重新打开后保留 5 个实例');

  await tree.locator('[data-scene-object-id]:visible .editor-layer-name').filter({hasText:'陶瓷白上盖'}).first().click();
  await page.getByRole('button',{name:'物体',exact:true}).first().click();
  await page.getByRole('menuitem',{name:'修改器堆栈'}).click();
  await page.getByRole('button',{name:'几何节点',exact:true}).first().click();
  await wait('5 实例');
  assert.equal(await stage.locator('path').count(),4);
  await action('取消').click();
});
