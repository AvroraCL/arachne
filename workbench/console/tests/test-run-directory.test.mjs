import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createTestRun} from './test-run-directory.mjs';

const parent=path.resolve(import.meta.dirname,'../test-data/runs');
const missing=dir=>assert.rejects(fs.access(dir),{code:'ENOENT'});

test('parallel runs clean their own projects on return and on exceptions',async()=>{
  let first,second;
  {
    await using active=await createTestRun('parallel-',{keep:false});
    first=active.path;
    assert.equal(path.dirname(first),parent);
    const sentinel=path.join(first,'project.json');
    await fs.writeFile(sentinel,'active');
    await assert.rejects(async()=>{
      await using failed=await createTestRun('parallel-',{keep:false});
      second=failed.path;
      assert.notEqual(first,second);
      await fs.mkdir(path.join(second,'model-sources'));
      await fs.writeFile(path.join(second,'model-sources','surface.npz'),'fixture');
      throw Error('fixture failure');
    },/fixture failure/);
    await missing(second);
    assert.equal(await fs.readFile(sentinel,'utf8'),'active');
  }
  await missing(first);
});

test('a run cannot escape the scratch root or remove a replacement directory',async()=>{
  for(const prefix of ['../data-','C:\\projects-','/tmp/-','']){
    await assert.rejects(createTestRun(prefix),/Invalid test directory prefix/);
  }
  await using outer=await createTestRun('outer-',{keep:false});
  const run=await createTestRun('replace-',{keep:false});
  assert.equal(path.dirname(run.path),parent);
  await fs.rename(run.path,path.join(outer.path,'original'));
  await fs.mkdir(run.path);
  try{
    await assert.rejects(run[Symbol.asyncDispose](),/Test directory changed/);
    assert.ok((await fs.stat(run.path)).isDirectory());
  }finally{await fs.rmdir(run.path);}
});
