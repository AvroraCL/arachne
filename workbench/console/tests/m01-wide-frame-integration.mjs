// node tests/m01-wide-frame-integration.mjs. Generates the high-entropy PNG
// fixture row by row. No user projects or actual render jobs are modified.
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {crc32,createDeflate} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createReadStream,createWriteStream} from 'node:fs';

await using tmp=await createTestRun('m01-wide-frame-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,projectDir}=await import('../store.mjs');
const {livePaint,textureCacheStats,stopLivePaint}=await import('../paint-live.mjs');
const {restorePaint,openRenderedFrame,imageDocumentInput}=await import('../paint.mjs');
const {submit,getJob,jobDir,setBaseUrl,stop}=await import('../jobs.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const original=read(id);
const {revision}=original,jobId=crypto.randomUUID(),folder=jobDir(id,jobId);
const frame=path.join(folder,'path-tracing','render.png');
const source={id:jobId,status:'completed',revision,
  renderUrl:'/api/projects/'+id+'/jobs/'+jobId+'/files/path-tracing/render.png'};
const width=3840,height=2304;
function chunk(kind,data){
  const out=Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length);
  out.write(kind,4);
  data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
async function* png(){
  yield Buffer.from('89504e470d0a1a0a','hex');
  const info=Buffer.alloc(13);
  info.writeUInt32BE(width);info.writeUInt32BE(height,4);info[8]=16;info[9]=6;
  yield chunk('IHDR',info);
  function* noise(){
    for(let i=0;i<height;i++)yield Buffer.concat([Buffer.of(0),randomBytes(width*8)]);
  }
  for await(const data of Readable.from(noise()).pipe(createDeflate({level:1,chunkSize:65536})))yield chunk('IDAT',data);
  yield chunk('IEND',Buffer.alloc(0));
}
try{
  await fs.mkdir(path.dirname(frame),{recursive:true});
  await pipeline(png(),createWriteStream(frame));
  assert.ok((await fs.stat(frame)).size>64*1024*1024);
  // Interrupt the live decoder after the native worker has created the output,
  // then ensure its temporary files have gone before a successful retry.
  const interrupt=new AbortController();
  const stages=async()=>(await fs.readdir(projectDir(id))).filter(item=>item.startsWith('.file-import-'));
  const aborted=openRenderedFrame(original,{jobId,revision},source,folder,interrupt.signal);
  const interrupted=assert.rejects(aborted,{name:'AbortError'});
  let decoding=false;
  for(let i=0;i<1000&&!decoding;i++){
    for(const dir of await stages()){
      const output=await fs.stat(path.join(projectDir(id),dir,'picture.png')).catch(()=>null);
      if(output?.size>0)decoding=true;
    }
    if(!decoding)await delay(2);
  }
  interrupt.abort();
  await interrupted;
  assert.ok(decoding);
  assert.deepEqual(await stages(),[]);
  assert.equal(read(id).revision,revision);
  const {documentId,asset,document}=await openRenderedFrame(original,{jobId,revision},source,folder);
  const layer=document.paint.imageDocuments[documentId];
  assert.deepEqual([layer.width,layer.height,layer.bitDepth],[width,height,16]);
  setBaseUrl('http://127.0.0.1/');
  const task=submit(id,'paint-backup',document.revision,crypto.randomUUID());
  const deadline=Date.now()+120000;
  for(;;){
    const job=getJob(id,task.id);
    if(job.status==='completed')break;
    assert.ok(job.status!=='failed'&&Date.now()<deadline,job.error??job.status);
    await delay(100);
  }
  const out=path.join(jobDir(id,task.id),'backup','project.zip');
  const reopened=await restorePaint(out,await fs.mkdtemp(path.join(tmp.path,'reopen-')));
  assert.deepEqual(read(reopened.id).paint.imageDocuments[documentId],layer);
  const file=path.join(projectDir(reopened.id),'assets',asset.file);
  const bytes=(await fs.stat(file)).size;
  assert.ok(bytes>64*1024*1024);
  const hash=createHash('sha256');
  for await(const block of createReadStream(file))hash.update(block);
  assert.equal(hash.digest('hex'),asset.id);
  const doc=read(reopened.id);
  const draw=x=>livePaint(imageDocumentInput(doc,{revision:doc.revision,documentId,
    window:[x,1792,256],windowOnly:true}));
  const first=await draw(1792),initial=await textureCacheStats();
  const second=await draw(1824);
  assert.equal(first.length,1+256*256*4);
  assert.equal(first[0],87);
  assert.equal(second[0],87);
  for(let y=0;y<256;y++){
    const i=1+y*256*4;
    assert.ok(first.subarray(i+32*4,i+256*4).equals(second.subarray(i,i+224*4)));
  }
  assert.ok(initial.ram<=32*1024**2);
  assert.equal((await textureCacheStats()).ram,initial.ram);
  assert.equal((await textureCacheStats(true)).ram,0);
  assert.deepEqual(await draw(1824),second);
  console.log('PASS M-01 RGBA16 intake, archive, reopen, pan and clear',
    {pngBytes:bytes,cachedBytes:initial.ram});
}finally{
  stopLivePaint();
  await stop();
}
