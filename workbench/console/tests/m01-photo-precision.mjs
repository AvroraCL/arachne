// Native workbench roundtrip of ordinary (non-render) 16-bit PNGs on an isolated M-01.
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {crc32,deflateSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';

await using run=await createTestRun('m01-photo-precision-');
const original=await openM01Fixture(run.path);
const {read,projectDir}=await import('../store.mjs');
const {createPaint,openDocumentPhoto,importPaint,runPaintCommands,imageExportInput,restorePaint}=await import('../paint.mjs');
const {submit,getJob,jobDir,setBaseUrl,stop}=await import('../jobs.mjs');
const {paintToolsExecutable}=await import('../paint-tools.mjs');
const width=2048,height=4;
function chunk(tag,bytes){
  const buffer=Buffer.alloc(12+bytes.length);
  buffer.writeUInt32BE(bytes.length);
  buffer.write(tag,4);
  bytes.copy(buffer,8);
  buffer.writeUInt32BE(crc32(buffer.subarray(4,-4)),8+bytes.length);
  return buffer;
}
function gradient(gray=false,byte=false){
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);
  header[8]=byte?8:16;header[9]=gray?4:6;
  const stride=byte?2:gray?4:8;
  const scan=Buffer.alloc((1+width*stride)*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const start=y*(1+width*stride)+1+x*stride;
    if(byte){scan[start]=x%256;scan[start+1]=255-x%128;continue;}
    const values=gray?[0x8000+x,0x8901+x]:[0x8000+x,0x7123+x,0x6234+x,0x8901+x];
    values.forEach((v,i)=>scan.writeUInt16BE(v,start+2*i));
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}
async function samples(input){
  const png=sharp(input,{ignoreIcc:true});
  assert.equal((await png.metadata()).depth,'ushort');
  const bytes=await png.toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  return new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
}
async function checkAsset(doc,asset){
  const rgba=await samples(path.join(projectDir(doc.id),'assets',asset.file));
  assert.ok(new Set(rgba.filter((_,i)=>i%4===0)).size>1000);
  for(let i=0;i<width;i++)assert.equal(rgba[4*i+3],0x8901+i);
  return rgba;
}
async function checkExport(doc,documentId,byte=false){
  const config=await imageExportInput(doc,{documentId,revision:doc.revision},{});
  const bytes=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(config)});
  assert.equal(bytes[24],byte?8:16);
  if(byte)return sharp(bytes,{ignoreIcc:true}).raw().toBuffer();
  return samples(bytes);
}
async function roundTrip(gray,byte=false){
  const source=gradient(gray,byte),file={name:gray?'gray.png':'gradient.png',inputFormat:'png',data:source.toString('base64')};
  const doc=await createPaint({sourceProjectId:original.id,name:'M-01 P3',workingColorSpace:'display-p3'});
  const opened=await openDocumentPhoto(doc,{...file,revision:doc.revision,openWorkingSpace:'display-p3'});
  const {documentId}=opened;
  assert.equal(opened.document.paint.imageDocuments[documentId].bitDepth??8,byte?8:16);
  const reference=await checkExport(opened.document,documentId,byte);
  // Compare an isolated placed copy of the original, not a mixture of the two.
  await runPaintCommands(opened.document,{revision:opened.document.revision,operations:[
    {op:'image',documentId,action:'updateLayer',layerId:opened.baseLayerId,patch:{visible:false}}
  ]});
  const hidden=read(doc.id);
  const placed=await importPaint(hidden,{name:file.name,data:file.data,revision:hidden.revision,
    imageLayer:{documentId,layerId:'placed',x:0.5,y:0.5,scale:width/4096}});
  const stored=await fs.readFile(path.join(projectDir(doc.id),'assets',placed.asset.file));
  if(byte){
    // New untagged gray uploads receive the same gamma profile as Open.
    // Preserve the compressed pixels and all chunks following IHDR.
    assert.ok((await sharp(stored).metadata()).hasProfile);
    assert.deepEqual(stored.subarray(stored.length-source.length+33),source.subarray(33));
    assert.deepEqual(await checkExport(placed.document,documentId,true),reference);
    console.log('PASS M-01 untagged 8-bit gray placement matches Open in Display P3');
    return;
  }
  assert.deepEqual(stored,source);
  const converted=await checkAsset(placed.document,opened.asset);
  assert.ok(converted[0]!==0x8000,'ICC transformation was skipped');
  const before=await checkExport(placed.document,documentId);
  const reds=new Set(before.filter((_,i)=>i%4===0)).size;
  assert.ok(reds>1000,'Only '+reds+' red values survived placement');
  assert.deepEqual(before,reference);
  assert.deepEqual(before,converted);
  setBaseUrl('http://127.0.0.1/');
  const job=submit(doc.id,'paint-backup',placed.document.revision,crypto.randomUUID());
  const deadline=Date.now()+120000;
  for(;;){
    const state=getJob(doc.id,job.id);
    if(state.status==='completed')break;
    assert.ok(state.status!=='failed'&&Date.now()<deadline,state.error??state.status);
    await delay(100);
  }
  const backup=path.join(jobDir(doc.id,job.id),'backup','project.zip');
  const restored=await restorePaint(backup,await fs.mkdtemp(path.join(run.path,'reopen-')));
  const reopened=read(restored.id);
  assert.deepEqual(reopened.paint.imageDocuments[documentId],placed.document.paint.imageDocuments[documentId]);
  assert.deepEqual(await checkAsset(reopened,opened.asset),converted);
  assert.deepEqual(await fs.readFile(path.join(projectDir(reopened.id),'assets',placed.asset.file)),source);
  assert.deepEqual(await checkExport(reopened,documentId),before);
  console.log('PASS M-01 16-bit PNG to Display P3, placed layer, archive, reopen and export',
    {gray,distinctRed:reds});
}
try{
  await roundTrip(false);
  await roundTrip(true);
  await roundTrip(true,true);
}finally{await stop();}
