// A custom size token must not change the tile when a template export is
// imported back into another material. The original artwork stays distinct.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const tiles=(first,second)=>({size:512,tiles:[{number:1001,color:first},{number:1012,size:1024,color:second}]});
  const layout={Porcelain:tiles('#208020','#408040'),Signal:tiles('#a0c0e0','#459b3c')};
  const r=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(r.ok,await r.text());
  const shot=async name=>{
    if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,name+'.png')});
  };
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const sets=page.locator('.editor-area[data-editor=textureSets]:visible').first();
  const tab=key=>sets.locator('[data-flow="texture.tab.'+key+'"]').click();
  const slot=name=>sets.locator('.texture-set-row[aria-label="'+name+'"]').click();
  const panel=sets.locator('.texture-pages');
  async function save(name){
    await slot(name);await tab('output');
    await panel.locator('[data-template]').click();
    const dialog=page.getByRole('dialog',{name:'自定义导出模板'});
    await dialog.locator('[data-name]').fill('BaseColor');
    await dialog.locator('[data-pattern]').fill('{set}_{name}.{udim}.{size}');
    for(const c of 'RGB')await dialog.locator('select[aria-label="'+c+' 通道"]').selectOption('color.'+c,{force:true});
    await shot('udim-template');
    const [file]=await Promise.all([page.waitForEvent('download'),dialog.locator('[type=submit]').click()]);
    const files=unzipSync(await fs.readFile(await file.path()));
    const expected=layout[name].tiles;
    for(const {number,color,size=512} of expected){
      const key=name+'_BaseColor.'+number+'.'+size+'.png';
      const blob=Buffer.from(files[key]);
      assert.deepEqual([blob.readUInt32BE(16),blob.readUInt32BE(20)],[size,size]);
      const raw=await sharp(blob).raw().toBuffer();
      assert.equal(raw.toString('hex',0,3),color.slice(1));
    }
    await tab('slots');
    return {zip:file.suggestedFilename(),files};
  }
  const a=await save('Porcelain'),b=await save('Signal');
  await slot('Porcelain');await tab('udim');
  const before=await read();
  await panel.locator('input[type=file]').first().setInputFiles(Object.values(b.files).map((data,i)=>({
    name:'Model.'+(1555+i)+'.1001.'+(512<<i)+'.png',mimeType:'image/png',buffer:Buffer.from(data)
  })));
  const warning=panel.locator('output').filter({hasText:'重复的瓦片编号 · 1001'});
  await warning.waitFor();
  assert.ok(await warning.evaluate(node=>{
    const box=node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.left+5,box.top+box.height/2));
  }),'import warning is outside the visible panel');
  assert.equal((await read()).revision,before.revision);
  await shot('udim-duplicate');
  await panel.locator('input[type=file]').first().setInputFiles(Object.entries(b.files).map(([name,data])=>({
    name,mimeType:'image/png',buffer:Buffer.from(data)
  })));
  const current=await until(async()=>{
    const doc=await read();
    return doc.paint.textureLayout.Porcelain.tiles.some(t=>t.asset)&&doc;
  },'导入 UDIM');
  const pages=current.paint.textureLayout.Porcelain.tiles;
  console.log(a.zip,b.zip,pages.map(t=>[t.number,!!t.asset]));
  await shot('udim-reimport');
  assert.deepEqual(pages.map(t=>[t.number,!!t.asset]),[[1001,true],[1012,true]]);
  assert.deepEqual(current.paint.textureLayout.Signal,layout.Signal);
  assert.equal(a.zip,'Porcelain_BaseColor.zip');
  assert.equal(b.zip,'Signal_BaseColor.zip');
  await panel.locator('[data-add]:enabled').waitFor();
  await page.keyboard.press('Control+z');
  await until(async()=>isDeepStrictEqual((await read()).paint.textureLayout,layout),'撤销导入');
  await page.keyboard.press('Control+Shift+z');
  await until(async()=>(await read()).paint.textureLayout.Porcelain.tiles[1].asset===pages[1].asset,'重做导入');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  assert.deepEqual((await read()).paint.textureLayout,current.paint.textureLayout);
  await shot('udim-reopened');
});
