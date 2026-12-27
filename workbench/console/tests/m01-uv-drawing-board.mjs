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
  await a.menu('按 UV 新建画板');
  await page.getByRole('menuitem',{name:'UDIM 1012',exact:true}).click();
  await verify([2048,2048],/Porcelain.*UV 1.*1012/);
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
  await board.getByLabel('图像文档画布').focus();
  await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
  await until(async()=>!(await read()).paint.imageDocuments?.[id],'撤销画板');
  console.log('PASS undo');
});
