import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {blenderExecutable,pythonExecutable} from './python-runtime.mjs';

test('Windows honors the Blender override and can fall back to PATH',()=>{
  assert.equal(blenderExecutable({...process.env,ARACHNE_BLENDER:'D:\\Blender 便携版\\blender.exe'},'win32'),
    'D:\\Blender 便携版\\blender.exe');
  const env={...process.env,ARACHNE_BLENDER:'',ProgramW6432:'',ProgramFiles:'',LOCALAPPDATA:''};
  assert.equal(blenderExecutable(env,'win32'),'blender.exe');
});

test('Windows finds the newest installed Blender with an executable',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'Arachne 工作台 '));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const programFiles=path.join(folder,'Program Files');
  const localAppData=path.join(folder,'Local AppData');
  const foundation=path.join(programFiles,'Blender Foundation');
  function install(root,name){
    const file=path.join(root,name,'blender.exe');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'');
    return file;
  }
  const old=install(foundation,'Blender 5.2');
  const latest=install(foundation,'Blender 5.10');
  fs.mkdirSync(path.join(foundation,'Blender 6.0'),{recursive:true});
  fs.writeFileSync(path.join(foundation,'Blender 7.0'),'');
  const user=install(path.join(localAppData,'Programs','Blender Foundation'),'Blender 5.3');
  const env={...process.env,ARACHNE_BLENDER:'',ProgramW6432:'',ProgramFiles:programFiles,LOCALAPPDATA:localAppData};
  assert.equal(blenderExecutable(env,'win32'),latest);
  fs.unlinkSync(latest);
  assert.equal(blenderExecutable(env,'win32'),old);
  fs.unlinkSync(old);
  assert.equal(blenderExecutable(env,'win32'),user);
});

test('native Blender fingerprints preserve multi-chunk files and ordered UV bytes',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from hashlib import sha256
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
from types import SimpleNamespace as Record
from blender_fingerprint import sha256_file
from blender_uv import uv_stream
from tests.python_reference.paint_kernel import native_paint_library

if native_paint_library() is None:
    print('unbuilt')
    raise SystemExit(0)

with TemporaryDirectory() as tmp:
    file = Path(tmp) / '贴图 01.bin'
    for payload in (b'', bytes(range(256)) * 8195):
        file.write_bytes(payload)
        assert sha256_file(file) == sha256(payload).hexdigest()
    try:
        sha256_file(file.with_name('不存在.png'))
    except OSError as error:
        assert '不存在.png' in str(error)
    else:
        raise AssertionError('missing file was accepted')

class LayerData:
    def __len__(self):
        return 1

    def foreach_get(self, attribute, out):
        assert attribute == 'uv'
        out[0], out[1] = -0.0, 0.75

def mesh(name, layer, values):
    return Record(type='MESH', name=name, data=Record(uv_layers=[Record(name=layer, data=values)]))

scene = Record(objects=[mesh('机身', '原 UV', LayerData()), Record(type='LIGHT'), mesh('A', '空层', [])])
expected = 'A空层机身原 UV'.encode('utf-8') + pack('<ff', -0.0, 0.75)
def uv_fingerprint(scene):
    return uv_stream(item for item in scene.objects if item.type == 'MESH')

assert uv_fingerprint(scene) == sha256(expected).hexdigest()
assert uv_fingerprint(Record(objects=[])) == sha256(b'').hexdigest()

class BrokenLayer(LayerData):
    def foreach_get(self, attribute, out):
        raise ValueError('UV read failed')

try:
    uv_fingerprint(Record(objects=[mesh('机身', '原 UV', BrokenLayer())]))
except ValueError as error:
    assert str(error) == 'UV read failed'
else:
    raise AssertionError('failed UV chunk was accepted')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for the fingerprint bridge');
  else assert.equal(result,'native');
});
