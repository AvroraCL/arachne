import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import sharp from 'sharp';
import {renderLesson} from '../scripts/lesson/render-lesson.mjs';

test('fixed steps and explicit hero share the same PNG and timed WebP sequence',async()=>{
  await using run=await createTestRun('lesson-frames-');
  const dir=run.path;
  await sharp({create:{width:960,height:810,channels:3,background:'#35383c'}}).png().toFile(path.join(dir,'stage.png'));
  const frame={image:'stage.png',step:1,total:1,title:'Create',keys:[{key:'ADD',label:'Cube'}],active:0,duration_ms:125};
  const manifest=path.join(dir,'lesson.json');
  await fs.writeFile(manifest,JSON.stringify({title:'Desk',frames:[frame,{...frame,progress:1},{...frame,type:'hero'}]}));
  const output=path.join(dir,'lesson.webp'),framesDir=path.join(dir,'frames');
  const r=await renderLesson({manifest,output,framesDir,width:720});
  assert.equal(r.compositeFrames,3);
  assert.equal(r.durationMs,375);
  assert.equal(r.width,720);
  assert.equal(r.height,405);
  const timing=JSON.parse(await fs.readFile(path.join(framesDir,'duration.json'),'utf8'));
  assert.deepEqual(timing.durationsMs,[125,125,125]);
  assert.equal((await fs.readdir(framesDir)).filter(x=>x.endsWith('.png')).length,3);
  await assert.rejects(renderLesson({manifest,output,framesDir,width:720}),/exists/);
  assert.equal((await fs.stat(output)).size,r.bytes);
  await fs.unlink(output); // No retry here: the encoder must have released its output.
});

test('rejects oversized frame buffers before creating output',async()=>{
  await using run=await createTestRun('lesson-frames-');
  const dir=run.path;
  const manifest=path.join(dir,'lesson.json'),output=path.join(dir,'large.webp');
  await fs.writeFile(manifest,JSON.stringify({title:'Desk',frames:Array.from({length:160},()=>({image:'missing.png',step:1,total:1}))}));
  await assert.rejects(renderLesson({manifest,output,width:1440}),/buffer exceeds/);
  await assert.rejects(fs.stat(output),e=>e.code==='ENOENT');
});
