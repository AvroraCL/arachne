import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=> (await fetch(url)).json();
  await a.load(project);
  await page.locator('.editor-area[data-editor=scene]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'纹理集',exact:true}).click();
  const sets=page.getByRole('group',{name:'纹理集材质槽'});
  const picker=a.editor.locator('select[aria-label="UV 纹理集"]');
  const focus=async name=>{
    const button=sets.getByRole('button',{name,exact:true});
    await button.click();
    await until(async()=>await button.getAttribute('aria-pressed')==='true'&&
      await picker.locator('option').first().textContent()===name,'活动材质 '+name);
  };
  const check=async(name,channel,count)=>{
    await until(async()=>await a.summary.isVisible()&&
      (await a.summary.textContent()).startsWith('UV '+channel+' ')&&
      await picker.evaluate(el=>el.selectedOptions[0]?.textContent)===name,'恢复 '+name+' UV '+channel);
    if(count!=null)assert.equal(await a.stage.getAttribute('data-uv-count'),String(count));
  };
  const svg=async()=>{
    const ready=page.waitForEvent('download');
    await a.menu('导出 UV 布局 SVG');
    const file=await ready;
    assert.equal(file.suggestedFilename(),'Signal-UV.svg');
    return readFile(await file.path(),'utf8');
  };
  const change=async act=>{
    const revision=(await read()).revision;
    await Promise.all([page.waitForResponse(r=>r.url()===url+'/viewport'&&r.request().method()==='POST'),act()]);
    await until(async()=>(await read()).revision===revision+1,'更新模型');
  };
  const writes=[];
  page.on('request',req=>{
    if(req.url()!==url+'/paint/mesh-edit'||req.method()!=='POST')return;
    const {operation,preview}=req.postDataJSON();
    if(operation&&!preview)writes.push([operation.type,operation.material,operation.set]);
  });
  await focus('Signal');await check('Signal',1);
  await a.editor.getByRole('button',{name:'固定当前贴图',exact:true}).click();
  await a.key('4');await a.key('a');
  await focus('Graphite');await check('Signal',1,153);
  const original=await svg(),start=await read();
  await change(()=>a.menu('复制为新 UV 通道'));await check('Signal',2,153);
  assert.ok(original===await svg());
  await a.menu('自动打包');
  const dialog=page.locator('.uv-atlas-dialog');
  await change(()=>dialog.locator('[type=submit]:enabled').click({timeout:30000}));
  await dialog.waitFor({state:'detached'});
  await check('Signal',2,153);
  const packed=await svg();
  assert.ok(original!==packed);
  assert.deepEqual(writes,[['uvCopy','Signal',1],['uvAtlas','Signal',1]]);
  const saved=await read();
  assert.deepEqual(saved.paint.uvTransfers,start.paint.uvTransfers);
  assert.deepEqual(saved.paint.layers,start.paint.layers);
  await focus('Porcelain');
  const undo=()=>change(()=>a.key('Control+z')),redo=()=>change(()=>a.key('Control+Shift+z'));
  await undo();await check('Signal',2,153);assert.ok(original===await svg());
  await undo();await check('Signal',1,153);
  assert.deepEqual((await read()).source.files,start.source.files);
  await redo();await check('Signal',2,153);
  await redo();await check('Signal',2,153);
  assert.ok(packed===await svg());

  await a.slot('Porcelain');await check('Porcelain',1);
  await page.reload({waitUntil:'domcontentloaded'});await check('Porcelain',1);
  await a.slot('Signal');await check('Signal',2);
  assert.ok(packed===await svg());
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-channel-return.png'});
  await undo();await check('Signal',2);
  await undo();await check('Signal',1);
  await a.slot('Porcelain');await redo();await check('Porcelain',1);
  await a.slot('Signal');await check('Signal',2);
  await redo();await check('Signal',2);
  assert.ok(packed===await svg());
  assert.deepEqual((await read()).source.files,saved.source.files);
  console.log('PASS M-01 secondary UV channels survive packing, cross-material undo, redo, reopen and SVG export');
});
