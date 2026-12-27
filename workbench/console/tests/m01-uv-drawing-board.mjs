import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=>(await fetch(route)).json();
  const write=async (op,body)=>{
    const r=await fetch(route+'/paint/'+op,{method:'POST',
      headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!r.ok)throw Error((await r.text()).slice(0,400));
    return r.json();
  };
  const name='Porcelain';
  await write('commands',{operations:[{op:'textureLayout',layout:{
    Porcelain:{size:1024,tiles:[{number:1001,size:512},{number:1012,size:2048}]}
  }}]});
  const {layout:[first]}=await write('mesh-edit',{preview:true,uvMaterial:name,uvSet:0});
  await write('mesh-edit',{operation:{type:'uvEdit',material:name,udim:true,changes:[{
    node:first.node,primitive:first.primitive,points:first.vertices.map(([u,v],i)=>[i,u+1,v-1])
  }]}});
  const before=await read();
  const board=page.locator('.editor-area[data-editor=image]:visible').first();
  const overlay=board.locator('img.document-uv-guide');
  const verify=async(size,expected)=>{
    try{await overlay.waitFor({timeout:12000});}catch(e){
      console.log('drawing',await board.count(),Object.keys((await read()).paint.imageDocuments??{}));
      console.log((await page.locator('body').innerText()).slice(-500));throw e;
    }
    const info=await board.locator('.document-uv-guide-notice').textContent();
    const dimensions=await overlay.evaluate(async e=>{await e.decode();return [e.naturalWidth,e.naturalHeight];});
    console.log('board',info,dimensions);
    assert.deepEqual(dimensions,size);
    assert.match(info,expected);
  };
  await a.load(project);
  const reads=[];
  page.on('request',r=>{
    if(r.url().endsWith('/paint/mesh-edit')&&r.postDataJSON()?.preview)reads.push(r.postDataJSON());
  });
  const getWire=()=>overlay.evaluate(async e=>{await e.decode();return (await fetch(e.src)).text();});
  await a.menu('按 UV 新建画板');
  await page.getByRole('menuitem',{name:'UDIM 1012',exact:true}).click();
  await verify([2048,2048],/Porcelain.*UV 1.*1012/);
  const firstWire=await getWire();
  assert.deepEqual(reads,[],'new UV board must reuse the source edges');
  const created=await read();
  assert.equal(created.revision,before.revision+1);
  const [id]=Object.keys(created.paint.imageDocuments);
  const image=created.paint.imageDocuments[id];
  assert.equal(image.layers.length,1);
  assert.equal(image.layers[0].kind,'pixel');
  assert.equal(image.width,2048);
  assert.equal(image.height,2048);
  assert.deepEqual(created.paint.layers,before.paint.layers);
  assert.deepEqual(created.paint.textureSets,before.paint.textureSets);
  assert.deepEqual(created.paint.textureLayout,before.paint.textureLayout);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=drawing]:enabled').click();
  await verify([2048,2048],/Porcelain.*UV 1.*1012/);
  assert.ok(reads.some(r=>r.uvMaterial===name&&r.uvSet===0),'on reopen resolve against the saved mesh');
  assert.equal(await getWire()===firstWire,true,'live wire differs from reloaded layout');
  console.log('PASS immediate and reloaded UDIM 1012 SVG match');
  await board.getByLabel('图像文档画布').focus();
  await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
  await until(async()=>!(await read()).paint.imageDocuments?.[id],'撤销画板');
  console.log('PASS undo');
  const {layout:[piece]}=await write('mesh-edit',{preview:true,uvMaterial:'Signal',uvSet:0});
  await write('mesh-edit',{operation:{type:'assignMaterial',mode:'new',source:'Signal',node:piece.node,nodes:[piece.node],
    name:'Trial',color:'#354672'}});
  await a.load(project);
  await a.slot('Trial');
  const picker=a.editor.locator('.uv-texture-set select');
  const checkTrial=async()=>{
    await until(async()=>(await a.summary.textContent()).startsWith('UV 2'),'第二通道');
    assert.equal(await picker.inputValue(),'Trial');
  };
  await a.menu('复制为新 UV 通道');
  await checkTrial();
  const copy=await read();
  assert.ok(!copy.paint.textureSets?.Trial);
  reads.length=0;
  await a.menu('按 UV 新建画板');
  await verify([4096,4096],/Trial.*UV 2.*1001/);
  assert.deepEqual(reads,[],'new secondary UV board must reuse the source edges');
  const other=await read();
  assert.equal(other.revision,copy.revision+1);
  assert.deepEqual(other.paint.textureSets,copy.paint.textureSets);
  const dialog=page.waitForEvent('dialog',{timeout:5000}).then(async d=>{
    const msg=d.message();await d.dismiss();return msg;
  });
  await board.getByRole('button',{name:'应用至材质',exact:true}).click();
  assert.match(await dialog,/Trial.*UV 2.*Porcelain/);
  await board.getByRole('button',{name:'UV 参考选项'}).click();
  await page.getByRole('menuitem',{name:'原 UV 参考',exact:true}).click();
  await verify([1024,1024],/Trial.*原 UV/);
  assert.equal((await read()).revision,other.revision);
  await page.locator('[data-area-mode=modeling]:enabled').click();
  await checkTrial();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click();
  await checkTrial();
  console.log('PASS unpainted slot and secondary channel across workspace switch and reload');
});
