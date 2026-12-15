import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {stageMsvc} from './build-profile.mjs';

test('portable CLI, paint tools and the optional denoiser resolve their own x64 runtime',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-msvc-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const bundle=path.join(root,'desktop'),workspace=path.join(bundle,'resources/workspace');
  const consoleRoot=path.join(workspace,'workbench/console');
  const denoiser=path.join(consoleRoot,'oidn/bin'),source=path.join(root,'redist');
  const names=['vcruntime140.dll','vcruntime140_1.dll','msvcp140.dll'];
  await fs.mkdir(source);
  for(const name of [...names,'debug-runtime.dll'])await fs.writeFile(path.join(source,name),name);
  const checked=[];
  const stage=()=>stageMsvc({bundle,workspace,checkWindowsBinary:async file=>{
    assert.equal(path.dirname(file),source);
    checked.push(path.basename(file));
  }},source);
  await stage();
  assert.deepEqual(await fs.readdir(path.join(bundle,'bin')),names.slice(0,1));
  assert.deepEqual(await fs.readdir(consoleRoot),names.slice(0,1));
  await fs.mkdir(denoiser,{recursive:true});
  await fs.writeFile(path.join(denoiser,'OpenImageDenoise.dll'),'oidn');
  await stage();
  assert.deepEqual(new Set(checked),new Set(names));
  for(const name of names)assert.equal(await fs.readFile(path.join(denoiser,name),'utf8'),name);
  assert.equal((await fs.readdir(denoiser)).includes('debug-runtime.dll'),false);
  await fs.unlink(path.join(source,'msvcp140.dll'));
  await assert.rejects(stage(),{code:'ENOENT'});
});
