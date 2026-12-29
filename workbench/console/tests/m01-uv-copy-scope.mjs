import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {withUVBrowser,editUVInTwoViews} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  await a.load(project);
  const initial=await read();
  const {areas,view,peer,edgeCount,edges,count}=await editUVInTwoViews(page,a,until);

  const state=async()=>[await view.getAttribute('data-object-selection'),await view.getAttribute('data-active-object'),await view.getAttribute('data-element-count'),await a.summary.textContent(),await edgeCount()];
  const download=async()=>{
    await a.menu('导出所选 UV');
    const ready=page.waitForEvent('download');
    await page.getByRole('menuitem',{name:'线稿 SVG',exact:true}).click();
    const file=await ready;
    assert.equal(file.suggestedFilename(),'Porcelain-UV-selection.svg');
    return readFile(await file.path(),'utf8');
  };
  const svg=await download();
  const original=await state();
  await Promise.all([page.waitForResponse(r=>r.url()===url+'/viewport'&&r.request().method()==='POST'),a.menu('复制为新 UV 通道')]);
  await until(async()=>/^UV 2/.test(await a.summary.textContent())&&await view.isVisible()&&await peer.isVisible()&&await areas.first().getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'复制 UV 2');
  const shot=async name=>{if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-'+name+'.png'});};
  await until(async()=>await count()===600&&await edgeCount()===edges,'保持面选区');
  const copied=await state();
  assert.deepEqual(copied,original.map((v,i)=>i===3?v.replace('UV 1','UV 2'):v));
  await shot('copied');
  assert.equal(await download(),svg);
  const travel=async(key,expected)=>{
    await Promise.all([page.waitForResponse(r=>r.url()===url+'/viewport'&&r.request().method()==='POST'),a.key(key)]);
    await until(async()=>await count()===600&&await edgeCount()===edges,'恢复双视口');
    assert.deepEqual(await state(),expected);
    assert.equal(await download(),svg);
  };
  await travel('Control+z',original);
  await travel('Control+Shift+z',copied);
  assert.equal((await read()).revision,initial.revision+3);
  await page.reload({waitUntil:'domcontentloaded'});
  await until(async()=>await view.isVisible()&&await peer.isVisible()&&/^UV /.test(await a.summary.textContent()),'重开工程');
  await shot('copy-reloaded');
  assert.equal(await view.getAttribute('data-object-selection'),'[2,3]');
  assert.equal(await view.getAttribute('data-active-object'),'3');
  assert.equal(await peer.getAttribute('data-object-selection'),'[2]');
  assert.match(await a.summary.textContent(),/^UV 2/);
  console.log('PASS M-01 double viewport UV copies preserve active owners, channel and selected SVG across undo and redo');
});
