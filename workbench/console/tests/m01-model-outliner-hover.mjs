import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const initial=await read(),owner=initial.paint.sceneCollections.collections.find(c=>!c.parentId).id;
  const add=(id,parentId,name)=>({op:'sceneCollections',action:'add',parentId,id,name});
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:initial.revision,operations:[
      add('incoming',owner,'待移动集合'),add('below','incoming','自己的子集合'),
      add('target',owner,'接收集合'),add('leaf','target','内层目标')
    ]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const original=await read();
  await a.load(project);
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const status=page.locator('.editor-scene-status:visible').first();
  const collection=id=>tree.locator('[data-scene-collection-id="'+id+'"]');
  const name=id=>collection(id).locator('.editor-layer-name');
  const target=collection('target'),fold=target.locator('button.outline-disclosure');
  const object=tree.locator('[data-scene-object-id]:visible .editor-layer-name').first();
  const active=()=>tree.locator('[data-scene-object-id][data-active-object]').getAttribute('data-scene-object-id');
  const shot=async key=>{
    if(process.env.ARACHNE_UV_PROOF)await tree.locator('xpath=ancestor::*[contains(@class,"editor-area")][1]').screenshot({path:process.env.ARACHNE_UV_PROOF+'-hover-'+key+'.png'});
  };
  const start=async source=>{await source.hover();await page.mouse.down();};
  const over=async locator=>{
    const rect=await locator.boundingBox();
    await page.mouse.move(rect.x+100,rect.y+rect.height/2,{steps:10});
    await page.mouse.move(rect.x+103,rect.y+rect.height/2);
  };
  const clean=async()=>{
    assert.equal(await tree.locator('[data-outline-dragging],[data-outline-drop]').count(),0);
    assert.equal((await read()).revision,original.revision);
  };
  await object.click();
  const selected=await active();
  await start(name('incoming'));await over(collection('below'));await page.mouse.up();
  await clean();
  await fold.click();
  const hoverClosed=async source=>{
    await start(source);await over(target);
    assert.equal(await target.getAttribute('data-outline-drop'),'');
    await name('leaf').waitFor({timeout:3500});
    await shot('expanded');
    assert.equal(await target.getAttribute('data-outline-drop'),'');
    assert.match(await status.textContent(),/接收集合/);
  };
  await hoverClosed(object);
  await page.keyboard.press('Escape');await page.mouse.up();
  await clean();assert.equal(await fold.getAttribute('aria-expanded'),'false');
  assert.equal(await active(),selected);
  await hoverClosed(name('incoming'));
  await over(collection('leaf'));
  await shot('nested');
  assert.match(await status.textContent(),/内层目标/);
  await page.mouse.up();
  await until(async()=> (await read()).paint.sceneCollections.collections.find(c=>c.id==='incoming').parentId==='leaf','移动至内层');
  assert.equal(await active(),selected);
  await name('incoming').press('Control+z');
  await until(async()=> (await read()).revision===original.revision+2,'撤销移动');
  assert.deepEqual((await read()).paint.sceneCollections,original.paint.sceneCollections);
  assert.equal(await active(),selected);
  console.log('PASS M-01 hover opens collapsed collections, cancels cleanly and drops into a nested collection');
});
