import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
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
