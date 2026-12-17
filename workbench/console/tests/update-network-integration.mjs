// A real loopback TLS origin. The ephemeral CA lives only in this test process.
import https from 'node:https';
import tls from 'node:tls';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createTestRun} from './test-run-directory.mjs';
import {readJson,checkTree} from '../update-format.mjs';
import {discover,stage,plan,offlineIndex,request} from '../update-transfer.mjs';

await using tmp=await createTestRun('updates-tls-');
const resources=path.resolve(process.argv[2]),bundle=path.resolve(process.argv[3]);
const dir=tmp.path,root=path.join(resources,'workspace');
const host=await readJson(path.join(resources,'build-info.json'));
const index=await offlineIndex(bundle,host,'stable');
const signal=AbortSignal.timeout(180000);
const {groups,bytes}=await plan(root,index,signal);
assert(bytes>8192&&bytes<index.length);
await fs.writeFile(path.join(dir,'local.cnf'),'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n');
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-config','local.cnf','-keyout','key','-out','cert','-days','1'],{cwd:dir,stdio:'pipe'});
const [cert,key]=await Promise.all(['cert','key'].map(name=>fs.readFile(path.join(dir,name))));
tls.setDefaultCACertificates([cert.toString()]);
const offsets=[],sizes=[],retries=[];
let sent=0,broken=true,offline=false,stall=false;
const server=https.createServer({key,cert},async(req,res)=>{
  if(req.url==='/weak'){
    res.writeHead(200,{'Content-Length':8});
    for(let i=0;i<8&&!res.destroyed;i++){
      res.write('x');await delay(150);
    }
    return res.end();
  }
  if(req.url.startsWith('/bad/')){res.writeHead(503);res.end();return;}
  if(req.url.endsWith('.json')){res.end(index.bytes);return;}
  const [,start,end]=req.headers.range.match(/(\d+)-(\d+)/).map(Number);
  offsets.push(start);sizes.push(end-start+1);
  if(offline){res.destroy();offline=false;return;}
  if(stall){stall=false;res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+index.length});res.flushHeaders();return;}
  res.writeHead(206,{'Content-Range':'bytes '+start+'-'+end+'/'+index.length,'Content-Length':end-start+1});
  if(broken&&end-start>=8192){
    broken=false;offline=true;
    const part=createReadStream(bundle,{start,end:start+4095});
    part.pipe(res,{end:false});sent+=4096;
    part.once('end',()=>setTimeout(()=>res.destroy(),120));return;
  }
  sent+=end-start+1;
  createReadStream(bundle,{start,end}).pipe(res);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
try{
  const url='https://127.0.0.1:'+server.address().port;
  // Eight small writes span more than the idle budget. A fixed wall
  // clock timeout would abort this response before the last write.
  const slow=await request(url+'/weak',signal,{},700);
  assert.equal(await slow.text(),'xxxxxxxx');
  const {m,urls}=await discover(host,{channel:'stable',mirror:url+'/bad',backup:url},signal);
  assert.equal(urls[0],url+'/'+path.basename(bundle));
  const source={m,urls:urls.slice(0,1),dir,root,signal,
    progress(_n,_total,_phase,detail){if(detail?.retry)retries.push(detail.retry);}};
  await stage(source);
  assert.equal(broken,false);
  assert(offsets.includes(groups.find(g=>g.end-g.start>8192).start+4096));
  assert.equal(sent,bytes);
  assert.deepEqual(retries,[1,2]);
  assert(sizes.every(n=>n<=2*1024*1024));
  await checkTree(path.join(dir,'slots',m.buildId,'workspace'),m);
  console.log('PASS HTTPS fallback, disconnect, resume and verified stage',sent,'of',m.length,'bytes');
  // A silent first mirror must not block later transfers or be tried first again.
  const backup=path.join(dir,'backup-test');
  let stalls=0,switched=false;
  stall=true;
  await stage({...source,dir:backup,urls:[url+'/slow',urls[0]],
    fetcher:(src,abort,headers)=>{
      if(src.endsWith('/slow'))stalls++;
      return request(src,abort,headers,src.endsWith('/slow')?500:30000);
    },
    progress(_n,_total,_phase,detail){if(detail?.switching)switched=true;}});
  assert(switched);
  assert.equal(stalls,1);
  assert.equal(sent,2*bytes);
  await checkTree(path.join(backup,'slots',m.buildId,'workspace'),m);
  console.log('PASS stalled HTTPS response switches once and sticks to the backup');
}finally{server.close();server.closeAllConnections();}
