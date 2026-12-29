import assert from 'node:assert/strict';
import {withUVBrowser,editUVInTwoViews} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  await a.load(project);
  await a.menu('复制为新 UV 通道');
  await until(async()=>/^UV 2/.test(await a.summary.textContent()),'第二 UV 通道');
  const initial=await read();
  const {view,peer,row,edgeCount,edges,count}=await editUVInTwoViews(page,a,until);
  const eye=id=>row(id).locator('.editor-eye-visibility').click();
  const atlas=page.locator('.uv-atlas-dialog');
  const submit=atlas.locator('[type=submit]'),all=atlas.locator('[name=allUV]');
  const close=()=>atlas.getByRole('button',{name:'取消'}).click();
  const output=atlas.locator('output');
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-scope-'+name+'.png'});
  };
  const preview=[];
  page.on('request',req=>{
    if(req.url()!==url+'/paint/mesh-edit'||req.method()!=='POST')return;
    const {operation,preview:dry}=req.postDataJSON();
    if(operation?.type==='uvAtlas'&&dry)preview.push(operation);
  });
  await eye(3);
  await until(async()=>await count()===300,'隐藏物体退出选区');
  await a.key('Alt+a');
  assert.equal(await count(),0);
  for(const name of ['自动打包','自动展开']){
    const n=preview.length;
    await a.menu(name);
    await atlas.waitFor({state:'visible'});
    assert.ok(await submit.isDisabled());
    assert.ok(!await all.isChecked());
    assert.match(await output.textContent(),/未选中/);
    await shot('empty-'+name);
    assert.equal(preview.length,n);
    await all.check();
    await atlas.locator('[type=submit]:enabled').waitFor({timeout:25000});
    assert.equal(preview.at(-1).selection,undefined);
    assert.match(await atlas.locator('.uv-atlas-warning').textContent(),/隐藏/);
    await shot('all-'+name);
    await all.uncheck();
    assert.ok(await submit.isDisabled());await close();
  }
  assert.equal((await read()).revision,initial.revision);
  assert.equal(preview.length,2);
  const layout=async()=>{
    const res=await fetch(url+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,preview:true,uvMaterial:'Porcelain',uvSet:1})});
    assert.ok(res.ok);
    return (await res.json()).layout;
  };
  const before=await layout();
  await a.key('a');
  assert.equal(await count(),300);
  await a.key('p');
  const pins=await a.pins();assert.ok(pins>0);
  await a.menu('自动打包');
  assert.ok(await atlas.locator('[name=protect]').isChecked());
  assert.match(await output.textContent(),/均含固定点/);
  assert.ok(await submit.isDisabled());assert.equal(preview.length,2);
  await close();
  await a.key('Alt+p');assert.equal(await a.pins(),0);
  await a.menu('自动展开');
  await atlas.locator('[type=submit]:enabled').waitFor({timeout:25000});
  const scope=preview.at(-1).selection;
  const targets=scope.flatMap((ids,i)=>ids.length?[before[i].node]:[]);
  assert.deepEqual([...new Set(targets)],[2]);
  console.log('PASS M-01 only unpinned visible owners move',await output.textContent());
  await shot('visible');
  const update=action=>Promise.all([page.waitForResponse(r=>r.url()===url+'/viewport'&&r.request().method()==='POST'),action()]);
  const restored=async step=>{
    await until(async()=>await view.isVisible()&&await peer.isVisible()&&await count()===300&&
      await view.getAttribute('data-element-count')==='300'&&await edgeCount()===edges,step+' 恢复主视口面与第二视口边');
    await shot(step);
    assert.equal(await view.getAttribute('data-object-selection'),'[2]');
    assert.equal(await peer.getAttribute('data-object-selection'),'[2]');
    assert.equal(await view.getAttribute('data-active-object'),'2');
    assert.match(await row(3).locator('.editor-eye-visibility').getAttribute('aria-label'),/^显示/);
  };
  await update(()=>submit.click());await atlas.waitFor({state:'detached'});
  await until(async()=>(await read()).revision===initial.revision+1,'写入局部 UV');
  const after=await layout();
  assert.notDeepEqual(after,before);
  for(const [i,part] of before.entries())if(part.node!==2)assert.deepEqual(after[i],part);
  await restored('applied');
  await update(()=>a.key('Control+z'));
  await until(async()=>(await read()).revision===initial.revision+2,'撤销局部 UV');
  assert.deepEqual((await read()).source.files,initial.source.files);
  await restored('undo');
  await update(()=>a.key('Control+Shift+z'));
  await restored('redo');
  assert.deepEqual(await layout(),after);
  await eye(3);
  await until(async()=>await count()===600,'重新显示另一物体及其面选区');
  console.log('PASS M-01 synced pack and unwrap require explicit whole texture scope, hidden and pinned owners stay put');
});
