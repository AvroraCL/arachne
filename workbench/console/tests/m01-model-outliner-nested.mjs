import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const initial=await read();
  const {collections,members}=initial.paint.sceneCollections;
  const parent=collections.find(c=>!c.parentId);
  const source=Object.keys(members).find(name=>members[name]===parent.id);
  const display=initial.paint.objectNames?.[source]??source;
  const ids=[parent.id,'nested2','nested3','nested4'];
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:initial.revision,operations:ids.slice(1).map((id,i)=>({
      op:'sceneCollections',action:'add',parentId:ids[i],id,name:'第 '+(i+2)+' 层',objects:i===2?[source]:[]
    }))})});
  if(!prepare.ok)throw Error(await prepare.text());
  const original=await read();
  await a.load(project);
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const root=tree.locator('.editor-outline-root');
  const row=i=>tree.locator('[data-scene-collection-id="'+ids[i]+'"]');
  const fold=i=>row(i).locator('button.outline-disclosure');
  const name=tree.locator('[data-scene-object-id] .editor-layer-name').getByText(display,{exact:true});
  const expanded=async i=>await fold(i).getAttribute('aria-expanded')==='true';
  const shot=async key=>{
    if(process.env.ARACHNE_UV_PROOF)await tree.screenshot({path:process.env.ARACHNE_UV_PROOF+'-nested-'+key+'.png'});
  };
  await name.click();await shot('open');
  await tree.press('NumpadSubtract');await shot('one-level');
  assert.equal(await root.getAttribute('aria-expanded'),'true','Numpad - must close the deepest collection first');
  assert.equal(await expanded(3),false);
  assert.equal(await expanded(2),true);
  await tree.press('NumpadSubtract');
  assert.equal(await expanded(2),false);
  await tree.press('NumpadAdd');
  assert.equal(await expanded(2),true);
  assert.equal(await expanded(3),false);
  await tree.press('NumpadAdd');
  assert.equal(await name.isVisible(),true);
  await fold(1).press('Shift+ArrowLeft');
  assert.equal(await expanded(1),false);
  await page.keyboard.press('ArrowRight');
  assert.equal(await expanded(1),true);
  assert.equal(await expanded(2),false);
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await name.isVisible(),true);
  await fold(0).click({modifiers:['Shift']});
  assert.equal(await name.isVisible(),false);
  await tree.press('.');
  assert.equal(await name.isVisible(),true);
  assert.equal(await name.locator('..').evaluate(el=>document.activeElement===el),true);
  const check=row(1).locator('.outline-col-exclude');
  await check.uncheck();
  await until(async()=>await row(3).locator('.outline-col-exclude').isDisabled(),'继承上级集合排除');
  assert.equal(await check.evaluate(el=>document.activeElement===el),true);
  await shot('excluded');
  await page.keyboard.press('Space');
  await until(async()=>await row(3).locator('.outline-col-exclude').isEnabled(),'重新启用子集合');
  assert.deepEqual((await read()).paint.sceneCollections,original.paint.sceneCollections);
  console.log('PASS M-01 nested collections fold a single level, recurse, reveal and restore exclusions');
});
