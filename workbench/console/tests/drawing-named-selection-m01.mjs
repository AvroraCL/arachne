// node tests/workspace-appearance-integration.mjs --drawing-named-selection-m01
import assert from 'node:assert/strict';
import {createWriteStream,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {inventory} from '../storage-inventory.mjs';
import path from 'node:path';
import sharp from 'sharp';
import {importProjectFile} from '../release-support/windows/project-file.mjs';

export async function checkNamedSelection(ctx){
  for(const width of [4096,8192])await roundTrip(ctx,width);
}

async function roundTrip({browser,origin,api,id,data,until},width){
  const documentId='pins'+width,height=256,name='原生选区 '+width;
  const base='/api/projects/'+id,op=(action,fields)=>({op:'image',documentId,action,...fields});
  const post=async(...operations)=>api(base+'/paint/commands',{revision:(await api(base)).revision,operations});
  const source=new Uint16Array(width*height*4);
  const x=2100;
  for(let y=64;y<192;y++)source[4*(width*y+x)+3]=y===65?30081:y===66?13:65535;
  const png=await sharp(source,{raw:{width,height,channels:4}}).toColourspace('rgb16').png().toBuffer();
  assert.equal(png[24],16);
  const checkPixels=async bytes=>{
    assert.equal(bytes[24],16);
    const raw=await sharp(bytes,{ignoreIcc:true}).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
    const pixels=new Uint16Array(raw.buffer,raw.byteOffset,raw.byteLength/2);
    assert.equal(pixels.length,width*height);
    const changed=pixels.findIndex((v,i)=>v!==source[4*i+3]);
    assert.equal(changed,-1,'changed alpha at '+changed+' '+source[4*changed+3]+' → '+pixels[changed]);
  };
  const {asset}=await api(base+'/paint/assets',{revision:(await api(base)).revision,name:'刻线.png',data:png.toString('base64')});
  await post(op('create',{patch:{name,width,height,bitDepth:16}}),
    op('addLayer',{layerId:'mark',kind:'image',patch:{asset:asset.id}}),
    op('addLayer',{layerId:'target',kind:'pixel'}));
  const page=await browser.newPage({viewport:{width:1600,height:980}}),cmd=process.platform==='darwin'?'Meta':'Control';
  page.setDefaultTimeout(12000);
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const row=key=>page.locator('[data-image-layer-id='+key+']');
  const screen=async project=>{
    await page.goto(origin+'/paint.html?project='+project);
    await page.locator('[data-area-mode=drawing]').click();
    await editor.getByRole('tab',{name}).click();
    await row('target').locator('.document-layer-select').click();
    await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  };
  const open=()=>editor.locator('.document-selection-library>summary',{hasText:'已存选区'}).click();
  const library=editor.getByRole('dialog',{name:'已存选区',exact:true});
  const dimensions=editor.locator('output:visible').filter({hasText:/× .* px$/});
  const feather=editor.locator('input[aria-label=选区羽化]');
  const bar=page.getByRole('toolbar',{name:'选区操作栏'});
  const load=async(name,radius)=>{
    const pending=page.waitForResponse(r=>r.url().includes('/paint/image-select'));
    await open();
    await library.getByRole('button',{name:'载入选区 '+name,exact:true}).click();
    await pending;
    await dimensions.first().waitFor();
    assert.equal(Number(await bar.locator('input[aria-label=羽化半径]').inputValue()),radius);
    assert.equal(Number(await feather.inputValue()),radius);
    if(radius)return;
    const size=await dimensions.allTextContents();
    console.log('Restored selection dimensions',size);
    assert.ok(size.includes('1 × 128 px'));
  };
  try{
    await screen(id);
    await row('mark').locator('.document-layer-thumb').click({modifiers:[cmd]});
    await editor.getByText('1 × 128 px',{exact:true}).waitFor();
    const save=async name=>{
      await open();
      await library.getByRole('textbox',{name:'选区名称'}).fill(name);
      const pending=page.waitForResponse(r=>r.url().includes('/paint/commands'));
      await library.getByRole('button',{name:'保存',exact:true}).click();
      const response=await pending;
      if(!response.ok())throw Error(await response.text());
      await library.getByRole('button',{name:'载入选区 '+name,exact:true}).waitFor();
      await page.keyboard.press('Escape');
    };
    await save('刻线');
    const wrapper=bar.locator('input[aria-label=羽化半径]').locator('..');
    await wrapper.dblclick();
    const entry=wrapper.getByLabel('输入数值',{exact:true});
    await entry.fill('3');
    await entry.press('Enter');
    await save('柔边');
    await post(op('updateLayer',{layerId:'mark',patch:{x:.7}}),op('removeLayer',{layerId:'mark'}));
    const edited=await api(base),saved=edited.paint.imageDocuments[documentId].selections.find(s=>s.name==='刻线');
    const key=saved.outline.nativeMask.asset;
    assert.notEqual(key,asset.id);
    assert.equal(edited.paint.assets[key].purpose,'selection');
    const snapshot=project=>readFileSync(path.join(data,'projects',project,'assets','paint-'+key+'.png'));
    await checkPixels(snapshot(id));
    const job=await api(base+'/paint/backup',{requestId:'selection-archive-'+width,revision:edited.revision});
    const completed=await until(async()=>{
      const result=await api(base+'/jobs/'+job.id);
      if(result.status==='failed')throw Error(result.error);
      return result.status==='completed'&&result;
    },'保存选区 '+width,120000);
    const file=path.join(data,documentId+'.arcd');
    const archive=await fetch(new URL(completed.archiveUrl,origin));
    assert.equal(archive.status,200);
    await pipeline(archive.body,createWriteStream(file));
    const restored=await importProjectFile(file,origin);
    const route='/api/projects/'+restored;
    const reopened=(await api(route)).paint.imageDocuments[documentId];
    assert.deepEqual(reopened.selections,edited.paint.imageDocuments[documentId].selections);
    assert.equal(reopened.selections.find(s=>s.name==='柔边').outline.nativeMask.asset,key);
    assert.ok(!reopened.layers.some(l=>l.id==='mark'));
    await checkPixels(snapshot(restored));

    // Simulate a pending cleanup in a separate, inactive copy of the asset store.
    // Only the named selection points at the asset after registry pruning.
    const offline=path.join(data,'selection-cleanup-'+width),dir=path.join(offline,'projects',restored);
    const manifest=JSON.parse(readFileSync(path.join(data,'projects',restored,'project.json'),'utf8'));
    delete manifest.paint.assets[key];
    mkdirSync(path.join(dir,'assets'),{recursive:true});
    const fileName=path.join(dir,'assets','paint-'+key+'.png');
    writeFileSync(fileName,snapshot(restored));
    const write=selections=>{
      manifest.paint.imageDocuments[documentId].selections=selections;
      writeFileSync(path.join(dir,'project.json'),JSON.stringify(manifest));
    };
    write([]);
    assert.equal(inventory(offline,'schedule').count,1);
    write(reopened.selections);
    const cleanup=inventory(offline,'startup');
    assert.equal(cleanup.blocked,false);
    assert.equal(cleanup.count,0);
    assert.deepEqual(readFileSync(fileName),snapshot(restored));

    await screen(restored);
    await load('柔边',3);
    await load('刻线',0);
    await page.getByRole('button',{name:'添加蒙版',exact:true}).click();
    await until(async()=>(await api(route)).paint.imageDocuments[documentId].layers.find(l=>l.id==='target').maskRaster,'原精度选区创建蒙版');
    const result=await fetch(origin+route+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await api(route)).revision,documentId,maskLayerId:'target'})});
    if(!result.ok)throw Error(await result.text());
    await checkPixels(Buffer.from(await result.arrayBuffer()));
    console.log('PASS named selection after archive, original layer removed, 16-bit identical',width);
  }finally{await page.close();}
}
