import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from '../python-runtime.mjs';

const tool=paintToolsPath(),root=path.resolve(import.meta.dirname,'..');
const plex=path.join(root,'public/fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf');
const han=path.join(root,'public/SourceHanSansSC-VF.ttf');

test('project font metadata preserves names and named variable weights without Python',{
  skip:!existsSync(tool)&&'build the Rust workbench tools for font import'
},t=>{
  const temp=mkdtempSync(path.join(os.tmpdir(),'arachne-fonts-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const env={...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')};
  const parse=file=>JSON.parse(execFileSync(tool,['font-metadata',file],{env,encoding:'utf8'}));
  assert.deepEqual(parse(plex),{family:'IBM Plex Mono',style:'Bold',weight:700,italic:false,weights:[[700,'Bold']]});
  assert.deepEqual(parse(han),{family:'Source Han Sans SC VF',style:'ExtraLight',weight:250,italic:false,
    weights:[[250,'ExtraLight'],[300,'Light'],[350,'Normal'],[400,'Regular'],[500,'Medium'],[700,'Bold'],[900,'Heavy']]});

  const broken=path.join(temp,'损坏 字体.ttf'),bytes=readFileSync(plex);
  for(let i=0;i<bytes.readUInt16BE(4);i++){
    const at=12+i*16;
    if(bytes.toString('ascii',at,at+4)==='name')bytes.writeUInt32BE(bytes.length,at+8);
  }
  writeFileSync(broken,bytes);
  const failure=spawnSync(tool,['font-metadata',broken],{env,encoding:'utf8'});
  assert.notEqual(failure.status,0);
  assert.equal(failure.stdout,'');
  assert.match(failure.stderr,/无法读取该字体/);
});

test('native text layout checks the requested glyphs and provides ordered variation coordinates',{
  skip:!existsSync(tool)&&'build the Rust drawing kernel for font layout'
},()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',String.raw`
import sys
from pathlib import Path
from paint_kernel import font_layout_kernel

plex, han = map(Path, sys.argv[1:])
check = font_layout_kernel()
words = 'AÉΩ简🦈'
supported, axes = check(plex,words,700)
assert supported == set(map(ord,'AÉ')), supported
assert axes == []
supported, axes = check(han,words,530)
assert supported == set(map(ord,'AÉΩ简')), supported
assert axes == [530.0], axes
`,plex,han],{cwd:root});
});
