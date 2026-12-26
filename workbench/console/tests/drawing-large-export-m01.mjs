// node tests/workspace-appearance-integration.mjs --drawing-large-export-m01
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import sharp from 'sharp';
import {Unzip} from 'three/addons/libs/fflate.module.js';
import {importProjectFile} from '../release-support/windows/project-file.mjs';
import {writeWidePng} from './wide-png-fixture.mjs';

// Keep the test streaming too. Neither the PNG nor an entire decompressed ZIP
// member needs to be resident to prove both paths delivered the same bytes.
async function digest(stream,archive=false){
  const hash=createHash('sha256');
  if(archive){
    let members=0,finished=false;
    const zip=new Unzip(file=>{
      assert.match(file.name,/\.png$/);
      members++;
      file.ondata=(error,chunk,final)=>{
        if(error)throw error;
        hash.update(chunk);
        finished=final;
      };
      file.start();
    });
    for await(const chunk of stream)zip.push(chunk);
    zip.push(new Uint8Array(),true);
    assert.equal(members,1);
    assert.ok(finished);
  }else for await(const chunk of stream)hash.update(chunk);
  return hash.digest('hex');
}

export async function checkLargeExport({browser,origin,api,id,evidence,data,until}){
  const binary=process.env.ARACHNE_CLI||path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne.exe':'arachne');
  const cli=(...args)=>JSON.parse(execFileSync(binary,[...args,'--project',id,'--data-dir',data,'--json'],{encoding:'utf8',stdio:'pipe'}));
  const file=path.join(data,'8K 源图.png'),output=path.join(data,'合成.png'),batch=path.join(data,'画板.zip');
  await writeWidePng(file,8192,8192,4352);
  const route='/api/projects/'+id;
  const revision=(await api(route)).revision;
  const opened=cli('asset','import','--file',file,'--open','--if-revision',String(revision));
  const {documentId}=opened;
  console.log('Opened 8K 16-bit PNG',(await fs.stat(file)).size);
  cli('image','export','--document',documentId,'--output',output);
  const bytes=(await fs.stat(output)).size;
  assert.ok(bytes>256*1024**2);
  const meta=await sharp(output).metadata();
  assert.deepEqual([meta.width,meta.height,meta.depth],[8192,8192,'ushort']);
  const result=cli('image','export-batch','--document',documentId,'--output',batch);
  assert.equal(result.files,1);
  const expected=await digest(createReadStream(output));
  assert.equal(await digest(createReadStream(batch),true),expected);
  console.log('PASS M-01 large CLI PNG and ZIP',bytes);
  const response=await fetch(origin+route+'/paint/board-archive',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:opened.revision,items:[{documentId}]})});
  assert.equal(response.status,200);
  const ready=JSON.parse((await response.text()).trim().split('\n').at(-1));
  assert.ok(ready.download,JSON.stringify(ready));
  const download=await fetch(origin+route+'/paint/board-archive/'+ready.download);
  assert.equal(download.status,200);
  assert.equal(await digest(download.body,true),expected);
  console.log('PASS M-01 large workbench ZIP');

  const job=await api(route+'/paint/backup',{requestId:'large-png',revision:opened.revision});
  const completed=await until(async()=>{
    const result=await api(route+'/jobs/'+job.id);
    if(result.status==='failed')throw Error(result.error);
    return result.status==='completed'&&result;
  },'保存 8K 画板',120000);
  const saved=path.join(data,'8K.arcd');
  const archive=await fetch(new URL(completed.archiveUrl,origin));
  assert.equal(archive.status,200);
  await pipeline(archive.body,createWriteStream(saved));
  const restored=await importProjectFile(saved,origin);
  const reopened=await api('/api/projects/'+restored);
  assert.equal(reopened.paint.imageDocuments[documentId].bitDepth,16);
  const png=await fetch(origin+'/api/projects/'+restored+'/paint/image-export',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:reopened.revision,documentId})});
  assert.equal(png.status,200);
  assert.equal(await digest(png.body),expected);
  console.log('PASS M-01 save, reopen and identical export',(await fs.stat(saved)).size);

  const page=await browser.newPage({viewport:{width:1550,height:900}});
  page.setDefaultTimeout(60000);
  try{
    await page.goto(origin+'/paint.html?project='+restored);
    await page.locator('[data-area-mode=drawing]').click();
    const canvas=page.locator('[data-image-layer-id="'+opened.baseLayerId+'"] canvas.document-layer-thumb').first();
    await canvas.waitFor();
    await until(()=>canvas.evaluate(el=>el.width===64&&el.getContext('2d').getImageData(0,0,64,64)
      .data.some((value,i)=>i%4===3&&value>0)),'8K 图层缩略图',60000);
    await page.screenshot({path:path.join(evidence,'drawing-large-export.png')});
    console.log('PASS M-01 thumbnail on reopened 8K document');
  }finally{await page.close();}
}
