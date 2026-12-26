import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {paintToolsExecutable} from '../paint-tools.mjs';

test('render intake checks aspect before writing, validates the stream and preserves 16-bit samples',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'arachne-wide-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entry={name:'render.png',source:path.join(dir,'render.png'),destination:path.join(dir,'new.png'),
    openWorkingSpace:'srgb',renderAspect:[2,1]};
  const manifest=path.join(dir,'maps.json');
  const run=()=>JSON.parse(execFileSync(paintToolsExecutable(),['prepare-render-photo',manifest],{stdio:'pipe'}))[0];
  const raw=Uint16Array.from({length:6*4*4},(_,i)=>(i*1279)%65535);
  const png=await sharp(raw,{raw:{width:6,height:4,channels:4}}).toColourspace('rgb16').png().toBuffer();
  await writeFile(entry.source,png);
  await writeFile(manifest,JSON.stringify([entry]));
  assert.throws(run,/宽高比/);
  await assert.rejects(readFile(entry.destination),{code:'ENOENT'});
  entry.renderAspect=[3,2];
  await writeFile(manifest,JSON.stringify([entry]));
  await writeFile(entry.source,png.subarray(0,-12));
  assert.throws(run);
  await rm(entry.destination,{force:true});
  await writeFile(entry.source,png);
  const {id,document}=run();
  assert.equal(document.bitDepth,16);
  const pixels=source=>sharp(source).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  assert.deepEqual(await pixels(path.join(dir,'prepared','paint-'+id+'.png')),await pixels(png));
});

test('EXR companion RGBA preview streams unchanged or supplies only checked placement for data layers',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'arachne-layout-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const entry={name:'frame.png',source:path.join(dir,'render.png'),destination:path.join(dir,'new.png'),
    openWorkingSpace:'srgb',renderAspect:[3,2],renderFrame:[3,5,100,70,150,90]};
  const raw=Buffer.from(Array.from({length:6*4*4},(_,i)=>(i*91)%256));
  const png=await sharp(raw,{raw:{width:6,height:4,channels:4}}).png().toBuffer();
  const manifest=path.join(dir,'maps.json'),prepared=path.join(dir,'prepared');
  async function run(options={}){
    await writeFile(manifest,JSON.stringify([{...entry,...options}]));
    return JSON.parse(execFileSync(paintToolsExecutable(),['prepare-render-photo',manifest],{stdio:'pipe'}))[0];
  }
  const only={renderLayoutOnly:true};
  await writeFile(entry.source,png.subarray(0,-12));
  await assert.rejects(run(only),/PNG/);
  await writeFile(entry.source,png);
  await assert.rejects(run({...only,renderAspect:[1,1]}),/宽高比/);
  const geometry=await run(only);
  assert.deepEqual(await readdir(prepared),[]);
  await assert.rejects(readFile(entry.destination),{code:'ENOENT'});
  await rm(prepared,{recursive:true});
  const {id,document,...location}=await run();
  assert.deepEqual(geometry,location);
  assert.equal(document.colorSpace,'srgb');
  assert.equal(document.bitDepth,undefined);
  const staged=path.join(prepared,'paint-'+id+'.png');
  assert.deepEqual(await sharp(staged).raw().toBuffer(),raw);
  await rm(prepared,{recursive:true});
  const converted=await run({openWorkingSpace:'display-p3'});
  assert.equal(converted.document.colorSpace,'display-p3');
  assert.notEqual(id,converted.id);
});
