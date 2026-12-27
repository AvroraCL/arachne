import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const request=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,preview:true,uvMaterial:'Porcelain',uvSet:0})
  });
  assert.ok(request.ok);
  const {layout}=await request.json();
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
  await a.load(project);
  await choose('4');
  await menu('按所选 UV 新建画板');
  try{await board.locator('img.document-uv-guide').waitFor({timeout:12000});}
  catch(e){console.log((await page.locator('body').innerText()).slice(-450));throw e;}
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
  await page.locator('[data-area-mode=modeling]:enabled').click();
  await until(async()=>/^UV \d/.test(await a.summary.textContent()),'重新载入 UV');
  await choose('3');
  await menu('存为已有画板选区');await menu(image.name);
  await until(async()=>(await read()).paint.imageDocuments[id].selections.length===2,'面选区追加');
  const changed=await read();
  assert.equal(changed.revision,created.revision+2);
  const [original,face]=changed.paint.imageDocuments[id].selections;
  assert.deepEqual(original,saved);
  assert.notEqual(original.name,face.name);
  assert.equal(face.regions[0][0].length,3);
  assert.deepEqual(changed.paint.imageDocuments[id].layers,painted.layers);
  assert.deepEqual(changed.paint.layers,doc.paint.layers);
  await a.key(process.platform==='darwin'?'Meta+z':'Control+z');
  await until(async()=>(await read()).paint.imageDocuments[id].selections.length===1,'撤销选区追加');
  assert.deepEqual((await read()).paint.imageDocuments[id],painted);
  console.log('PASS saved without replacing, one undo');
});
