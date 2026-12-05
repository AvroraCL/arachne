import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from './python-runtime.mjs';

const tool=paintToolsPath();

test('Windows release icon keeps each legacy frame and its RGBA pixels', {
  skip:!existsSync(tool)&&'build the Rust workbench tools for release packaging'
},t=>{
  const temp=mkdtempSync(path.join(os.tmpdir(),'arachne-release-icon-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const logo=path.resolve(import.meta.dirname,'../public/arachne-icon.png');
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',String.raw`
from pathlib import Path
from subprocess import run
from PIL import Image
from struct import unpack_from
import io, sys

tool, logo, temp = map(Path, sys.argv[1:])
sample = temp / '半透明 图标.png'
image = Image.new('RGBA', (145, 103))
image.putdata([((x*17)%256, (y*31)%256, 201, (x*y)%256)
    for y in range(image.height) for x in range(image.width)])
image.save(sample)

for source in (logo, sample):
    with Image.open(source) as image:
        reference = io.BytesIO()
        image.save(reference, format='ICO')
        reference.seek(0)
    output = temp / '阿拉克涅.ico'
    run([tool,'release-ico',source,output], check=True)
    data = output.read_bytes()
    reserved, kind, count = unpack_from('<HHH', data)
    assert (reserved, kind) == (0, 1)
    with Image.open(reference) as old, Image.open(output) as new:
        assert count == len(old.ico.sizes())
        assert new.ico.sizes() == old.ico.sizes()
        if source == logo:
            assert new.ico.sizes() == {(s,s) for s in (16,24,32,48,64,128,256)}
        next_offset = 6 + count*16
        for i in range(count):
            w,h,colors,padding,planes,depth,length,offset = unpack_from('<BBBBHHII', data, 6+i*16)
            assert (colors,padding,planes,depth,offset) == (0,0,0,32,next_offset)
            assert data[offset:offset+8] == b'\x89PNG\r\n\x1a\n'
            next_offset += length
            size = (w or 256, h or 256)
            actual, expected = new.ico.getimage(size), old.ico.getimage(size)
            assert actual.mode == expected.mode == 'RGBA'
            assert actual.size == expected.size == size
            assert actual.tobytes() == expected.tobytes(), (source.name, size)
        assert next_offset == len(data)

desktop = temp / 'desktop.ico'
master = logo.parent.parent / 'release-support/windows/arachne-desktop.png'
run([tool, 'release-ico', master, desktop, '--desktop'], check=True)
with Image.open(desktop) as icon:
    assert icon.ico.sizes() == {(s,s) for s in (16,20,24,28,32,36,40,48,64,128,256)}
    for size in icon.ico.sizes():
        side = size[0]
        alpha = icon.ico.getimage(size).getchannel('A')
        left, top, right, bottom = alpha.point(lambda a: 255 if a >= 128 else 0).getbbox()
        assert (left, top, right, bottom) == (0, 0, side, side), size
        coverage = sum(alpha.histogram()[i] * i for i in range(256)) / (255 * side * side)
        assert abs(coverage - .895) < .005, (size, coverage)
        assert alpha.getpixel((0,0)) < 16, size
`,tool,logo,temp]);
});
