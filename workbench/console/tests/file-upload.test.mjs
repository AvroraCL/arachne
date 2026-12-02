import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {stageMultipartUpload,stageRawUpload} from '../file-upload.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const options={skip:!existsSync(paintToolsPath())&&'build the Rust workbench tools for upload staging'};
const formatError='上传数据不完整，请重新选择文件';
const sizeError='请求过大';

test('Rust streams browser model uploads into ordered scratch files',options,async t=>{
  const scratch=await mkdtemp(path.join(os.tmpdir(),'arachne-upload-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const model=Buffer.from('{"asset":{"version":"2.0"}}');
  const data=Buffer.alloc(2*1024*1024+17,0xa5);
  const form=new FormData();
  form.append('model',new Blob([model]),'模型.gltf');
  form.append('unused',new Blob(['ignore']),'unused.bin');
  form.append('attachment',new Blob([data]),'附件 "位置".bin');
  form.append('attachment',new Blob(['over limit']),'extra.bin');
  const request=new Response(form);
  const files=await stageMultipartUpload(request.body,scratch,request.headers.get('content-type'),'gltf',1,formatError,data.length+4096,sizeError);
  assert.deepEqual(files,{
    model:[{name:'模型.gltf',bytes:model.length}],
    attachment:[{name:'附件 "位置".bin',bytes:data.length},null],
  });
  assert.deepEqual((await readdir(scratch)).sort(),['attachment-0','incoming.gltf']);
  assert.deepEqual(await readFile(path.join(scratch,'incoming.gltf')),model);
  assert.deepEqual(await readFile(path.join(scratch,'attachment-0')),data);
});

test('invalid multipart and the HTTP size error remain distinct',options,async t=>{
  const scratch=await mkdtemp(path.join(os.tmpdir(),'arachne-upload-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const type='multipart/form-data; boundary=upload';
  const prefix=Buffer.from('--upload\r\nContent-Disposition: form-data; name="image"; filename="color.png"\r\n\r\n');
  await assert.rejects(stageMultipartUpload([prefix,Buffer.from('incomplete')],
    scratch,type,'material',16,formatError,4096,sizeError),{message:formatError});
  const complete=Buffer.from('--upload--\r\n');
  assert.deepEqual(await stageMultipartUpload([complete],scratch,type,'material',16,
    formatError,complete.length,sizeError),{image:[]});
  await assert.rejects(stageMultipartUpload([complete,Buffer.from('extra')],
    scratch,type,'material',16,formatError,complete.length,sizeError),{message:sizeError,status:413});
});

test('raw uploads preserve exact-size data and reject collisions and truncated sources',options,async t=>{
  const scratch=await mkdtemp(path.join(os.tmpdir(),'arachne-upload-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const file=path.join(scratch,'incoming.glb');
  const data=Buffer.alloc(2*1024*1024+17,0xc3);
  await stageRawUpload([data.subarray(0,619),data.subarray(619)],file,data.length,sizeError);
  await assert.rejects(stageRawUpload([Buffer.from('other')],file,data.length,sizeError),
    /无法暂存上传文件/);
  assert.deepEqual(await readFile(file),data);
  const disconnected=Error('client disconnected');
  async function* truncated(){
    yield data.subarray(0,619);
    throw disconnected;
  }
  await assert.rejects(stageRawUpload(truncated(),path.join(scratch,'truncated.zip'),data.length,sizeError),
    error=>error===disconnected);
});

test('an oversized upload is rejected while the source remains open',options,async t=>{
  const scratch=await mkdtemp(path.join(os.tmpdir(),'arachne-upload-'));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  const file=path.join(scratch,'delivery.zip');
  const remaining=Promise.withResolvers();
  async function* slowUpload(){
    yield Buffer.from('12345');
    await remaining.promise;
  }
  const timeout=AbortSignal.timeout(5000);
  try{
    await assert.rejects(Promise.race([
      stageRawUpload(slowUpload(),file,4,sizeError),
      new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(timeout.reason),{once:true})),
    ]),{message:sizeError,status:413});
    assert.equal(await readFile(file,'utf8'),'1234');
  }finally{remaining.resolve();}
});
