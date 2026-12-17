import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

const run=async(dir,...args)=>JSON.parse((await promisify(execFile)(process.execPath,
  [path.resolve(import.meta.dirname,'../scripts/frame-sheet.mjs'),...args],{cwd:dir})).stdout);
const image=(file,background)=>sharp({create:{width:90,height:120,channels:3,background}}).png().toFile(file);

test('frame sheet samples by numeric order, keeps gaps and endpoints, never overwrites',async()=>{
  await using tmp=await createTestRun('frames-');
  const dir=tmp.path;
  const sheet=(...args)=>run(dir,'--frames','.',...args,'--output','sheet.png');
  await assert.rejects(sheet(),/frame_/);
  await image(path.join(dir,'frame_000002.png'),'blue');
  assert.deepEqual((await run(dir,'--frames','.','-o','one.png')).files,['frame_000002.png']);
  for(const n of [200,3,10,7])await image(path.join(dir,'frame_'+n+'.png'),'red');
  assert.deepEqual((await sheet('--count','3')).files,['frame_000002.png','frame_7.png','frame_200.png']);
  const file=path.join(dir,'sheet.png'),before=await readFile(file);
  await assert.rejects(sheet(),/已存在/);
  assert.deepEqual(await readFile(file),before);
  await assert.rejects(sheet('--count','1'),/count/);
  await assert.rejects(sheet('one.png'));
});

test('explicit view order is reflected in pixels, bad input leaves no output',async()=>{
  await using tmp=await createTestRun('views-');
  const dir=tmp.path,files=['z & 侧面.png','a.png'];
  await image(path.join(dir,files[0]),'red');
  await writeFile(path.join(dir,files[1]),'corrupt');
  const build=()=>run(dir,...files,'--columns','2','-o','sheet.png');
  await assert.rejects(build());
  await image(path.join(dir,files[1]),'blue');
  assert.deepEqual((await build()).files,files);
  const {data,info}=await sharp(path.join(dir,'sheet.png')).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const pixel=x=>[...data.subarray(3*(120*info.width+x),3*(120*info.width+x+1))];
  assert.deepEqual(pixel(Math.floor(info.width/4)),[255,0,0]);
  assert.deepEqual(pixel(Math.floor(3*info.width/4)),[0,0,255]);
});
