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

test('Rust paragraph flow preserves mixed-font wrapping, combining marks and shaping runs',{
  skip:!existsSync(tool)&&'build the Rust drawing kernel for text composition'
},()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',String.raw`
from paint_kernel import text_flow_kernel

class Primary:
    def getlength(self, text):
        if text == 'AV':
            return 9
        return 5 * len(text.replace('\u0301', ''))

class Fallback:
    def getlength(self, text):
        assert text == '字', text
        return 8

primary, fallback = Primary(), Fallback()
flow = text_flow_kernel()
content = 'AV-12\u3000字A\u0301\n\nAV'
coverage = set(map(ord, 'AV-12\u3000\u0301'))
result = flow(content, (primary,fallback), coverage, {'width':27,'height':90}, (8,2), 12, 0, False, 1)
assert result == (27,90,[
    (2,8,'AV-12',primary), (14,20,'字',fallback), (22,20,'A\u0301',primary), (18,44,'AV',primary),
]), result

result = flow('AV', (primary,fallback), coverage, {}, (8,2), 12, -6, False, 0)
assert result == (6,10,[(0,8,'A',primary),(1,8,'V',primary)]), result

try:
    flow('A\u200d\ufe0f\n字M字', (primary,fallback), coverage, {}, (8,2), 12, 0, True, 0)
except ValueError as error:
    assert str(error) == '所选字体缺少字形：M 字', error
else:
    raise AssertionError('A project font with missing glyphs must not be silently replaced')
`],{cwd:root});
});
