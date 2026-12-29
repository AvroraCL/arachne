import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  const original=await read();
  const layout=async()=>{
    const response=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,preview:true,uvMaterial:'Porcelain',uvSet:0})});
    assert.ok(response.ok);
    return (await response.json()).layout;
  };
  const before=await layout();
  await a.load(project);
  await a.editor.locator('.uv-toolbar button:visible').filter({hasText:/^视图$/}).first().click();
  await page.getByRole('menuitem',{name:'固定当前贴图',exact:true}).click();
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const canvas=view.locator('canvas').first();
  const rows=page.getByLabel('场景物体列表',{exact:true}).locator('[data-scene-object-id]:visible');
  const visible=await rows.evaluateAll(list=>list.map(row=>Number(row.dataset.sceneObjectId)));
  const pair=visible.filter(id=>before.some(p=>p.node===id)).slice(0,2);
  assert.equal(pair.length,2);
  const parts=before.filter(p=>pair.includes(p.node));
  const faces=parts.reduce((total,p)=>total+(p.faces?new Set(p.faces).size:p.indices.length/3),0);
  const uvCount=async()=>Number(await a.stage.getAttribute('data-uv-count'));
  const meshCount=async()=>Number(await view.getAttribute('data-element-count'));
  const owners=async()=>JSON.parse(await view.getAttribute('data-object-selection'));
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-'+name+'.png'});
  };
  await rows.nth(visible.indexOf(pair[0])).locator('.editor-layer-name').click();
  await rows.nth(visible.indexOf(pair[1])).locator('.editor-layer-name').click({modifiers:['Shift']});
  assert.deepEqual(await owners(),pair);
  await canvas.hover();await canvas.press('Tab');
  await until(()=>page.getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'进入编辑模式');
  await canvas.press('3');await canvas.press('a');
  await a.editor.getByRole('button',{name:'同步选择',exact:true}).click();
  await shot('two-mesh');
  console.log('M-01 multi-object faces',pair,faces,await meshCount(),await a.summary.textContent());
  assert.equal(await uvCount(),faces,'the UV selection must include faces from both mesh owners');
  await a.key('Alt+a');
  assert.equal(await meshCount(),0);
  await a.key('a');
  await shot('two-uv');
  assert.equal(await uvCount(),faces,'UV select all includes every editable owner and no other mesh');
  assert.equal(await meshCount(),faces);
  assert.deepEqual(await owners(),pair);
  assert.equal(Number(await view.getAttribute('data-active-object')),pair.at(-1));
  assert.equal((await read()).revision,original.revision);
  await a.key('s');await a.key('0');await a.key('.');await a.key('9');
  const verify=async(key,delta,label)=>{
    // Wait for the new viewport request so the old overlay cannot satisfy the count.
    await Promise.all([page.waitForResponse(r=>r.url()===url+'/viewport'&&r.request().method()==='POST'),a.key(key)]);
    await until(async()=>(await read()).revision===original.revision+delta,'工程版本 '+label);
    await until(async()=>await uvCount()===faces&&await meshCount()===faces,label);
    assert.deepEqual(await owners(),pair);
    assert.equal(Number(await view.getAttribute('data-active-object')),pair.at(-1));
    await shot('written-'+delta);
  };
  await verify('Enter',1,'写回两件物体');
  const after=await layout(),changed=new Set();
  for(const [i,part] of after.entries()){
    if(!pair.includes(part.node))assert.deepEqual(part,before[i]);
    else if(JSON.stringify(part.vertices)!==JSON.stringify(before[i].vertices))changed.add(part.node);
  }
  assert.deepEqual(changed,new Set(pair));
  await verify('Control+z',2,'撤销两件物体');
  assert.deepEqual(await layout(),before);
  await verify('Control+Shift+z',3,'重做两件物体');
  assert.deepEqual(await layout(),after);
  console.log('PASS M-01 UV sync scopes writeback to the two edited owners, undo restores the original Porcelain layout');
});
