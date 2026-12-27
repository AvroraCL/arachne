import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

function largest(layout){
  let best={area:0};
  for(const {vertices,corners} of layout)for(let i=0;i<corners.length;i+=3){
    const [a,b,c]=corners.slice(i,i+3).map(j=>vertices[j]);
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]))/2;
    if(area>best.area)best={area,u:(a[0]+b[0]+c[0])/3,v:(a[1]+b[1]+c[1])/3};
  }
  return best;
}

await withUVBrowser(async({base,project,page,a,until})=>{
  const root=base+'/api/projects/'+project;
  const read=async()=>(await fetch(root)).json();
  const send=async(action,body)=>{
    const r=await fetch(root+'/paint/'+action,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!r.ok)throw Error((await r.text()).slice(0,300));
    return r.json();
  };
  await send('commands',{operations:[{op:'textureLayout',layout:{
    Porcelain:{size:1024,tiles:[{number:1001,size:512},{number:1002,size:1024},{number:1012,size:2048}]}
  }}]});
  const {layout:[first,...rest]}=await send('mesh-edit',{preview:true,uvMaterial:'Porcelain',uvSet:0});
  await send('mesh-edit',{operation:{type:'uvEdit',material:'Porcelain',udim:true,changes:[{
    node:first.node,primitive:first.primitive,points:first.vertices.map(([u,v],i)=>[i,u+1,v-1])
  }]}});
  const before=await read();
  await a.load(project);
  await a.key('3');await a.key('Home');
  const box=await a.editor.getByLabel('UV 画布').boundingBox();
  const firstPick=largest([first]),otherPick=largest(rest);
  const pick=({u,v},n)=>page.mouse.click(box.x+(u+n)*box.width,box.y+(v-n)*box.height);
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  await pick(firstPick,1);
  assert.match(await a.summary.textContent(),/面 1 \/ /);
  await a.menu('所选 UV 转绘制选区');
  await item('按所选 UV 新建画板').waitFor({timeout:3000});
  assert.match(await item('所选 UV 转绘制选区').textContent(),/1012/);
  assert.equal(await item('UDIM 1002').count(),0);
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await page.keyboard.down('Shift');await pick(otherPick,0);await page.keyboard.up('Shift');
  assert.match(await a.summary.textContent(),/面 2 \/ /);
  const batch=async accept=>{
    await a.menu('所选 UV 转绘制选区');
    assert.equal(await item('UDIM 1002').count(),0);
    assert.equal(await item('UDIM 1012').count(),1);
    const dialog=page.waitForEvent('dialog',{timeout:5000}).then(async d=>{
      const text=d.message();
      if(accept)await d.accept();else await d.dismiss();
      return text;
    });
    await item('按所选瓦片批量新建画板').click();
    assert.match(await dialog,/1001.*512 × 512\nUDIM 1012.*2048 × 2048/);
  };
  await batch(false);
  assert.equal((await read()).revision,before.revision);
  await batch(true);
  const board=page.locator('.editor-area[data-editor=image]:visible').first();
  await board.getByRole('toolbar',{name:'选区操作栏'}).waitFor({timeout:12000});
  const after=await read();
  assert.equal(after.revision,before.revision+1);
  assert.deepEqual(after.paint.layers,before.paint.layers);
  assert.deepEqual(after.paint.textureLayout,before.paint.textureLayout);
  const docs=Object.values(after.paint.imageDocuments);
  assert.equal(docs.length,2);
  for(const [size,pick] of [[512,otherPick],[2048,firstPick]]){
    const image=docs.find(i=>i.width===size);
    const [a,b,c]=image.selections[0].regions[0][0];
    const area=Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]))/2;
    assert.ok(Math.abs(area-pick.area*(size/4096)**2)<1e-6);
    console.log('Selected face',image.name,size,area);
  }
  await board.getByLabel('图像文档画布').focus();
  await page.keyboard.press(process.platform==='darwin'?'Meta+z':'Control+z');
  await until(async()=>!Object.keys((await read()).paint.imageDocuments??{}).length,'一次撤销全部新画板');
  console.log('PASS selected pages only, cancel, mixed sizes, single undo');
});
