import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const initial=await read();
  const parent=initial.paint.sceneCollections.collections.find(c=>!c.parentId);
  const targetId='drag-target';
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:initial.revision,operations:[{op:'sceneCollections',action:'add',parentId:parent.id,id:targetId,name:'跨层移动'}]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const original=await read();
  await a.load(project);
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const rows=tree.locator('[data-scene-object-id]:visible');
  const ids=await rows.evaluateAll(rows=>rows.slice(0,3).map(row=>Number(row.dataset.sceneObjectId)));
  const name=id=>tree.locator('[data-scene-object-id="'+id+'"] .editor-layer-name');
  const target=tree.locator('[data-scene-collection-id="'+targetId+'"]');
  const active=async()=>Number(await view.getAttribute('data-active-object'));
  const selection=async()=>JSON.parse(await view.getAttribute('data-object-selection'));
  const shot=async key=>{
    if(process.env.ARACHNE_UV_PROOF)await tree.screenshot({path:process.env.ARACHNE_UV_PROOF+'-drag-'+key+'.png'});
  };
  const moveOver=async(source,to)=>{
    await source.hover();await page.mouse.down();
    const rect=await to.boundingBox();
    await page.mouse.move(rect.x+100,rect.y+rect.height/2,{steps:12});
    await page.mouse.move(rect.x+102,rect.y+rect.height/2);
  };
  const waitRevision=async delta=>until(async()=>{
    const doc=await read();return doc.revision===original.revision+delta&&doc;
  },'集合修改 '+delta);
  const [first,second,third]=ids;
  await name(first).click();await name(second).click({modifiers:['Shift']});
  const pair=await selection();
  assert.deepEqual(pair,[first,second]);
  await moveOver(name(third),target);await shot('pending');
  assert.equal(await target.getAttribute('data-outline-drop'),'');
  await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await tree.locator('[data-outline-dragging],[data-outline-drop]').count(),0);
  assert.deepEqual(await selection(),pair);
  assert.equal(await active(),second);
  assert.equal((await read()).revision,original.revision);
  await moveOver(name(third),target);await page.mouse.up();
  await waitRevision(1);await until(()=>target.locator('button.outline-disclosure').isVisible(),'新增子级');
  await shot('single');
  assert.deepEqual(await selection(),[third],'a completed drag of an unselected mesh must not leave the previous group active');
  assert.equal(await active(),third);
  await target.locator('.editor-layer-name').press('Control+z');
  assert.deepEqual((await waitRevision(2)).paint.sceneCollections,original.paint.sceneCollections);
  await until(async()=>!await target.locator('button.outline-disclosure').isVisible(),'撤销移动');
  assert.deepEqual(await selection(),[third]);
  await name(first).click();await name(second).click({modifiers:['Shift']});
  await moveOver(name(first),target);await shot('multi');
  await page.mouse.up();
  const moved=await waitRevision(3);
  assert.equal(Object.values(moved.paint.sceneCollections.members).filter(id=>id===targetId).length,2);
  assert.deepEqual(await selection(),pair);assert.equal(await active(),second);
  await name(first).press('Control+z');
  assert.deepEqual((await waitRevision(4)).paint.sceneCollections,original.paint.sceneCollections);
  assert.deepEqual(await selection(),pair);assert.equal(await active(),second);
  await name(first).press('Control+Shift+z');
  assert.deepEqual((await waitRevision(5)).paint.sceneCollections,moved.paint.sceneCollections);
  assert.deepEqual(await selection(),pair);assert.equal(await active(),second);
  console.log('PASS M-01 cancelled and completed cross-collection drags, active selection, undo and redo');
});
