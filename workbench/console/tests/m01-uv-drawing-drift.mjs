import assert from 'node:assert/strict';
import {decodeMesh,meshMime} from '../public/mesh-wire.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const request=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,preview:true,uvMaterial:'Porcelain',uvSet:0})
  });
  assert.ok(request.ok);
  const original=await request.json(),{layout}=original;
  const first=layout[0];
  const centers=[];
  for(let i=0;i<first.corners.length;i+=3){
    const [a,b,c]=first.corners.slice(i,i+3).map(j=>first.vertices[j]);
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]));
    centers.push({area,u:(a[0]+b[0]+c[0])/3,v:(a[1]+b[1]+c[1])/3});
  }
  const {u,v}=centers.sort((a,b)=>b.area-a.area)[0];
  const read=async()=>(await fetch(base+'/api/projects/'+project)).json();
  const choose=async key=>{
    await a.key(key);await a.key('Home');
    const box=await a.editor.getByLabel('UV 画布').boundingBox();
    await page.mouse.click(box.x+u*box.width,box.y+v*box.height);
    console.log('Selected',await a.summary.textContent());
    await a.menu('所选 UV 转绘制选区');
  };
  const menu=name=>page.getByRole('menuitem',{name,exact:true}).click({timeout:6000});
  const board=page.locator('.editor-area[data-editor=image]:visible').first();
  const [reply]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postDataJSON()?.uvMaterial==='Porcelain'),
    a.load(project)
  ]);
  assert.equal(reply.headers()['content-type'],meshMime);
  const packet=await reply.body();
  const unpacked=decodeMesh(Uint8Array.from(packet).buffer);
  assert.deepEqual(JSON.parse(JSON.stringify(unpacked)),original);
  const jsonLength=Buffer.byteLength(JSON.stringify(original));
  assert.ok(packet.byteLength<jsonLength);
  console.log('M-01 editable UV layout',jsonLength,'→',packet.byteLength);
  await choose('4');
  let meshReads=0;
  page.on('request',r=>{
    if(r.url().endsWith('/paint/mesh-edit')&&r.postDataJSON()?.preview)meshReads++;
  });
  await menu('按所选 UV 新建画板');
  try{await board.locator('img.document-uv-guide').waitFor({timeout:12000});}
  catch(e){console.log((await page.locator('body').innerText()).slice(-450));throw e;}
  assert.equal(meshReads,0,'selected UV should not download the mesh again');
  const created=await read();
  const [[id,image]]=Object.entries(created.paint.imageDocuments);
  const [saved]=image.selections;
  assert.equal(created.revision,doc.revision+1);
  assert.equal(image.selections.length,1);
  assert.ok(saved.regions.length);
  console.log('Saved',saved.name,saved.rect);
  await board.getByLabel('图像文档画布').focus();
  await page.keyboard.press('Alt+Backspace');
  await until(async()=>(await read()).revision===created.revision+1,'选区填色');
  const painted=(await read()).paint.imageDocuments[id];
  const [stroke]=painted.layers[0].strokes;
  console.log('Filled',Object.keys(stroke),stroke.rect);
  assert.deepEqual(stroke.rect,saved.rect);
  assert.deepEqual(stroke.regions,saved.regions);
  const overlay=board.locator('img.document-uv-guide');
  const getWire=()=>overlay.evaluate(async e=>{await e.decode();return (await fetch(e.src)).text();});
  const wire=await getWire();
  const edit=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operation:{type:'uvEdit',material:'Porcelain',
      keepPaint:false,changes:[{node:first.node,primitive:first.primitive,
        points:first.vertices.map(([u,v],i)=>[i,u*.8+.1,v*.8+.1])}]}})
  });
  if(!edit.ok)throw Error(await edit.text());
  const changed=await read();
  assert.notEqual(created.source.uvSha256,changed.source.uvSha256);
  assert.deepEqual(changed.paint.imageDocuments[id],painted);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click();
  await overlay.waitFor({timeout:12000});
  const moved=await getWire();
  assert.ok(wire!==moved);
  const notice=board.locator('.document-uv-guide-notice');
  console.log('current',await notice.textContent());
  assert.match(await notice.textContent(),/UV 已变化/);
  const dialogs=[];
  let accept=false;
  page.on('dialog',async d=>{dialogs.push(d.message());if(accept)await d.accept();else await d.dismiss();});
  await board.getByRole('button',{name:'应用至材质',exact:true}).click();
  await until(async()=>dialogs.length||(await read()).revision!==changed.revision,'绑定或提醒');
  assert.match(dialogs[0],/当前 UV 布局不同/);
  assert.equal((await read()).revision,changed.revision);
  const options=board.getByRole('button',{name:'UV 参考选项'});
  const chooseReference=async name=>{
    await options.click();
    await page.getByRole('menuitem',{name,exact:true}).click();
  };
  await chooseReference('按原选面另存新选区');
  await until(async()=>(await read()).revision===changed.revision+1,'追加选区');
  const updated=(await read()).paint.imageDocuments[id];
  assert.equal(updated.selections.length,2);
  const [old,refreshed]=updated.selections;
  assert.deepEqual(old,saved);
  assert.notEqual(refreshed.name,saved.name);
  assert.deepEqual(updated.layers,painted.layers);
  console.log('Refresh',refreshed.rect);
  refreshed.rect.forEach((x,i)=>assert.ok(Math.abs(x-(saved.rect[i]*.8+.1))<1e-6));
  await board.getByLabel('图像文档画布').focus();
  await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
  await until(async()=>(await read()).paint.imageDocuments[id].selections.length===1,'撤销追加选区');
  const restored=await read();
  assert.deepEqual(restored.paint.imageDocuments[id],painted);
  console.log('PASS original faces mapped, old pixels and selection intact, undo');
  await chooseReference('当前 UV 线稿');
  await overlay.waitFor({timeout:12000});
  await getWire();
  assert.match(await notice.textContent(),/UV 已变化/);
  await chooseReference('以当前 UV 为画板基准');
  await until(()=>dialogs.length===2,'确认取消');
  assert.match(await notice.textContent(),/UV 已变化/);
  accept=true;
  await chooseReference('以当前 UV 为画板基准');
  await until(async()=>!(await notice.textContent()).includes('UV 已变化'),'更新基准');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click();
  await overlay.waitFor({timeout:12000});await getWire();
  assert.doesNotMatch(await notice.textContent(),/UV 已变化/);
  const current=await read();
  assert.equal(current.revision,restored.revision);
  assert.deepEqual(current.paint.imageDocuments[id],painted);
  console.log('PASS warning, dismiss, update local reference, reopen, artwork unchanged');
});
