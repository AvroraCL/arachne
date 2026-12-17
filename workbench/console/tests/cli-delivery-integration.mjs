import {createHash} from 'node:crypto';
// Exercise the public binary with a private store and no browser or UI ticket.
import {verifyStudio} from './studio-scenario.mjs';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestRun} from './test-run-directory.mjs';
import {pythonExecutable} from './python-runtime.mjs';

await using tmp=await createTestRun('cli-delivery-');
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:'inherit',env:{...process.env,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:tmp.path}
});
const done=once(server,'close');
const bin=path.resolve(process.platform==='win32'?'arachne.exe':'arachne');
const cli=(...args)=>JSON.parse(execFileSync(bin,
  [...args,'--data-dir',tmp.path,'--json'],{encoding:'utf8',timeout:180000,stdio:'pipe'}));
try{
  for(let i=0;i<160;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    await delay(125);
  }
  await verifyStudio(cli,tmp.path);
  const art=cli('image','create','--name','199 笔','--width','1200','--height','800');
  const image=(...args)=>cli('image',...args,'--project',art.project);
  // Hold the real event stream open without replying, as a suspended tab would.
  const ui=op=>cli('ui',op,'--project',art.project);
  for(const op of ['disconnect','cancel']){
    const ticket=new URL(ui('connect').url).hash.slice('#agent='.length);
    assert.equal(ui('status').status,'waiting');
    const stream=await fetch(base+'/api/projects/'+art.project+'/ui/connect?ticket='+ticket);
    const reader=stream.body.getReader();
    await reader.read();
    assert.equal(ui('status').status,'connected');
    const query=spawn(bin,['ui','query','--project',art.project,'--data-dir',tmp.path,'--json'],{stdio:'ignore'});
    const exited=once(query,'exit',{signal:AbortSignal.timeout(10000)});
    await reader.read();
    assert.equal(ui('status').status,'busy');
    ui(op);
    assert.notEqual((await exited)[0],0);
    assert.equal(ui('status').status,'disconnected');
    await reader.cancel();
  }
  console.log('失去响应的协作页可以取消、断开和重新连接');
  assert.equal(art.documents[0].width,1200);
  const added=image('add-layer','--name','墨点','--if-revision',String(art.revision));
  assert.ok(image('layers').documents[0].layers.some(l=>l.id===added.layer&&l.name==='墨点'));
  const strokes=Array.from({length:199},(_,i)=>({points:[[(30+60*(i%20))/1200,(20+70*Math.floor(i/20))/800]],radius:9,color:'#227799',opacity:0.7}));
  const input=tmp.path+'/strokes.json',png=tmp.path+'/dots.png';
  await fs.writeFile(input,JSON.stringify(strokes));
  const draw=()=>image('stroke','--from',input,'--layer',added.layer,'--if-revision',String(added.revision));
  const result=draw();
  assert.equal(result.revision,added.revision+4);
  assert.equal(draw().skipped,199);
  assert.equal(image('layers').revision,result.revision);
  await fs.writeFile(input,JSON.stringify(strokes.slice(1)));
  assert.throws(draw);
  image('export','--output',png);
  const bytes=await fs.readFile(png);
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[1200,800]);
  execFileSync(pythonExecutable(),['-c',`from PIL import Image
import sys
im = Image.open(sys.argv[1]).convert('RGBA')
assert im.getpixel((30,20))==(34,119,153,178)
assert all(im.getpixel((30+60*(i%20),20+70*(i//20)))[3] > 0 for i in range(199))
assert im.getpixel((1170,650))[3] == 0`,png],{stdio:'inherit'});
  const archive=tmp.path+'/test.arcd';
  cli('project','save','--project',art.project,'--output',archive);
  const reopened=cli('project','open',archive);
  cli('image','export','--project',reopened.project,'--output',png+'.copy.png');
  assert.ok(bytes.equals(await fs.readFile(png+'.copy.png')));
  console.log('199 笔，重试去重，PNG 保存重开一致');
  await fs.writeFile(input,JSON.stringify([{points:[[0.1,0.94,1],[0.9,0.94,1]],radius:7,color:'#e36d36'}]));
  image('stroke','--from',input,'--layer',added.layer,'--if-revision',String(result.revision));
  image('export','--output',png,'--replace');
  execFileSync(pythonExecutable(),['-c',`from PIL import Image
import sys
assert Image.open(sys.argv[1]).convert('RGBA').getpixel((600,752))==(227,109,54,255)`,png]);
  const response=await fetch(base+'/api/projects',{method:'POST',headers:{origin:base,'content-type':'application/json'},
    body:JSON.stringify({workflowType:'pbr_paint',modelTemplate:'cube',name:'GLB 纯色与识别带'})});
  const doc=await response.json(),slot=doc.source.material;
  const edit=(...args)=>cli(...args,'--project',doc.id);
  // #21: immediately edit the formal project after checkpointing the live draft.
  const fill=edit('material','fill','--slot',slot,'--layer','整面青色','--color','#81868e');
  const checkpoint=edit('project','checkpoint','--if-revision',String(fill.revision));
  const saved=edit('material','set','--slot',slot,'--layer-id',fill.createdLayer,
    '--color','#00AA96','--if-revision',String(checkpoint.revision));
  assert.equal(saved.changed,true);
  assert.equal(saved.revision,fill.revision+1);
  assert.equal(saved.verification.savedValues.color,'#00aa96');
  const log=await fs.readFile(path.join(tmp.path,'projects',doc.id,'operations.jsonl'),'utf8');
  assert.equal(log.trim().split('\n').filter(line=>JSON.parse(line).revision===saved.revision).length,1);
  async function deliver(name,size){
    const output=tmp.path+'/'+name+'.glb';
    const receipt=edit('export','glb','--size',String(size),'--output',output);
    const bytes=await fs.readFile(output),end=20+bytes.readUInt32LE(12);
    assert.equal(receipt.bytes,bytes.length);
    assert.equal(receipt.sha256,createHash('sha256').update(bytes).digest('hex'));
    const model=JSON.parse(bytes.toString('utf8',20,end));
    const dims=(model.images??[]).map(i=>{
      const offset=end+8+(model.bufferViews[i.bufferView].byteOffset??0);
      if(size===8192){
        const data=bytes.subarray(offset,offset+model.bufferViews[i.bufferView].byteLength);
        execFileSync(pythonExecutable(),['-c',`from PIL import Image
import io, sys
im = Image.open(io.BytesIO(sys.stdin.buffer.read()))
assert im.size == (8192, 8192)
# The cube has a UV seam at y=4096. Sample inside a painted face.
assert im.getpixel((4096,3900))[:3] == (255,255,255)
assert im.getpixel((4096,2048))[:3] == (0,170,150)`],{input:data});
      }
      return [bytes.readUInt32BE(offset+16),bytes.readUInt32BE(offset+20)];
    });
    const pbr=model.materials.find(m=>m.name===slot).pbrMetallicRoughness;
    console.log(name,receipt.bytes,dims,pbr,receipt.reusedTextureSets);
    assert.equal(pbr.metallicRoughnessTexture,undefined);
    assert.equal(pbr.metallicFactor,0);
    assert.ok(Math.abs(pbr.roughnessFactor-122/255)<0.00001);
    return {dims,pbr,receipt};
  }
  const solid=await deliver('solid',4096);
  assert.deepEqual(solid.dims,[]);
  assert.ok(Math.abs(solid.pbr.baseColorFactor[1]-0.401978)<0.00001);
  await fs.writeFile(input,JSON.stringify([{name:'白色识别带',rect:[.1,.44,.9,.55],color:'#FFFFFF'}]));
  edit('draw','--slot',slot,'--from',input);
  const stripe=await deliver('stripe',1024);
  assert.deepEqual(stripe.dims,[[1024,1024]]);
  assert.equal(stripe.pbr.baseColorTexture.index,0);
  const repeat=await deliver('repeat',512);
  assert.deepEqual(repeat.dims,[[512,512]]);
  assert.ok(repeat.receipt.reusedTextureSets.includes(slot));
  const native8k=await deliver('stripe-8k',8192);
  assert.deepEqual(native8k.dims,[[8192,8192]]);
  assert.equal(native8k.pbr.baseColorTexture.index,0);

  // An older copy of the clip must not overwrite the first editor's change.
  const clip=path.join(tmp.path,'clip.json');
  const saveClip=revision=>edit('animation','--from',clip,'--if-revision',String(revision));
  const revision=edit('studio','inspect','--brief').revision;
  await fs.writeFile(clip,JSON.stringify({start:1,end:48,fps:24,tracks:[]}));
  const first=saveClip(revision);
  await fs.writeFile(clip,JSON.stringify({...first.animation,end:72}));
  assert.throws(()=>saveClip(revision),/conflict/);
  assert.deepEqual(edit('animation'),first.animation);
  assert.equal(edit('studio','inspect','--brief').revision,first.revision);
}finally{
  server.kill();
  await done;
}
