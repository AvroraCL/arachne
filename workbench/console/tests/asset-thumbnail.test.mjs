import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from './python-runtime.mjs';

test('native asset thumbnails retain reference pixels, alpha, dimensions and ICC',{
  skip:existsSync(paintToolsPath())?false:'build the Rust workbench tools for thumbnail verification'
},()=>{
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import io,struct,subprocess,sys,tempfile,zlib
from pathlib import Path
import numpy as np
from PIL import Image,ImageCms

def chunk(tag,data):
    return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))

def png(size,bits,mode,raw,extra=b'',interlace=0):
    header=struct.pack('>IIBBBBB',*size,bits,mode,0,0,interlace)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',header)+extra+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')

def thumbnail(path):
    return subprocess.run([sys.argv[1],'asset-thumbnail',path],capture_output=True)

def compare(path,**resize):
    reference=Image.open(path)
    reference.thumbnail((128,128),Image.Resampling.LANCZOS,**resize)
    reference=reference.convert('RGBA')
    result=thumbnail(path)
    assert result.returncode==0,(path.name,result.stderr)
    with Image.open(io.BytesIO(result.stdout)) as actual:
        assert actual.mode==reference.mode and actual.size==reference.size,(path.name,actual.size,reference.size)
        assert actual.info.get('icc_profile')==reference.info.get('icc_profile'),path.name
        delta=np.abs(np.asarray(actual).astype('int16')-np.asarray(reference))
        assert not delta.any(),(path.name,delta.max(),np.count_nonzero(delta))

rng=np.random.default_rng(321)
with tempfile.TemporaryDirectory() as folder:
    root=Path(folder)
    icc=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    for mode,channels,size in [
        ('RGBA',4,(41,60)),('RGBA',4,(1537,769)),('RGBA',4,(131,1025)),
        ('RGB',3,(1001,333)),('RGB',3,(255,253)),('LA',2,(315,513)),('L',1,(77,502)),
    ]:
        w,h=size
        values=rng.integers(0,256,(h,w,channels) if channels>1 else (h,w),np.uint8)
        im=Image.fromarray(values)
        assert im.mode==mode
        file=root/f'示例 {mode} {w}×{h}.png'
        options={'icc_profile':icc} if mode=='RGBA' else {'transparency':128} if mode=='L' else {}
        im.save(file,**options)
        compare(file)

    hidden=root/'隐藏色.png'
    Image.new('RGBA',(512,512),(110,21,13,0)).save(hidden,icc_profile=icc)
    compare(hidden)
    data=subprocess.run([sys.argv[1],'asset-thumbnail',hidden,'--rgb'],capture_output=True,check=True).stdout
    with Image.open(io.BytesIO(data)) as visible:
        assert visible.size==(128,128) and visible.getpixel((0,0))==(110,21,13,255)
        assert 'icc_profile' not in visible.info
    red=subprocess.run([sys.argv[1],'asset-thumbnail',hidden,'--red'],capture_output=True,check=True).stdout
    with Image.open(io.BytesIO(red)) as scalar:
        assert scalar.size==(128,128) and scalar.getpixel((0,0))==(110,110,110,255)
        assert 'icc_profile' not in scalar.info

    # The RGB channels carry color independent of their PNG alpha. The
    # middle column of a 3-to-2 resize contributes to both destination pixels.
    bars=root/'明暗条纹.png'
    source=Image.new('RGBA',(3,1))
    source.putdata([(255,0,128,0),(0,0,128,1),(0,255,128,255)])
    source.save(bars)
    def tint(edge,path=bars):
        return subprocess.run([sys.argv[1],'asset-thumbnail',path,'--color',str(edge)],capture_output=True)
    assert not tint(0).stdout and not tint(4097).stdout
    for edge,result in [(1,[(156,156,128)]),(2,[(213,0,128),(0,213,128)]),(3,[(255,0,128),(0,0,128),(0,255,128)])]:
        with Image.open(io.BytesIO(tint(edge).stdout)) as visible:
            assert visible.size==(edge,1) and list(visible.getdata())==result
    # Cross both destination axes and verify every output scanline.
    squares=root/'分数覆盖.png'
    tiles=Image.new('RGB',(3,3))
    tiles.putdata([(255,0,0),(0,0,0),(0,255,0)]*2+[(0,0,255)]*3)
    tiles.save(squares)
    with Image.open(io.BytesIO(tint(3,squares).stdout)) as visible:
        assert visible.tobytes()==tiles.tobytes()
    with Image.open(io.BytesIO(tint(2,squares).stdout)) as visible:
        assert list(visible.getdata())==[(213,0,0),(0,213,0),(130,0,213),(0,130,213)]

    indexed=Image.fromarray(rng.integers(0,4,(183,913),np.uint8)).convert('P')
    indexed.putpalette([255,0,0,0,255,0,0,0,255,255,255,255])
    palette=root/'调色板.png'
    indexed.save(palette,bits=2,transparency=bytes((0,70,128,255)))
    compare(palette)
    binary=root/'二值灰度.png'
    indexed.convert('1').save(binary,transparency=0)
    compare(binary)

    # Match the key on source samples before scaling packed grays or
    # reducing 16-bit channels. The wide pairs differ only in the low byte.
    for bits,mode,key,row,expected in [
        (2,0,(1,),bytes([0x66]),[(85,85,85,0),(170,170,170,255)]),
        (4,0,(4,),bytes([0x48]),[(68,68,68,0),(136,136,136,255)]),
        (16,0,(0x1234,),struct.pack('>HH',0x1234,0x1235),[(18,18,18,0),(18,18,18,255)]),
        (16,2,(257,514,771),struct.pack('>6H',257,514,771,257,514,772),[(1,2,3,0),(1,2,3,255)]),
    ]:
        file=root/f'透明色 {bits}-{mode}.png'
        trns=chunk(b'tRNS',struct.pack('>'+'H'*len(key),*key))
        file.write_bytes(png((2,1),bits,mode,b'\0'+row,trns))
        with Image.open(io.BytesIO(thumbnail(file).stdout)) as preview:
            assert list(preview.getdata())==expected,(file.name,list(preview.getdata()))
        file.write_bytes(png((512,1),bits,mode,b'\0'+row*(128 if bits==2 else 256),trns))
        with Image.open(io.BytesIO(thumbnail(file).stdout)) as preview:
            assert preview.getpixel((64,0))[3]==128,file.name

    # Every distinct channel survives the two byte depths and the default
    # frame can be encoded in any of the seven Adam7 passes.
    for color,n,depth in [(0,1,16),(2,3,16),(4,2,16),(6,4,16)]:
        h,w=87,243
        values=rng.integers(0,360 if color==0 else 65536,(h,w,n),np.uint16).astype('>u2')
        file=root/f'16 位 PNG {color}.png'
        file.write_bytes(png((w,h),depth,color,b''.join(b'\0'+row.tobytes() for row in values)))
        compare(file)
    # Both pass orders, including narrow and tall inputs with clipped windows.
    for w,h in [(101,803),(513,93),(7,1024),(1,501),(129,129)]:
        file=root/f'灰度 {w}x{h}.png'
        Image.fromarray(rng.integers(0,360,(h,w),np.uint16)).save(file)
        compare(file,reducing_gap=None)
    gray16=root/'16 位大图.png'
    Image.fromarray(np.full((1024,1024),123,dtype=np.uint16)).save(gray16)
    result=thumbnail(gray16)
    assert result.returncode==0,result.stderr
    with Image.open(io.BytesIO(result.stdout)) as preview:
        assert preview.size==(128,128) and preview.getextrema()==((123,123),(123,123),(123,123),(255,255))

    data=rng.integers(0,256,(191,209,4),np.uint8)
    passes=((0,0,8,8),(4,0,8,8),(0,4,4,8),(2,0,4,4),(0,2,2,4),(1,0,2,2),(0,1,1,2))
    adam7=b''.join(b'\0'+row.tobytes() for x,y,dx,dy in passes for row in data[y::dy,x::dx])
    interlaced=root/'隔行 PNG.png'
    interlaced.write_bytes(png((209,191),8,6,adam7,interlace=1))
    compare(interlaced)

    damaged=root/'损坏 PNG.png'
    damaged.write_bytes(interlaced.read_bytes()[:-20])
    result=thumbnail(damaged)
    assert result.returncode and not result.stdout
    for edge in (64,4096):
        result=tint(edge,damaged)
        assert result.returncode and not result.stdout
`,paintToolsPath()],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});

test('asset preview delivers a large embedded ICC without caching the oversized response',{
  skip:existsSync(paintToolsPath())?false:'build the Rust workbench tools for thumbnail verification'
},async t=>{
  const {assetPreview}=await import('../asset-preview.mjs');
  const root=await mkdtemp(path.join(tmpdir(),'arachne-preview-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=path.join(root,'色彩配置.png');
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import io,random,struct,sys
from PIL import Image,ImageCms
# Add one incompressible private tag to a real profile.
profile=bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
count=struct.unpack_from('>I',profile,128)[0]
for offset in range(136,136+12*count,12):
    struct.pack_into('>I',profile,offset,struct.unpack_from('>I',profile,offset)[0]+12)
tag=b'data\0\0\0\0'+random.Random(842).randbytes(160*1024)
profile[132:132]=struct.pack('>4sII',b'test',len(profile)+12,len(tag))
profile.extend(tag)
struct.pack_into('>I',profile,128,count+1)
struct.pack_into('>I',profile,0,len(profile))
ImageCms.ImageCmsProfile(io.BytesIO(profile))
Image.new('RGB',(32,32),'#253641').save(sys.argv[1],icc_profile=bytes(profile))
`,file]);
  const expected=execFileSync(paintToolsPath(),['asset-thumbnail',file]);
  assert.ok(expected.length>128*1024);
  const preview=await assetPreview('large-profile',file);
  assert.deepEqual(preview,expected);
  assert.notStrictEqual(await assetPreview('large-profile',file),preview);
});
