import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createBlenderAdapter} from '../plugins/blender/index.mjs';

async function fixture(){
  const dir=await fs.mkdtemp(path.join(process.env.ARACHNE_BLENDER_TEST_TMP||os.tmpdir(),'blender-test-'));
  const executable=path.join(dir,process.platform==='win32'?'blender.exe':'blender');
  const data=path.join(dir,'data'),root=path.join(dir,'3.2','scripts','addons'),users=path.join(dir,'users');
  for(const entry of [data,root,users])await fs.mkdir(entry,{recursive:true});
  await fs.writeFile(executable,'never launch a program just to list plugins');
  return {dir,executable,data,root,users,async [Symbol.asyncDispose](){
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }};
}

const addon='bl_info = {"name":"Safe Name", "version":(4, 7, 7), "blender":(3, 2, 0)}\nraise RuntimeError("do not import")';
test('native discovery is static and binds approval to the full selected add-on snapshot',async()=>{
  await using f=await fixture();
  await fs.writeFile(path.join(f.root,'demo_X.py'),addon);
  await fs.writeFile(path.join(f.root,'skip.zip'),'not an add-on');
  await fs.mkdir(path.join(f.users,'package'));
  await fs.writeFile(path.join(f.users,'package','__init__.py'),addon);
  const resource=path.join(f.users,'package','helper.py');
  await fs.writeFile(resource,'rate = 1');
  const plain=createBlenderAdapter(f);
  const [item]=await plain.discover();
  assert.deepEqual((await plain.discover()).map(p=>p.id),['blender.demo_x']);
  assert.equal(item.name,'Safe Name');
  assert.equal(item.version,'4.7.7');
  assert.equal(item.module,'demo_X');
  assert.match(item.hash,/^[0-9a-f]{64}$/);
  const adapter=createBlenderAdapter({...f,userRoots:[f.users]});
  const found=await adapter.discover();
  assert.equal(found.length,2);
  const user=found.find(p=>p.id==='blender.user.package');
  assert.equal(user.source,'user');
  assert.ok(!JSON.stringify(found).includes(path.basename(f.dir)));
  await assert.rejects(adapter.describe(user.id),{status:403});
  await fs.writeFile(resource,'rate = 2');
  await assert.rejects(adapter.describe(user.id,{hash:user.hash}),{status:409});
  assert.notEqual((await adapter.discover({refresh:true})).find(p=>p.id===user.id).hash,user.hash);
  await assert.rejects(adapter.describe('blender.../package',{hash:user.hash}),{status:404});
  assert.deepEqual(await fs.readdir(f.data),[]);
});
test('metadata-only manifests are discoverable and repeated installation roots do not shadow bundled plugins',async()=>{
  await using f=await fixture();
  await fs.writeFile(path.join(f.root,'bundle.py'),addon);
  const sample=path.join(f.users,'sample');
  await fs.mkdir(sample);
  await fs.writeFile(path.join(sample,'__init__.py'),'raise RuntimeError("read metadata only")');
  await fs.writeFile(path.join(sample,'blender_manifest.toml'),'name = "Native extension"\nversion = "1.2.3"\n');
  const adapter=createBlenderAdapter({...f,userRoots:[f.root,f.users,f.users]});
  const [bundled,user]=await adapter.discover();
  assert.equal(bundled.source,'bundled');
  assert.equal(user.id,'blender.user.sample');
  assert.equal(user.name,'Native extension');
  assert.equal(user.version,'1.2.3');
  await fs.symlink(f.root,path.join(sample,'link'),'junction');
  assert.deepEqual((await adapter.discover({refresh:true})).map(item=>item.id),['blender.bundle']);
});
test('a redirected user package and ambiguous module names cannot be selected',async()=>{
  await using f=await fixture();
  const outside=path.join(f.dir,'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'__init__.py'),addon);
  await fs.symlink(outside,path.join(f.users,'redirect'),'junction');
  for(const dir of [f.users,outside])await fs.writeFile(path.join(dir,'same.py'),addon);
  const adapter=createBlenderAdapter({...f,userRoots:[f.users,outside]});
  assert.deepEqual(await adapter.discover(),[]);
});
test('source pages read the verified entry as UTF-8 without registration or path selection',async()=>{
  await using f=await fixture();
  await fs.mkdir(path.join(f.users,'sample'));
  const source='# 测试文本 😀\n'+addon;
  await fs.writeFile(path.join(f.users,'sample','__init__.py'),source);
  const other=path.join(f.users,'sample','other.py');
  await fs.writeFile(other,'private = True');
  const adapter=createBlenderAdapter({...f,userRoots:[f.users]});
  const [{id,hash}]=await adapter.discover();
  await assert.rejects(adapter.source(id),{status:403});
  await assert.rejects(adapter.source(id,{hash,offset:3}),{status:400});
  await assert.rejects(adapter.source(id,{hash,limit:1}),{status:400});
  let offset=0,content='';
  do{
    const page=await adapter.source(id,{hash,limit:8,offset,file:'other.py'});
    assert.equal(page.hash,hash);
    assert.equal(page.file,'sample/__init__.py');
    assert.equal(page.offset,offset);
    assert.equal(page.total_bytes,Buffer.byteLength(source));
    content+=page.source;
    offset=page.next_offset;
  }while(offset!==null);
  assert.equal(content,source);
  await fs.appendFile(other,'\nnew = True');
  await assert.rejects(adapter.source(id,{hash}),{status:409});
  assert.deepEqual(await fs.readdir(f.data),[]);
});
test('invalid context, operator, GLB references and output folders are refused before launch',async()=>{
  await using f=await fixture();
  await fs.writeFile(path.join(f.root,'demo.py'),addon);
  const adapter=createBlenderAdapter(f);
  const [{id,hash}]=await adapter.discover();
  const output=path.join(f.dir,'output');
  await fs.mkdir(output);
  const request={id,hash,operator:'mesh.demo',output};
  for(const patch of [{operator:'wm.open_mainfile'}, {operator:'mesh.demo()'}, {params:{filepath:'foo'}},
    {params:{python:'print(1)'}},{params:{scale:Infinity}},{params:{steps:[1,'x']}},
    {context:{scene:'../x'}},{context:{mode:'SCRIPT'}},{context:{file:'source.blend'}},
    {input:'relative.glb'},{output:'relative'}]){
    await assert.rejects(adapter.run({...request,...patch}),{status:400});
  }
  const input=path.join(f.dir,'project.glb');
  const json=Buffer.from(JSON.stringify({asset:{version:'2.0'},buffers:[{byteLength:4}],images:[{uri:'../private.png'}]}));
  const padded=Math.ceil(json.length/4)*4,bytes=Buffer.alloc(28+padded+4);
  [0x46546c67,2,bytes.length,padded,0x4e4f534a].forEach((value,index)=>bytes.writeUInt32LE(value,4*index));
  bytes.fill(32,20,20+padded);
  json.copy(bytes,20);
  bytes.writeUInt32LE(4,20+padded);
  bytes.writeUInt32LE(0x004e4942,24+padded);
  await fs.writeFile(input,bytes);
  await assert.rejects(adapter.run({...request,input}),{status:400});
  await fs.writeFile(path.join(output,'keep.txt'),'safe');
  await assert.rejects(adapter.run(request),{status:400});
  assert.equal(await fs.readFile(path.join(output,'keep.txt'),'utf8'),'safe');
  await assert.rejects(adapter.describe(id,{hash,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.deepEqual(await fs.readdir(f.data),[]);
});
