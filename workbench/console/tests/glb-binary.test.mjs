import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {pythonExecutable} from '../python-runtime.mjs';

test('GLB binary framing and interleaved accessors preserve source bytes and normalized UV fingerprints',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import hashlib
import json
import struct
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from model_glb import Model
from paint_glb import read_glb,write_glb
from paint_kernel import glb_binary_kernels

kernels=glb_binary_kernels()
if kernels is None:
    print('unbuilt')
    raise SystemExit(0)
_,_,decode=kernels

def invalid(method, message):
    try:
        method()
    except ValueError as error:
        assert message in str(error),(message,error)
    else:
        raise AssertionError(message+' was not reported')

for code,kind in ((5120,'i1'),(5121,'u1'),(5122,'<i2'),(5123,'<u2'),(5125,'<u4'),(5126,'<f4')):
    dtype=np.dtype(kind)
    if dtype.kind=='f':
        values=np.array([[-0.,.125,-.25],[1.,np.finfo(dtype).tiny,-1.]],dtype=dtype)
    else:
        bounds=np.iinfo(dtype)
        values=np.array([[bounds.min,1,bounds.max],[0,bounds.max//2,bounds.max-1]],dtype=dtype)
    stride=values[0].nbytes+8
    binary=bytearray(b'prefix!'+b'p'+values[0].tobytes()+b'padding!'+values[1].tobytes())
    view=dict(byteOffset=7,byteLength=len(binary)-7,byteStride=stride)
    entry=dict(byteOffset=1,count=2,componentType=code)
    packed=decode(binary,entry,view,3)
    assert packed.dtype==dtype and packed.tobytes()==values.tobytes()
    normalized=decode(binary,{**entry,'normalized':True},view,3)
    expected=np.maximum(values.astype(float)/np.iinfo(dtype).max,-1) if dtype.kind in 'iu' else values
    assert normalized.dtype==expected.dtype and normalized.tobytes()==expected.tobytes()
    invalid(lambda:decode(binary,entry,{**view,'byteLength':view['byteLength']-1},3),'越界')
    invalid(lambda:decode(binary,entry,{**view,'byteLength':len(binary)+1},3),'越界')
    invalid(lambda:decode(binary,entry,{**view,'byteStride':1<<80},3),'越界')

for value in (float('inf'),float('-inf'),float('nan')):
    invalid(lambda:decode(struct.pack('<f',value),dict(count=1,componentType=5126),dict(byteLength=4),1),'无效数值')

positions=np.array([[0.,0.,0.],[1.,0.,0.],[0.,0.,1.]],dtype='<f4')
tex=np.array([[0,0],[65535,0],[31337,65535]],dtype='<u2')
packed=bytearray()
for position,uv in zip(positions,tex):
    packed.extend(position.tobytes()+uv.tobytes())
indices=np.array([2,0,1],dtype='<u2')
packed.extend(indices.tobytes()+b'\\0\\0')
view=[dict(buffer=0,byteOffset=0,byteLength=48,byteStride=16),dict(buffer=0,byteOffset=48,byteLength=6)]
accessors=[dict(bufferView=0,componentType=5126,count=3,type='VEC3'),
           dict(bufferView=0,byteOffset=12,componentType=5123,count=3,type='VEC2',normalized=True),
           dict(bufferView=1,componentType=5123,count=3,type='SCALAR')]
scene=dict(asset=dict(version='2.0'),scene=0,scenes=[dict(nodes=[0])],nodes=[dict(mesh=0,name='斜面')],
    meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,TEXCOORD_0=1),indices=2)])],
    buffers=[dict(byteLength=0)],bufferViews=view,accessors=accessors)
with TemporaryDirectory() as d:
    file=Path(d)/'原 UV 测试.glb'
    write_glb(file,scene,packed)
    metadata=json.dumps(scene,ensure_ascii=False,separators=(',',':')).encode()
    metadata+=b' ' * (-len(metadata)%4)
    reference=(struct.pack('<4sIII4s',b'glTF',2,28+len(metadata)+len(packed),len(metadata),b'JSON')
               +metadata+struct.pack('<I4s',len(packed),b'BIN\\0')+packed)
    assert file.read_bytes()==reference
    assert read_glb(bytearray(reference))==(scene,packed)
    try:
        write_glb(file,scene,b'')
    except FileExistsError:
        assert file.read_bytes()==reference
    else:
        raise AssertionError('export replaced an existing file')
    invalid(lambda:read_glb(reference[:-1]),'GLB 2.0')
    invalid(lambda:read_glb(reference[:16]+b'FAIL'+reference[20:]),'场景数据无效')
    n=20+len(metadata)
    invalid(lambda:read_glb(reference[:n+4]+b'FAIL'+reference[n+8:]),'不依赖外部文件')

    model=Model(file)
    assert model.binary.readonly and model.binary.tobytes()==packed
    part=model.primitives[0]
    np.testing.assert_array_equal(part['positions'],positions)
    np.testing.assert_array_equal(part['indices'].ravel(),indices)
    expected_uv=tex.astype(float)/65535
    np.testing.assert_array_equal(part['uv'],expected_uv)
    expected=bytes(4)+indices.astype('<u4').tobytes()+expected_uv.astype('<f4').tobytes()
    assert model.uv_digest()==hashlib.sha256(expected).hexdigest()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for GLB binary parity checks');
  else assert.equal(result,'native');
});
