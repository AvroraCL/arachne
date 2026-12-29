import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import net from 'node:net';
import {availableParallelism,totalmem} from 'node:os';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import {APP_VERSION} from '../public/app-version.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {verifyRenderSandbox} from './render-browser-integration.mjs';
await verifyRenderSandbox();
const cwd=path.resolve(import.meta.dirname,'..');

// The archive and plugin suites own separate servers, ports and data roots.
// Keep the two plugin exercises sequential so we run at most two 4K sessions.
async function runNode(...args){
 const child=spawn(process.execPath,args,{cwd,stdio:'inherit'});
 const [code,signal]=await once(child,'close');
 assert.equal(code,0,args.join(' ')+' exited with '+(signal??code));
}
// Verify editor focus and cancellation before the two 4K sessions start.
await runNode('tests/workbench-shortcuts-browser.mjs');
async function verifyPlugins(){
 await runNode('tests/extensions-integration.mjs','--browser');
 await runNode('--test','tests/spatial-edit.test.mjs');
 await runNode('tests/spatial-edit-integration.mjs');
}
async function timed(label,run){
 const start=performance.now();
 try{await run();}
 finally{console.log('M-01 '+label+' '+((performance.now()-start)/1000).toFixed(1)+'s');}
}
const memory=process.constrainedMemory()||totalmem();
const parallel=availableParallelism()>=3&&memory>=6*1024**3&&process.env.ARACHNE_SERIAL_COMPAT!=='1';
console.log('M-01 compatibility:',parallel?'parallel':'serial');
if(parallel){
 // Let both owners shut down their services and remove their own files on failure.
 const results=await Promise.allSettled([timed('archive',verifyArchive),timed('plugins',verifyPlugins)]);
 const failures=results.filter(r=>r.status==='rejected').map(r=>r.reason);
 if(failures.length)throw new AggregateError(failures,'M-01 compatibility failed');
}else{
 await timed('archive',verifyArchive);
 await timed('plugins',verifyPlugins);
}

async function verifyArchive(){
 await using runDirectory=await createTestRun('archive-compatibility-');
 const dir=runDirectory.path;
 const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
 const port=socket.address().port;await new Promise(r=>socket.close(r));
 const base='http://127.0.0.1:'+port;
 let server;
 async function start(){
  server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd,env,stdio:['pipe','inherit','inherit']});
  await wait(()=>{
   if(server.exitCode!==null)throw Error('服务启动失败，退出码 '+server.exitCode);
   return request('/api/health').then(r=>r.ok,()=>false);
  },'start');
 }
 async function stop(){
  if(server.exitCode===null&&server.signalCode===null){
   // Match the desktop supervisor. Ending stdin lets the service flush its
   // projects and release the profile before the next process opens it.
   const done=once(server,'exit');
   server.stdin.end();
   const [code,signal]=await done;
   assert.equal(code,0,'工作台退出异常 · '+(signal??code));
  }
  server=null;
 }
 async function wait(read,label){
  for(let i=0;i<6000;i++){const r=await read();if(r)return r;await sleep(100);}
  throw Error(label);
 }
 // A native render can keep the Windows event loop busy past an idle
 // connection's lifetime. Don't pool requests across jobs or service
 // restarts, and never retry an import or mutation after a transport error.
 async function request(route,options={},format='json'){
  try{
   const response=await fetch(base+route,{...options,headers:{...options.headers,Connection:'close'}});
   const value=await response[format]();
   return {ok:response.ok,status:response.status,value};
  }catch(cause){
   throw Error(`M-01 ${options.method||'GET'} ${route}: ${cause.cause?.code||cause.message}`,{cause});
  }
 }
 async function api(route,body,status=200){
  const response=await request(route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(body)});
  assert.equal(response.status,status,JSON.stringify(response.value).slice(0,450));return response.value;
 }
 async function download(route){
  const {status,value}=await request(route,{},'arrayBuffer');
  assert.equal(status,200,route);
  return value;
 }
 const project=doc=>'/api/projects/'+doc.id,paint=doc=>project(doc)+'/paint';
 const job=(doc,id)=>api(project(doc)+'/jobs/'+id);
 const queue=(doc,kind,extra={})=>api(paint(doc)+'/'+kind,{revision:doc.revision,requestId:randomUUID(),...extra},202);
 const completed=(doc,id)=>wait(async()=>{const j=await job(doc,id);if(['failed','cancelled','interrupted'].includes(j.status))throw Error(j.error||j.stage);return j.status==='completed'&&j;},'job '+id);
 const digest=b=>createHash('sha256').update(b).digest('hex');
 const env={...process.env,ARACHNE_SERVICE_STDIN:'1',ARACHNE_HOST_RESOURCES:'',ARACHNE_DATA_DIR:dir,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
 const file=path.resolve(cwd,'../../examples/m01/M-01.arcd'),original=await fs.readFile(file);
 async function open(bytes,preview=false){
  const response=await request(preview?'/api/archive-inspect':'/api/projects/paint-import',{
    method:'POST',headers:{'Content-Type':'application/zip',Origin:base},body:bytes});
  const doc=response.value;
  assert.equal(response.status,preview?200:201,doc.error);
  return doc;
 }
 async function render(doc){
  const {id}=await queue(doc,'render',{settings:{width:160,height:128,device:'cpu',samples:2,maxBounces:2}});
  const r=await completed(doc,id);
  const bytes=Buffer.from(await download(r.renderUrl));
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[160,128]);
  assert.equal(digest(bytes),r.render.sha256);
  if(process.env.ARACHNE_UPDATE_SHOTS)await fs.writeFile(path.join(process.env.ARACHNE_UPDATE_SHOTS,'render-'+doc.id+'.png'),bytes);
  return digest(bytes);
 }
 try{
  await start();
  const list=await api('/api/projects'),preview=await open(original,true);
  assert.equal(preview.environment,null);assert.equal(preview.version,1);
  assert.equal(preview.layers,22);assert.equal(preview.cameras,6);assert(preview.thumbnail?.length>500);
  assert.deepEqual(await api('/api/projects'),list);
  let doc=await open(original);
  assert.equal(digest(await fs.readFile(doc.source.reviewSource)),'8d256550f215519a146a4f7ed6fba0520264a031320d3e3cc218d27c11fe7998');
  assert.equal(doc.source.uvSha256,'68a86ed51eb3e85b36b4e1961e8e874b38c43fada303cc07d7b5400f2f5585f8');
  assert.equal(doc.paint.layers.filter(l=>l.mask||l.maskStrokes?.length).length,21);
  const clip={start:1,end:25,fps:24,clips:[{name:'Start',start:1,end:12},{name:'结束',start:13,end:25}],tracks:[{kind:'opacity',target:doc.paint.layers[0].id,
    keys:[{frame:1,values:[0],interpolation:'linear'},{frame:25,values:[1],interpolation:'linear'}]}]};
  doc=await api(paint(doc)+'/commands',{revision:doc.revision,operations:[{op:'animation',clip}]});
  assert.equal(doc.paint.animation.tracks.length,1);
  assert.deepEqual(doc.paint.animation.clips,clip.clips);
  const before=await render(doc);
  const backup=await completed(doc,(await queue(doc,'backup')).id);
  const bytes=await download(backup.archiveUrl);
  const meta=await open(bytes,true);
  assert.equal(meta.environment.application,APP_VERSION);
  assert.equal(meta.environment.format,meta.version);
  await stop();await start();
  const current=await api(project(doc)),copy=await open(bytes);
  assert.notEqual(copy.id,current.id);
  for(const restored of [current,copy]){
    assert.equal(restored.source.uvSha256,doc.source.uvSha256);
    assert.equal(digest(await fs.readFile(restored.source.reviewSource)),preview.model);
    for(const key of ['layers','textureSets','sceneCollections','objectNames','materials','renderCamera','renderBookmarks','renderLighting','renderPreset','animation'])
      assert.deepEqual(restored.paint[key],doc.paint[key],key);
    assert.deepEqual(sampleAnimation(restored.paint.animation,13),sampleAnimation(clip,13));
  }
  assert.equal(await render(copy),before);
  assert.equal(digest(original),digest(await fs.readFile(file)));
  console.log('PASS M-01 legacy > copy > restart > reopen, animation, UV, masks, CPU render',before);
 }finally{await stop();}
}
