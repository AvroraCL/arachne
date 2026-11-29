import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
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

test('native text assets preserve font fallback, paragraph effects and legacy raster pixels',{
  skip:!existsSync(tool)&&'build the Rust workbench tools for text rendering'
},t=>{
  const temp=mkdtempSync(path.join(os.tmpdir(),'arachne-text-字体-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const config=path.join(temp,'文字 参数.json'),output=path.join(temp,'文字 图像.png');
  const font=path.join(root,'public/fonts/ibm-plex-mono/IBMPlexMono-Regular.ttf');
  const imported=path.join(temp,'font-等宽字体.ttf');
  copyFileSync(font,imported);
  const base={content:'设备 AV-4\nA\u0301 Service',fontSize:48,weight:400,align:'center',color:'#e2c795'};
  const modern={...base,font:'plexMono',tracking:-3,box:{width:140,height:150},
    effects:{outline:{width:5,color:'#234567'},shadow:{x:-7,y:5,opacity:52,blur:4,color:'#12000a'},
      gradient:{start:'#def123',end:'#1a56bd',angle:-41},overlay:{color:'#ed1234'}}};
  const env={...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')};
  // Decoded RGBA and origins captured from the previous Pillow BASIC desktop renderer.
  for(const [style,primary,origin,pixels] of [
    [base,han,[2,2],[211,111,'45b32018d359ed75502bdb711fba392a4ad97b792bf11d5455475fbc542bfc3d']],
    [modern,font,[26,14],[178,188,'5ed5341acbbdc412955a725c45437a8c0fc23ea12c2e36d18d1e3b3e44ef69ee']]
  ]){
    writeFileSync(config,JSON.stringify(style));
    assert.deepEqual(JSON.parse(execFileSync(tool,['text-asset',config,han,output,primary],{env,encoding:'utf8'})),origin);
    const decoded=execFileSync(pythonExecutable(),['-B','-c',`
import hashlib, json, sys
from PIL import Image
with Image.open(sys.argv[1]) as image:
    assert image.mode == 'RGBA'
    print(json.dumps([*image.size, hashlib.sha256(image.tobytes()).hexdigest()]))
`,output],{encoding:'utf8'});
    assert.deepEqual(JSON.parse(decoded),pixels);
  }

  writeFileSync(config,JSON.stringify({...modern,content:'A\u200d\ufe0f\n设备'}));
  const missing=spawnSync(tool,['text-asset',config,han,path.join(temp,'未生成.png'),imported],{env,encoding:'utf8'});
  assert.notEqual(missing.status,0);
  assert.equal(missing.stdout,'');
  assert.match(missing.stderr,/所选字体缺少字形：备 设/);
});
