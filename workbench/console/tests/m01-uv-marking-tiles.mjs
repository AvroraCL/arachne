import {readFile} from 'node:fs/promises';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const asset=Object.values(doc.paint.assets).find(a=>a.name.includes('M-01'));
  assert.equal(asset.width,4096);
  const response=await fetch(base+'/api/projects/'+project+'/paint/commands',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:1024,tiles:[{number:1001,size:512},{number:1012,size:4096,asset:asset.id}]}
    }}]})
  });
  assert.ok(response.ok);
  const update=async data=>{
    const revision=(await (await fetch(base+'/api/projects/'+project)).json()).revision;
    const response=await fetch(base+'/api/projects/'+project+'/paint/mesh-edit',{
      method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({revision,...data})
    });
    assert.ok(response.ok);
    return response.json();
  };
  const {layout}=await update({preview:true,uvMaterial:'Porcelain',uvSet:0});
  await update({operation:{type:'uvEdit',material:'Porcelain',udim:true,changes:layout.map(({node,primitive,vertices},part)=>({
    node,primitive,points:vertices.map(([u,v],i)=>[i,(part ? .1:1.1)+u*.8,(part ? .1:-.9)+v*.8])
  }))}});
  await a.load(project);

  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-udim-'+name+'.png'});
  };
  const measurements=[];
  page.on('request',req=>{if(req.url().endsWith('/uv-panels'))measurements.push(req.postDataJSON())});
  await a.key('Home');await a.key('3');await a.key('a');
  const selected=await a.summary.textContent();
  console.log('selected',selected);
  const save=async format=>{
    await a.menu('导出所选 UV');
    const pending=page.waitForEvent('download');
    await page.getByRole('menuitem',{name:'线稿 '+format,exact:true}).click();
    const file=await pending;
    return unzipSync(await readFile(await file.path()));
  };
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const before=await read();
  for(const format of ['SVG','PNG']){
    const files=await save(format);
    const path=n=>'Porcelain-UV-selection.'+n+'.'+format.toLowerCase();
    assert.deepEqual(Object.keys(files),[path(1001),path(1012)]);
    for(const [n,size] of [[1001,512],[1012,4096]]){
      const bytes=Buffer.from(files[path(n)]);
      if(format==='SVG')assert.ok(bytes.toString().includes('viewBox="0 0 '+size+' '+size+'"'));
      else assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[size,size]);
    }
  }
  assert.equal(await a.summary.textContent(),selected);
  const rejected=async tag=>{
    await a.menu('从所选 UV 创建参数化图形');
    await a.editor.locator('.uv-notice').filter({hasText:/仅支持.*瓦片 1001/}).waitFor({timeout:4000});
    assert.equal(await page.locator('.area-notice:visible').count(),0);
    assert.equal(await page.locator('dialog.mk-dialog').count(),0);
    assert.equal(measurements.length,0);
    await shot(tag);
  };
  await rejected('mixed');
  await a.editor.getByRole('button',{name:'视图',exact:true}).click();
  for(const name of ['定位瓦片','UDIM 1012'])await page.getByRole('menuitem',{name,exact:true}).click();
  await a.editor.getByRole('button',{name:'选择',exact:true}).click();
  await page.getByRole('menuitem',{name:'选择瓦片 1012 内的岛'}).click();
  assert.equal(await a.editor.locator('.uv-notice').isVisible(),false);
  await rejected('1012');
  assert.equal((await read()).revision,before.revision);
  console.log('PASS M-01 mixed tile faces retain both native sheet sizes and cannot produce a cropped marking');
  const readUV=async()=>(await update({preview:true,uvMaterial:'Porcelain',uvSet:0})).layout;
  const initial=await readUV();
  const status=()=>a.editor.locator('.uv-notice').textContent();
  await a.key('4');await a.key('a');
  await a.menu('移动 UV 时保持涂装');await a.key('ArrowRight');
  assert.match(await status(),/同一瓦片/);
  await a.menu('移动 UV 时保持涂装');
  for(const key of ['g','x','p','-','9','9','9','9','Enter'])await a.key(key);
  assert.match(await status(),/超出贴图范围/);
  await a.key('Escape');
  assert.equal((await read()).revision,before.revision);
  for(const [mode,keys,dx,dy] of [['4',['ArrowRight'],1,0],['3',['Shift+ArrowUp'],0,-10],['1',['g','y','p','2','Enter'],0,-2]]){
    await a.key(mode);await a.key('a');
    const revision=(await read()).revision;
    const pending=page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postData().includes('changes'));
    for(const key of keys){
      if(key==='Enter'){
        assert.match(await status(),/移动 V .*2 px/);
        await shot('mixed-pixels');
      }
      await a.key(key);
    }
    assert.ok((await pending).ok());
    const after=await readUV();
    for(const [part,row] of after.entries())for(const [id,[u,v]] of row.vertices.entries()){
      const [x,y]=initial[part].vertices[id],side=part?512:4096;
      assert.ok(Math.abs((u-x)*side-dx)<.001&&Math.abs((v-y)*side-dy)<.001,keys+' '+part+' '+id);
    }
    await until(async()=>/^UV 1/.test(await a.summary.textContent())&&!(await status()).includes('正在更新'),'保存微调');
    const loaded=page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit')&&r.request().postData().includes('uvLayout32'));
    await a.key('Control+z');await loaded;
    await until(async()=>(await read()).revision===revision+2,'单步撤销');
    assert.deepEqual(await readUV(),initial);
    await until(async()=>/^UV 1/.test(await a.summary.textContent()),'已撤销');
    console.log('PASS M-01 mixed tile pixel move and undo',keys);
  }
});
