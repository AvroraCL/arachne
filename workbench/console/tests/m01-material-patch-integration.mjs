// Run with the release paint worker built, from workbench/console.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {applyMaterialWindow,applySparseMaterial,readMaterialPages} from '../public/material-frame.mjs';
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
  let detailBase=original.headers.get('x-paint-detail-key');
  assert.ok(detailBase);
  const digest=pixels=>{
    const hash=createHash('sha256');
    for(let i=0;i<pixels.length;i+=pixels.pageBytes)hash.update(pixels.subarray(i,i+pixels.pageBytes));
    return hash.digest('hex');
  };
  const first=await readMaterialPages(original.body,4096);
  let pixels=first;
  const layers=(await read()).paint.layers;
  const initialHash=digest(first);
  for(const layer of [knee,...['丝印与腿号','安全橙斜纹','砂砾划痕','风沙积尘'].map(name=>layers.find(l=>l.name.includes(name)))]){
    assert.ok(layer);
    for(const visible of [false,true]){
      await (await send('commands',{operations:[{op:'update',id:layer.id,patch:{visible}}]})).json();
      const delta=await frame({detailBase,materialDelta:true,sparseMaterial:true});
      assert.equal(delta.headers.get('x-paint-cache'),'patch');
      detailBase=delta.headers.get('x-paint-detail-key');
      assert.ok(detailBase);
      const box=delta.headers.get('x-paint-material-window');
      assert.equal(box==='AP01',layer!==knee);
      const bytes=new Uint8Array(await delta.arrayBuffer());
      pixels=box==='AP01'?applySparseMaterial(pixels,bytes,4096).pixels:
        applyMaterialWindow(pixels,bytes,box.split(',').map(Number),4096);
      const reference=await frame({});
      assert.equal(reference.headers.has('x-paint-material-window'),false);
      const hash=createHash('sha256');
      for await(const part of reference.body)hash.update(part);
      const expected=hash.digest('hex');
      assert.equal(digest(pixels),expected,layer.name);
      assert.equal(expected===initialHash,visible,layer.name);
      console.log(layer.name,visible,bytes.length,expected);
    }
  }
  assert.equal(digest(first),initialHash);
}finally{
  server.stdin.end();
  await stopped;
}
