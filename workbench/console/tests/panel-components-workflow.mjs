import assert from 'node:assert/strict';

export async function verifyPanelComponents({page,api,url,paint,origin,doc}){
  await page.locator('[data-area-mode=material]').click();
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  await viewport.waitFor({timeout:90000});
  await page.getByRole('button',{name:'选择图层内容 · 面板漆',exact:true}).first().click();
  const section=page.locator('[data-property-section=geometry-mask]:visible').first();
  if(await section.getAttribute('open')===null)await section.locator('summary').click();
  const open=()=>section.getByRole('button',{name:'连通块保护…'}).click();
  const status=viewport.locator('.material-tool output');
  await open();
  const area=await viewport.boundingBox();
  await page.mouse.click(area.x+area.width*.5,area.y+area.height*.5);
  assert.match(await status.textContent(),/已选 1 块/);
  await page.keyboard.press('Escape');
  assert.equal((await api(url)).revision,doc.revision);
  await section.getByRole('button',{name:'覆盖预检…'}).click();
  await status.filter({hasText:'4K ·'}).waitFor({timeout:60000});
  await page.mouse.click(area.x+area.width*.5,area.y+area.height*.5);
  assert.match(await status.textContent(),/已选 1/);
  await page.keyboard.press('Escape');
  assert.equal((await api(url)).revision,doc.revision);
  await open();
  await page.mouse.click(area.x+area.width*.5,area.y+area.height*.5);
  const uploadedMask=page.waitForResponse(r=>r.url().includes('/paint/assets?options='));
  await viewport.locator('.material-tool-apply').click();
  const result=await uploadedMask;
  assert.ok(result.ok(),(await result.text()).slice(0,240));
  const current=await api(url);
  const effect=current.paint.layers[0].maskEffects.at(-1);
  assert.equal(effect.blend,'multiply');
  assert.equal(current.revision,doc.revision+1);
  assert.ok(current.paint.assets[effect.asset]);
  async function colors(d){
    const response=await fetch(origin+paint+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:d.revision,resolution:256,format:'pbr8',uvGuide:true})});
    if(!response.ok)throw Error(await response.text());
    const frame=Buffer.from(await response.arrayBuffer());
    return [.25,.83].map(u=>frame[(256*128+Math.floor(256*u))*15]);
  }
  assert.deepEqual(await colors(current),[0,255]);
  const undone=await api(paint+'/undo',{revision:current.revision});
  assert.deepEqual(await colors(undone),[255,255]);
  const redone=await api(paint+'/redo',{revision:undone.revision});
  assert.deepEqual(await colors(redone),[0,255]);
  await page.reload();
  await viewport.waitFor({timeout:90000});
  assert.equal((await api(url)).paint.layers[0].maskEffects.at(-1).asset,effect.asset);
  await page.getByRole('button',{name:'选择图层内容 · 面板漆',exact:true}).first().click();
  if(await section.getAttribute('open')===null)await section.locator('summary').click();
  await section.getByRole('button',{name:'覆盖预检…'}).click();
  await status.filter({hasText:'4K ·'}).waitFor({timeout:60000});
  await page.keyboard.press('Escape');
  assert.equal((await api(url)).revision,redone.revision);
  const png=await fetch(origin+paint+'/assets/'+effect.asset);
  assert.ok(png.ok);
  const data=Buffer.from(await png.arrayBuffer()).toString('base64');
  const restored=await api(paint+'/undo',{revision:redone.revision});
  const grouped=await api(paint+'/commands',{revision:restored.revision,operations:[
    {op:'group',ids:[doc.paint.layers[0].id],patch:{name:'面板组'}}
  ]});
  const group=grouped.paint.layers.find(l=>l.kind==='group');
  const {document:protectedGroup}=await api(paint+'/assets',{revision:grouped.revision,name:current.paint.assets[effect.asset].name,
    placement:{componentMask:group.id},data});
  assert.deepEqual(await colors(protectedGroup),[0,255]);
  const duplicate=await api(paint+'/assets',{revision:protectedGroup.revision,name:current.paint.assets[effect.asset].name,
    placement:{componentMask:group.id},data});
  assert.equal(duplicate.document.revision,protectedGroup.revision);
  const beforeMask=await api(paint+'/undo',{revision:protectedGroup.revision});
  assert.deepEqual(await colors(beforeMask),[255,255]);
  await api(paint+'/undo',{revision:beforeMask.revision});
  await page.reload();
}
