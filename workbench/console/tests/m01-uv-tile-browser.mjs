import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

// An isolated copy of M-01 with the original Porcelain stencil on 1012.
// Different base vs local sizes make a one-pixel nudge observable.
await withUVBrowser(async({base,project,page,a,until})=>{
  const artwork=Object.values((await (await fetch(base+'/api/projects/'+project)).json()).paint.assets).find(a=>a.name.includes('M-01'));
  console.log('Using M-01 original',artwork.name);
  const setResolution=await fetch(base+'/api/projects/'+project+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({
    revision:(await (await fetch(base+'/api/projects/'+project)).json()).revision,
    operations:[{op:'textureLayout',layout:{Porcelain:{size:8192,tiles:[{number:1012,size:4096,asset:artwork.id}]}}}]})});
  if(!setResolution.ok)throw Error((await setResolution.text()).slice(0,180));
  const doc=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const edit=async data=>{
    const revision=(await doc()).revision;
    const r=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({revision,...data})});
    if(!r.ok)throw Error((await r.text()).slice(0,190));
    return r.json();
  };
  const readLayout=async()=> (await edit({preview:true,uvMaterial:'Porcelain',uvSet:0})).layout;
  // Keep one small chart set in 1001 so the shared stack remains registered.
  const parts=await readLayout();
  const changes=parts.map(part=>({
    node:part.node,primitive:part.primitive,points:part.vertices.map(([u,v],i)=>part===parts.at(-1)?[i,.45+.1*u,.45+.1*v]:[i,u+1,v-1])
  }));
  await edit({operation:{type:'uvEdit',material:'Porcelain',udim:true,changes}});
  const initialLayout=await readLayout();
  const paintBefore=(await doc()).paint;
  await a.load(project);
  const revision=async()=>(await doc()).revision,initial=await revision();
  await a.menu('移动 UV 时保持涂装');
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const openMenu=label=>a.editor.locator('.uv-toolbar button:visible').filter({hasText:label}).first().click();
  await a.key('n');
  await a.editor.getByRole('tab',{name:'检查'}).click();
  const outside=a.editor.locator('button.uv-issue').filter({hasText:'超出贴图'});
  await a.editor.getByText(/2 张瓦片.*平均 .*px\/m/).waitFor({state:'visible'});
  assert.equal(await outside.locator('span').textContent(),'0');
  await a.key('n');
  const selectTile=async()=>{
    await a.key('Home');await a.key('Alt+a');
    await openMenu('视图');await item('定位瓦片').click();await item('UDIM 1012').click();
    await openMenu('选择');await item('选择瓦片 1012 内的岛').click();
    assert.match(await a.summary.textContent(),/75 \/ 78/);
    await openMenu('视图');await item('实际大小').click();
    const status=a.editor.locator('.editor-status-text').first();
    assert.match(await status.textContent(),/^100%.*UDIM 1012.*4096 × 4096/);
    await a.key('f');
  };
  await a.key('Home');
  await openMenu('视图');await item('定位瓦片').click();await item('UDIM 1012').click();
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  const point=initialLayout.flatMap(p=>p.vertices).find(([x,y])=>x>1.2&&x<1.4&&y>-.8&&y<-.6);
  await a.key('1');await a.key('Alt+a');
  const x=box.x+point[0]*box.width,y=box.y+point[1]*box.height;
  await page.mouse.click(x,y);
  assert.match(await a.summary.textContent(),/顶点 1 \/ /);
  await a.key('Shift+w');
  const align=page.locator('.arrange-dialog[open]');
  await align.waitFor({state:'visible'});
  const alignment=await align.locator('output').textContent();
  await align.getByRole('button',{name:'取消'}).click();
  await a.key('n');
  await a.editor.getByRole('tab',{name:'图像',exact:true}).click();
  const pixels=a.editor.getByRole('checkbox',{name:'像素坐标'});
  await pixels.check();
  const center=a.editor.locator('input[aria-label="中心 U"]');
  const u=Number(await center.inputValue());
  await a.key('n');
  await page.mouse.move(x+1,y);
  const pointer=await a.editor.locator('.uv-coordinates').textContent();
  console.log('M-01 1012 align:',alignment,'center U:',u,'pointer:',pointer);
  assert.match(alignment,/移动 1 个顶点/);
  assert.ok(u>0&&u<4096);
  assert.match(pointer,/1012/);
  assert.ok(Math.abs(parseInt(pointer.split('1012').at(-1).trim())-u)<100);
  assert.equal(await revision(),initial);
  await selectTile();
  let prompts=0;
  const confirm=async d=>{
    assert.match(d.message(),/1012.*共享涂装/);
    if(++prompts===1)await d.dismiss();else await d.accept();
  };
  page.on('dialog',confirm);
  const status=()=>a.editor.locator('.uv-notice').textContent();
  await a.key('ArrowRight');
  assert.match(await status(),/已取消 UV 修改/);
  assert.equal(await revision(),initial);
  async function saveAndUndo(label,save,check){
    const rev=await revision();
    const response=page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postData().includes('changes'),{timeout:30000});
    await save();
    const result=await response;
    if(!result.ok())throw Error((await result.text()).slice(0,300));
    await until(async()=>await revision()===rev+1,label);
    const paintAfter=(await doc()).paint;
    assert.notEqual(paintAfter.textureLayout.Porcelain.tiles[0].asset,artwork.id);
    assert.ok(paintAfter.uvTransfers.some(x=>x.tileMaterial==='Porcelain'&&x.tile===1012));
    assert.ok(!paintAfter.uvTransfers.some(x=>x.material==='Porcelain'));
    if(check)await check(await readLayout());
    await until(async()=>/^UV 1/.test(await a.summary.textContent())&&!(await status()).includes('正在更新'),label+' 已保存');
    await delay(350);
    await a.key('Control+z');await until(async()=>await revision()===rev+2,'单步撤销');
    assert.deepEqual(await readLayout(),initialLayout);
    assert.deepEqual((await doc()).paint.textureLayout,paintBefore.textureLayout);
    await until(async()=>/^UV 1/.test(await a.summary.textContent()),label+' 已撤销');
    console.log('PASS M-01 1012 '+label+' + 4K paint + undo');
  }
  await saveAndUndo('nudge',()=>a.key('ArrowRight'),layout=>{
    const distance=layout[0].vertices[0][0]-initialLayout[0].vertices[0][0];
    assert.ok(Math.abs(distance*4096-1)<.001);
  });
  await selectTile();
  await a.key('n');
  const initialU=Number(await center.inputValue());
  assert.ok(initialU>0&&initialU<4096);
  await saveAndUndo('local pixel input',async()=>{
    await center.fill((initialU+1).toFixed(2));await center.press('Enter');
  },layout=>{
    const distance=layout[0].vertices[0][0]-initialLayout[0].vertices[0][0];
    assert.ok(Math.abs(distance*4096-1)<.01);
    assert.deepEqual(layout.at(-1),initialLayout.at(-1));
  });
  await a.key('n');
  await selectTile();await a.menu('松弛 UV');
  const dialog=page.locator('.uv-relax-dialog[open]');
  await dialog.locator('table').waitFor({state:'visible',timeout:20000});
  assert.match(await dialog.textContent(),/1012.*共享涂装/);
  await saveAndUndo('relax',()=>dialog.locator('[type=submit]').click());
  await selectTile();
  await a.key('Alt+v');
  await until(async()=>/V 预览缝合/.test(await status()),'查找接缝');
  await a.key('v');
  await dialog.waitFor({state:'visible',timeout:3000});
  assert.match(await dialog.textContent(),/1012.*共享涂装/);
  await saveAndUndo('stitch',()=>dialog.locator('[type=submit]').click());
  assert.equal(prompts,2);
  page.off('dialog',confirm);
});
