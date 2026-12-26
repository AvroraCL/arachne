// node tests/workspace-appearance-integration.mjs --drawing-png-m01
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {writeWidePng} from './wide-png-fixture.mjs';

export async function checkDrawingPng({browser,origin,api,id,evidence,data,until}){
  const file=path.join(data,'8K 蒙版.png');
  await writeWidePng(file,8192,8192,512);
  const bytes=(await fs.stat(file)).size;
  assert.ok(bytes>24*1024**2);
  const route='/api/projects/'+id;
  const page=await browser.newPage({viewport:{width:1550,height:900}});
  page.setDefaultTimeout(45000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  async function choose(action){
    const picked=page.waitForEvent('filechooser');
    await action.click();
    await (await picked).setFiles(file);
  }
  async function result(response){
    const r=await response;
    assert.equal(r.request().headers()['content-type'],'image/png');
    // Chrome evicts the network bodies for large uploads. Read the actual
    // committed project, not a second copy of the POST in DevTools.
    assert.equal(r.status(),201);
    await r.finished();
    return api(route);
  }
  const ready=()=>page.waitForResponse(r=>r.url().includes('/paint/assets?'));
  const project=path.join(data,'projects',id);
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click();
    await page.locator('.app-menus summary').filter({hasText:'文件'}).click();
    await choose(page.locator('#open-image-file'));
    const previous=await api(route);
    const opening=ready();
    await page.getByRole('dialog',{name:'打开图像'}).getByRole('button',{name:'打开',exact:true}).click();

    const opened=await result(opening);
    const boards=opened.paint.imageDocuments;
    const documentId=Object.keys(boards).find(key=>!previous.paint.imageDocuments?.[key]);
    const board=boards[documentId];
    assert.deepEqual([board.width,board.height,board.bitDepth],[8192,8192,16]);
    // A true binary placement must retain the original PNG byte for byte.
    const loaded=page.locator('.editor-area[data-editor=image]:visible').getByText(/实际预览|画布就绪/).first();
    await loaded.waitFor();
    const placed=ready();
    await choose(page.getByRole('button',{name:'导入图片至画布',exact:true}).first());
    const inserted=await result(placed);
    const doc=inserted.paint.imageDocuments[documentId];
    const added=doc.layers.find(layer=>!board.layers.some(l=>l.id===layer.id));
    const dest=path.join(data,'projects',id,'assets',inserted.paint.assets[added.asset].file);
    assert.deepEqual(await fs.readFile(dest),await fs.readFile(file));
    await loaded.waitFor();
    const base=board.layers.find(l=>l.kind==='image');
    const photo=path.join(project,'assets',opened.paint.assets[base.asset].file);
    const sample=source=>sharp(source,{ignoreIcc:true}).extract({left:0,top:0,width:12,height:2})
      .toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    assert.deepEqual(await sample(photo),await sample(file));
    await page.screenshot({path:path.join(evidence,'drawing-png.png')});
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
  const binary=process.env.ARACHNE_CLI||path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne');
  const cli=(...args)=>JSON.parse(execFileSync(binary,['asset','import','--file',file,
    '--project',id,'--data-dir',data,'--json',...args],{encoding:'utf8',stdio:'pipe'}));
  const rev=(await api(route)).revision;
  assert.throws(()=>cli('--open','--if-revision',String(rev-1)),/revision|修订/);
  const fresh=cli('--open','--if-revision',String(rev));
  assert.equal(fresh.revision,rev+1);
  const add=cli('--document',fresh.documentId,'--if-revision',String(fresh.revision));
  const board=(await api(route)).paint.imageDocuments[fresh.documentId];
  assert.equal(board.bitDepth,16);
  assert.ok(board.layers.some(l=>l.id===add.layerId&&l.asset===add.asset.id));
  assert.equal(cli().asset.id,add.asset.id);
  // Reject truncated stream without a revision or a stale staging folder.
  const packed=await sharp({create:{width:18,height:8,channels:4,background:'#bb3322'}}).png().toBuffer();
  const profile=await fs.readFile(path.join(import.meta.dirname,'../public/color-profiles/sRGB-v4.icc'));
  const url=opts=>origin+route+'/paint/assets?receipt=1&options='+encodeURIComponent(JSON.stringify({
    name:'test.png',inputFormat:'png',openWorkingSpace:'auto',...opts
  }));
  const selected=await fetch(url({revision:(await api(route)).revision,imageBytes:packed.length,profileBytes:profile.length}),{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/octet-stream'},body:Buffer.concat([packed,profile])
  });
  const chosen=await selected.json();
  assert.equal(selected.status,201,chosen.error);
  assert.equal(chosen.colorSpace,'srgb');
  const before=(await api(route)).revision;
  const staging=async()=>(await fs.readdir(project)).some(n=>n.startsWith('.file-import-'));
  const interrupted=request(url({revision:before,imageBytes:bytes}),{method:'POST',
    headers:{Origin:origin,'Content-Type':'image/png','Content-Length':bytes}});
  interrupted.on('error',()=>{});
  const input=await fs.open(file);
  try{
    const prefix=Buffer.alloc(65536);
    await input.read(prefix,0,prefix.length,0);
    interrupted.write(prefix);
    await until(staging,'PNG 上传开始');
  }finally{interrupted.destroy();await input.close();}
  await until(async()=>!await staging(),'中断后清理 PNG 暂存');
  assert.equal((await api(route)).revision,before);
  await fs.truncate(file,bytes-50);
  assert.throws(()=>cli('--open'));
  assert.equal((await api(route)).revision,before);
  await until(async()=>!await staging(),'清理 PNG 暂存');
  const meta=await sharp(path.join(project,'assets',add.asset.file)).metadata();
  assert.deepEqual([meta.width,meta.height,meta.depth],[8192,8192,'ushort']);
  console.log('PASS M-01 browser/CLI binary 8K, placement, profile, abort, stale revision and corrupt stream',{bytes});
}
