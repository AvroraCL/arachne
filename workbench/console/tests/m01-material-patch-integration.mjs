// Run with the release paint worker built, from workbench/console.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {applyMaterialWindow} from '../public/material-frame.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
await using run=await createTestRun('perf-inspect-');
const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const {port}=socket.address();await new Promise(resolve=>socket.close(resolve));
const base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{stdio:['pipe','ignore','inherit'],env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_SERVICE_STDIN:'1'}});
const stopped=once(server,'close');
try{
  for(let i=0;i<100&&!await fetch(base+'/api/health').then(r=>r.ok,()=>false);i++)await delay(100);
  const result=await fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip'},body:await fs.readFile('../../examples/m01/M-01.arcd')});
  assert.ok(result.ok);
  const {id}=await result.json();
  assert.ok(id);
  const url=base+'/api/projects/'+id;
  const read=async()=> (await fetch(url)).json();
  async function send(route,params,encoding='gzip'){
    const response=await fetch(url+'/paint/'+route,{method:'POST',headers:{Origin:base,'Accept-Encoding':encoding,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...params})});
    if(!response.ok)throw Error(await response.text());
    return response;
  }
  const frame=options=>send('live',{format:'pbr8',resolution:4096,uvGuide:true,...options});
  const knee=(await read()).paint.layers.find(l=>l.name.includes('膝关节')&&l.name.includes('右后'));
  assert.ok(knee);
  const thumb={format:'pbr8',resolution:256,inspectMask:knee.id};
  const compressed=await send('live',thumb);
  assert.equal(compressed.headers.get('content-encoding'),'gzip');
  const plain=await send('live',thumb,'identity');
  assert.equal(plain.headers.has('content-encoding'),false);
  assert.deepEqual(new Uint8Array(await compressed.arrayBuffer()),new Uint8Array(await plain.arrayBuffer()));
  const original=await frame({materialDelta:true});
  const detailBase=original.headers.get('x-paint-detail-key');
  assert.ok(detailBase);
  const pixels=new Uint8Array(await original.arrayBuffer());
  await (await send('commands',{operations:[{op:'update',id:knee.id,patch:{visible:false}}]})).json();
  const delta=await frame({detailBase,materialDelta:true});
  assert.equal(delta.headers.get('x-paint-cache'),'patch');
  const box=delta.headers.get('x-paint-material-window').split(',').map(Number);
  const bytes=new Uint8Array(await delta.arrayBuffer());
  const changed=applyMaterialWindow(pixels,bytes,box,4096);
  const reference=await frame({});
  assert.equal(reference.headers.has('x-paint-material-window'),false);
  const hash=createHash('sha256');
  for await(const part of reference.body)hash.update(part);
  const expected=hash.digest('hex');
  assert.equal(createHash('sha256').update(changed).digest('hex'),expected);
  assert.notEqual(createHash('sha256').update(pixels).digest('hex'),expected);
  console.log({original:pixels.length,patch:bytes.length,expected});
}finally{
  server.stdin.end();
  await stopped;
}
