import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {pythonExecutable} from '../python-runtime.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

test('mesh masks retain ID alpha, integer grayscale and signed curvature levels',{
  skip:existsSync(paintToolsPath())?false:'build the Rust workbench tools for mesh mask verification'
},()=>{
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import struct,subprocess,sys,tempfile,zlib
from pathlib import Path
from PIL import Image

def chunk(name,data):
 return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data))

def mask(file,mode,color=None):
 out=file.with_name('生成的蒙版.png')
 result=subprocess.run([sys.argv[1],'extract-mesh-mask',str(file),mode,str(out),
                        *([color] if color else [])],capture_output=True,encoding='utf-8')
 if result.returncode: raise ValueError(result.stderr.strip())
 with Image.open(out) as image:
  assert image.mode=='L'
  return list(image.tobytes())

with tempfile.TemporaryDirectory() as tmp:
 path=Path(tmp)/'颜色 ID.png'
 rgba=Image.new('RGBA',(2,2))
 rgba.putdata([(18,52,86,0),(18,52,86,1),(18,52,85,255),(0,0,0,255)])
 rgba.save(path)
 assert mask(path,'id','#123456')==[0,255,0,0]

 gray=Path(tmp)/'灰度 16 位.png'
 data=struct.pack('>6H',0,127,128,254,255,256)
 gray.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',6,1,16,0,0,0,0))
                  +chunk(b'tRNS',b'\x01\x00')+chunk(b'IDAT',zlib.compress(b'\0'+data))+chunk(b'IEND',b''))
 assert mask(gray,'id','#ffffff')==[0,0,0,0,255,255]
 for mode,expected in [
  ('convex',[0,0,0,253,255,255]),('concave',[255,2,0,0,0,0]),('cavity',[255,128,127,1,0,0])
 ]:
  assert mask(gray,mode)==expected
 try:
  mask(gray,'id','#000000')
 except ValueError as error:
  assert str(error)=='所选 ID 在贴图内没有有效像素'
 else:
  raise AssertionError('transparent source selected')
`,paintToolsPath()],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});
