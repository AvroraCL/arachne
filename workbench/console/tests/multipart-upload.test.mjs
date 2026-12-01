import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {stageMultipartUpload} from '../multipart-upload.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const options={skip:!existsSync(paintToolsPath())&&'build the Rust workbench tools for upload staging'};
const formatError='上传数据不完整，请重新选择文件';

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
  const files=await stageMultipartUpload(request.body,scratch,request.headers.get('content-type'),'gltf',1,formatError);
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
  await assert.rejects(stageMultipartUpload([prefix,Buffer.from('incomplete')],scratch,type,'material',16,formatError),
    {message:formatError});
  const tooLarge=Object.assign(Error('请求过大'),{status:413});
  async function* oversized(){
    yield Buffer.from('--upload--\r\n');
    throw tooLarge;
  }
  await assert.rejects(stageMultipartUpload(oversized(),scratch,type,'material',16,formatError),error=>error===tooLarge);
});
