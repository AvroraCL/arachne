import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {pythonExecutable} from '../python-runtime.mjs';

test('mesh masks retain ID alpha, integer grayscale and signed curvature levels',()=>{
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import io,struct,tempfile,zlib
from pathlib import Path
from PIL import Image
from mesh_maps import extract_mask

def chunk(name,data):
 return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data))

def mask(file,mode,color=None):
 with Image.open(io.BytesIO(extract_mask(file,mode,color))) as image:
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
`],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});
