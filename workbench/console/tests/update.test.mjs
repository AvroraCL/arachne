import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestRun} from './test-run-directory.mjs';
import {boot} from '../update-boot.mjs';
import {buildUpdate} from '../scripts/build-update.mjs';
import {updateCenter} from '../update-center.mjs';
import {atomic,stateFile,state,decode,checkPath,compare,sha} from '../update-format.mjs';
import {offlineIndex,stage,plan,mirror} from '../update-transfer.mjs';

async function fixture(dir){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const host={version:'0.2.0',platform:'macos-arm64',buildId:randomUUID(),updateKey:publicKey.export({type:'spki',format:'pem'})};
  const resources=path.join(dir,'candidate'),root=path.join(dir,'old');
  const file='workbench/console/server.mjs';
  await fs.mkdir(path.join(root,'workbench/console'),{recursive:true});
  await fs.writeFile(path.join(root,'workspace-paths.json'),randomBytes(90000));
  await fs.writeFile(path.join(root,file),'v1');
  await fs.cp(root,path.join(resources,'workspace'),{recursive:true});
  await fs.writeFile(path.join(resources,'workspace',file),randomBytes(50000));
  const buildId=randomUUID();
  await atomic(path.join(resources,'build-info.json'),{...host,buildId,version:'0.2.1'});
  const {archive,index}=await buildUpdate(resources,dir,'stable',privateKey.export({type:'pkcs8',format:'pem'}),'改进材质绘制');
  const m=decode(index,host,'stable'),signal=new AbortController().signal;
  const source={m,dir,root,progress(){},signal,urls:['https://fixture.invalid']};
  return {archive,index,host,m,source,file,buildId,root};
}

test('signed offline distribution, staging, health commit, rollback and version lock',async()=>{
  await using tmp=await createTestRun('offline-');
  const dir=tmp.path,{host,archive,root,buildId}=await fixture(dir);
  const manager=updateCenter({host,root,dir,version:host.version});
  const offline=()=>manager.action({action:'offline'},f=>fs.copyFile(archive,f));
  await offline();
  while((await manager.status()).busy)await delay(10);
  const result=await manager.status();
  assert.equal(result.pending?.id,buildId,result.message);
  assert.equal(await boot(dir,host,'current'),null);
  assert.equal((await boot(dir,host,'select')).version,'0.2.1');
  assert.equal((await state(dir)).active,'base');
  await boot(dir,host,'confirm');
  assert.equal((await boot(dir,host,'current')).buildId,buildId);
  await manager.action({action:'rollback'});
  assert.equal(await boot(dir,host,'select'),null);
  assert.equal((await state(dir)).locked,true);
  await assert.rejects(offline,/解锁/);
});

test('interrupted Range response resumes from disk, reuses unchanged files and reverts unconfirmed boot',async()=>{
  await using tmp=await createTestRun('range-');
  const dir=tmp.path,{host,source,m,root,archive,buildId}=await fixture(dir);
  const {groups,bytes}=await plan(root,m,source.signal);
  assert.equal(groups.length,1);assert(bytes<m.length/2);
  const body=await fs.readFile(archive),first=groups[0].start;
  const positions=[];
  source.fetcher=async(url,signal,{Range})=>{
    const [,start,end]=Range.match(/(\d+)-(\d+)/).map(Number);
    positions.push(start);
    const bytes=body.subarray(start,positions.length===1?start+901:end+1);
    return new Response(bytes,{status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+body.length}});
  };
  const reports=[];
  await stage({...source,progress:(_n,_t,_p,details)=>{if(details?.retry)reports.push(details);}});
  assert.equal((await state(dir)).active,'base');
  assert.equal(reports.length,1);
  assert.deepEqual(positions,[first,first+901]);
  await atomic(stateFile(dir),{active:'base',pending:buildId});
  assert.equal((await boot(dir,host,'select')).buildId,buildId);
  assert.equal(await boot(dir,host,'select'),null);
  assert.equal((await state(dir)).locked,true);
});

test('reject malformed paths, downgrades, wrong key, platform, channel, tampered packages and changed slots',async()=>{
  await using tmp=await createTestRun('verify-');
  const dir=tmp.path,{archive,host,source,m,index,file,buildId}=await fixture(dir);
  for(const p of ['../x','C:/temp','/etc','a//b','a\\b','PRN.exe','x.'])assert.throws(()=>checkPath(p));
  assert.throws(()=>mirror('http://example.org'));
  assert(compare('0.2.0-rc.2','0.2.0')<0);assert(compare('0.10.0','0.9.0')>0);
  assert.throws(()=>decode(index,{...host,platform:'windows-x64'}),/平台/);
  assert.throws(()=>decode(index,host,'preview'),/渠道/);
  assert.throws(()=>decode(index.toString().replace('0.2.1','0.3.0'),host),/签名/);
  assert.throws(()=>decode(index,{...host,updateKey:generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'})}),/签名/);
  const pkg=await fs.readFile(archive);
  assert.equal((await offlineIndex(archive,host,'stable')).buildId,buildId);
  const corrupt=Buffer.from(pkg);corrupt[corrupt.length-1]^=1;
  await fs.writeFile(archive,corrupt);
  await assert.rejects(stage({...source,offline:archive}));
  const waits=[];
  await assert.rejects(stage({...source,fetcher:async()=>{throw Error('offline');},
    progress(_received,_total,_phase,detail){if(detail?.retry)waits.push(detail.delay);}
  }),/offline/);
  assert.deepEqual(waits,[1000,2000,4000,8000]);
  assert.equal((await state(dir)).active,'base');
  await stage({...source,full:true,fetcher:async()=>new Response(pkg)});
  const slot=path.join(dir,'slots',m.buildId,'workspace',file);
  assert.equal(sha(await fs.readFile(slot)),m.files.find(f=>f.name===file).hash);
  await fs.writeFile(slot,'changed');
  await atomic(stateFile(dir),{active:'base',pending:buildId});
  assert.equal(await boot(dir,host,'select'),null);
  assert.match((await state(dir)).problem,/损坏/);
  await assert.rejects(stage(source),/完整工作台/);
  await stage({...source,full:true,fetcher:async()=>new Response(pkg)});
  assert.equal(sha(await fs.readFile(slot)),m.files.find(f=>f.name===file).hash);
});

test('automatic policy, rollback after launch error, no unattended downgrade',async()=>{
  await using tmp=await createTestRun('policy-');
  const dir=tmp.path,{host,m,root,archive}=await fixture(dir);
  const make=version=>updateCenter({host,root,dir,version,locate:async()=>({m,offline:archive})});
  const service=make('0.2.0');
  await service.action({action:'configure',channel:'stable',mode:'auto',mirror:'',backup:'',locked:false});
  await service.auto();
  const result=await service.status();
  assert.equal(result.busy,false);
  assert.equal(result.pending?.id,m.buildId,result.message);
  const selected=await boot(dir,host,'select');
  assert.equal(selected?.buildId,m.buildId,(await state(dir)).problem);
  assert.equal(await boot(dir,host,'reject'),null);
  assert.equal((await state(dir)).active,'base');
  const newer=make('0.3.0');
  await newer.action({action:'configure',channel:'stable',mode:'manual',mirror:'',backup:'',locked:false});
  await assert.rejects(newer.action({action:'offline'},f=>fs.copyFile(archive,f)),/降级/);
});

test('automatic staging survives brief locks on slot and pending state',async t=>{
  await using tmp=await createTestRun('locks-');
  const dir=tmp.path,{host,m,root,archive}=await fixture(dir);
  const service=updateCenter({host,root,dir,version:host.version,locate:async()=>({m,offline:archive})});
  await service.action({action:'configure',channel:'stable',mode:'auto',mirror:'',backup:'',locked:false});
  const rename=fs.rename,locks=new Map([[path.join(dir,'slots',m.buildId),'EBUSY'],[stateFile(dir),'EPERM']]);
  t.mock.method(fs,'rename',async(from,to)=>{
    if(locks.has(to)&&(to!==stateFile(dir)||JSON.parse(await fs.readFile(from,'utf8')).pending)){
      const code=locks.get(to);
      locks.delete(to);
      throw Object.assign(Error('temporary lock: '+code),{code});
    }
    return rename(from,to);
  });
  await service.auto();
  const result=await service.status();
  assert.equal(result.pending?.id,m.buildId,result.message);
  assert.equal(locks.size,0);
  assert.equal((await boot(dir,host,'select'))?.buildId,m.buildId);
});

test('status polls cannot prolong an external state lock during replacement',async t=>{
  await using tmp=await createTestRun('read-lock-');
  const dir=tmp.path,file=stateFile(dir),{host,root}=await fixture(dir);
  const service=updateCenter({host,root,dir,version:host.version});
  await atomic(file,{active:'base',locked:true});
  const rename=fs.rename,read=fs.readFile,locked=Promise.withResolvers();
  let attempts=0,writing=false,overlaps=0;
  t.mock.method(fs,'readFile',(src,...args)=>{
    if(src===file&&writing)overlaps++;
    return read(src,...args);
  });
  t.mock.method(fs,'rename',async(from,to)=>{
    if(to!==file)return rename(from,to);
    writing=true;
    locked.resolve();
    if(++attempts<=6)throw Object.assign(Error('sharing violation'),{code:'EPERM'});
    await rename(from,to);
    writing=false;
  });
  const change=service.action({action:'configure',channel:'stable',mode:'manual',mirror:'',backup:'',locked:false});
  await locked.promise;
  const [,a,b]=await Promise.all([change,service.status(),service.status()]);
  assert.equal(overlaps,0);
  assert.equal(a.settings.locked,false);
  assert.equal(b.settings.locked,false);
  assert.deepEqual((await fs.readdir(dir)).filter(name=>name.startsWith('state.')),['state.json']);
});

test('failed automatic preparation reports the error and permits a retry',async()=>{
  await using tmp=await createTestRun('retry-');
  const dir=tmp.path,{host,m,root,archive}=await fixture(dir);
  let attempts=0;
  const service=updateCenter({host,root,dir,version:host.version,locate:async()=>({m,offline:archive}),
    transfer:async args=>{if(++attempts===1)throw Error('network interrupted');await stage(args);}});
  await service.action({action:'configure',channel:'stable',mode:'auto',mirror:'',backup:'',locked:false});
  await service.auto();
  const result=await service.status();
  assert.equal(result.phase,'error');
  assert.equal(result.message,'network interrupted');
  assert.equal(result.pending,undefined);
  assert.equal(await boot(dir,host,'select'),null);
  await service.auto();
  assert.equal((await service.status()).pending?.id,m.buildId);
});

test('status crossing a completed commit never reports idle with a stale slot',async t=>{
  await using tmp=await createTestRun('snapshot-');
  const dir=tmp.path,{host,m,root,archive}=await fixture(dir);
  const service=updateCenter({host,root,dir,version:host.version,locate:async()=>({m,offline:archive})});
  await service.action({action:'configure',channel:'stable',mode:'auto',mirror:'',backup:'',locked:false});
  const reading=Promise.withResolvers(),resume=Promise.withResolvers(),readdir=fs.readdir;
  t.mock.method(fs,'readdir',async(folder,...args)=>{
    if(folder===path.join(dir,'slots')){
      reading.resolve();
      await resume.promise;
    }
    return readdir(folder,...args);
  });
  const snapshot=service.status();
  await reading.promise;
  try{await service.auto();}finally{resume.resolve();}
  const result=await snapshot;
  assert.equal(result.busy,false);
  assert.equal(result.pending?.id,m.buildId,result.message);
});

test('a failed state replacement keeps the previous state and removes scratch files',async t=>{
  await using tmp=await createTestRun('atomic-');
  const dir=tmp.path,file=stateFile(dir);
  await atomic(file,{active:'base',locked:true});
  const rename=t.mock.method(fs,'rename',async()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});});
  await assert.rejects(atomic(file,{active:'base',locked:false}),{code:'ENOSPC'});
  assert.equal(rename.mock.callCount(),1);
  assert.equal((await state(dir)).locked,true);
  assert.deepEqual(await fs.readdir(dir),['state.json']);
});

test('pause interrupts backoff and the next download uses the saved prefix',async()=>{
  await using tmp=await createTestRun('pause-network-');
  const {archive,root,m,host}=await fixture(tmp.path);
  const body=await fs.readFile(archive),positions=[];
  const fetcher=async(url,signal,{Range})=>{
    const [,start,end]=Range.match(/(\d+)-(\d+)/).map(Number);
    positions.push(start);
    const stop=positions.length===1?start+1024:end+1;
    return new Response(body.subarray(start,stop),{status:206,
      headers:{'Content-Range':'bytes '+start+'-'+end+'/'+body.length}});
  };
  const service=updateCenter({host,root,dir:tmp.path,version:host.version,
    locate:async()=>({m,urls:['https://fixture.invalid'],fetcher})});
  async function until(test){
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){
      const s=await service.status();
      if(test(s))return s;
      await delay(10);
    }
    assert.fail('update status timed out');
  }
  await service.action({action:'check'});
  await until(s=>!s.busy);
  await service.action({action:'download'});
  const retry=await until(s=>s.phase==='retry');
  assert.equal(retry.received,1024);
  assert.equal(retry.retry,1);
  assert(retry.retryAt>0);
  await service.action({action:'pause'});
  const paused=await until(s=>!s.busy);
  assert.equal(paused.phase,'paused');
  assert(paused.resumable);
  assert.equal(positions.length,1);
  await service.action({action:'download'});
  const final=await until(s=>!s.busy);
  assert.equal(final.pending?.id,m.buildId,final.message);
  assert.deepEqual(positions,[positions[0],positions[0]+1024]);
});

test('a failed source switches at the exact byte and remains behind the backup',async()=>{
  await using tmp=await createTestRun('backup-range-');
  const {archive,source,m}=await fixture(tmp.path);
  const data=await fs.readFile(archive);
  const urls=['https://primary.invalid','https://backup.invalid'];
  const hits=[];
  await stage({...source,urls,fetcher:async(url,signal,{Range})=>{
    const [,start,end]=Range.match(/(\d+)-(\d+)/).map(Number);
    hits.push([url,start]);
    const stop=url===urls[0]?start+345:end+1;
    return new Response(data.subarray(start,stop),{status:206,
      headers:{'Content-Range':'bytes '+start+'-'+end+'/'+m.length}});
  }});
  assert.deepEqual(hits,[[urls[0],hits[0][1]],[urls[1],hits[0][1]+345]]);
});

test('a complete download uses bounded ranges or accepts one full 200 response',async()=>{
  await using tmp=await createTestRun('full-range-');
  const {root,host}=await fixture(tmp.path);
  const resources=path.join(tmp.path,'full');
  await fs.cp(root,path.join(resources,'workspace'),{recursive:true});
  await fs.writeFile(path.join(resources,'workspace','workspace-paths.json'),randomBytes(2*1024*1024+1024));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const info={...host,updateKey:publicKey.export({format:'pem',type:'spki'}),buildId:randomUUID(),version:'0.2.1'};
  await atomic(path.join(resources,'build-info.json'),info);
  const {archive,manifest:m}=await buildUpdate(resources,resources,'stable',privateKey,'');
  const data=await fs.readFile(archive);
  for(const ranges of [true,false]){
    const requests=[];
    const dir=path.join(tmp.path,String(ranges));
    await stage({m,dir,root,urls:['https://fixture.invalid'],full:true,signal:AbortSignal.timeout(10000),
      progress(){},fetcher:async(url,signal,{Range})=>{
        const [,start,end]=Range.match(/(\d+)-(\d+)/).map(Number);
        requests.push([start,end]);
        if(!ranges)return new Response(data);
        return new Response(data.subarray(start,end+1),{status:206,
          headers:{'Content-Range':'bytes '+start+'-'+end+'/'+data.length}});
      }});
    assert.deepEqual(requests[0],[0,2097151]);
    assert.equal(requests.length,ranges?2:1);
    if(ranges)assert.deepEqual(requests[1],[2097152,data.length-1]);
  }
});

test('update feedback shows throughput, ETA and reconnect or mirror state',async()=>{
  const {updateStatus,updateDetails}=await import('../public/updates.mjs');
  const progress={phase:'download',received:1024,total:8192,speed:1024,eta:7};
  assert.match(updateDetails(progress),/1 KiB\/s.*7 秒/);
  assert.match(updateStatus({phase:'retry',retry:2,retryAt:3000},1000),/2 秒后重新连接.*第 2 次/);
  assert.match(updateStatus({phase:'retry',retry:1,retryAt:1,switching:true},1000),/切换下载源/);
  assert.doesNotMatch(updateDetails({...progress,phase:'paused'}),/预计|\/s/);
  assert.equal(updateDetails({...progress,phase:'verify'}),'');
});

test('linux-x64 signed update builds, decodes and stages into a slot directory',async()=>{
  await using tmp=await createTestRun('update-linux-');
  const {root,host}=await fixture(tmp.path);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const linuxHost={...host,platform:'linux-x64',updateKey:publicKey.export({format:'pem',type:'spki'})};
  const resources=path.join(tmp.path,'candidate');
  await fs.cp(root,path.join(resources,'workspace'),{recursive:true});
  const next={...linuxHost,buildId:randomUUID(),version:'0.2.1'};
  await atomic(path.join(resources,'build-info.json'),next);
  const {archive,index,manifest:m}=await buildUpdate(resources,tmp.path,'stable',privateKey,'linux release');
  assert.equal(path.basename(archive),'arachne-stable-linux-x64.arcupdate');
  assert.equal(decode(index,linuxHost,'stable').platform,'linux-x64');
  const data=await fs.readFile(archive);
  const slotDir=path.join(tmp.path,'user-updates');
  await stage({m,dir:slotDir,root,urls:['https://fixture.invalid'],full:true,signal:AbortSignal.timeout(10000),
    progress(){},fetcher:async()=>new Response(data)});
  assert.equal(JSON.parse(await fs.readFile(path.join(slotDir,'slots',m.buildId,'build-info.json'),'utf8')).platform,'linux-x64');
});
