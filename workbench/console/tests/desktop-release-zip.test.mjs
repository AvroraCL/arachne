import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from '../python-runtime.mjs';

const tool=paintToolsPath();

test('desktop ZIP interchanges with Python zipfile and preserves bundle paths and data',{
  skip:!existsSync(tool)&&'build the Rust workbench tools for release packaging'
},t=>{
  const temp=mkdtempSync(path.join(os.tmpdir(),'arachne-release-zip-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const upstream=path.join(temp,'运行时.zip'),bundle=path.join(temp,'阿拉克涅 便携版'),output=path.join(temp,'发布.zip');
  const python=(code,...paths)=>execFileSync(pythonExecutable(),['-B','-X','utf8','-c',code,...paths]);
  python(String.raw`
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
import sys
with ZipFile(sys.argv[1],'w') as archive:
    archive.writestr('Arachne.exe',bytes(range(256))*17,ZIP_DEFLATED)
    archive.writestr('resources/示例 空格.json','{"scene":1}'.encode(),ZIP_STORED)
    archive.writestr('resources/empty.txt',b'')
    with archive.open('resources/runtime/python313.zip','w',force_zip64=True) as member:
        member.write(b'\x00\x01\x02\xff')
`,upstream);
  execFileSync(tool,['unpack-release',upstream,bundle]);
  assert.equal(readFileSync(path.join(bundle,'Arachne.exe')).length,256*17);
  assert.equal(readFileSync(path.join(bundle,'resources','示例 空格.json'),'utf8'),'{"scene":1}');
  assert.deepEqual(readFileSync(path.join(bundle,'resources','runtime','python313.zip')),Buffer.from([0,1,2,255]));
  execFileSync(tool,['pack-release',bundle,output]);
  python(String.raw`
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import sys
with ZipFile(sys.argv[1]) as old, ZipFile(sys.argv[2]) as new:
    root=Path(sys.argv[3]).name
    assert new.namelist()==[root+'/'+member for member in sorted(old.namelist())]
    assert new.testzip() is None
    for member in old.namelist():
        name=root+'/'+member
        assert new.getinfo(name).compress_type==ZIP_DEFLATED
        assert new.read(name)==old.read(member), name
`,upstream,output,bundle);
});
