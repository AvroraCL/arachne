// Optional 16-bit tile regression, with an optional second native binary for
// before/after comparisons. Run node tests/m01-mask-tiles.mjs [baseline-path].
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-bitmap-tiles-');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const files=unzipSync(await fs.readFile(archive),{filter:entry=>entry.name.startsWith('editable/')});
const {paint}=JSON.parse(new TextDecoder().decode(files['editable/manifest.json']));
const {mask}=paint.layers.find(layer=>layer.name.includes('风沙积尘'));
const png=files['editable/assets/paint-'+mask+'.png'];
const asset=path.join(tmp.path,'mask.png');
await fs.writeFile(asset,png);
const expected=await sharp(png).extractChannel(0).raw().toBuffer();
const tool=path.resolve(import.meta.dirname,'..',process.platform==='win32'?'arachne-paint-tools.exe':'arachne-paint-tools');
const ink={id:'ink',kind:'pixel',visible:true,opacity:1,blend:'normal',maskEnabled:true,
  maskRaster:{rect:[0,0,1,1],asset:mask},maskBase:0,
  strokes:[{uv:true,rect:[0,0,1,1],color:'#ff6633',opacity:1,erase:false}]};
for(const side of [4096,8192]){
  const board={colorSpace:'srgb',width:side,height:side,layers:[ink]};
  const input=JSON.stringify({imageDocumentId:'board',paint:{imageDocuments:{board}},assets:{[mask]:asset},pngDepth:16});
  const render=binary=>{
    const start=performance.now();
    const bytes=execFileSync(binary,['image-export'],{input,maxBuffer:64*1024*1024});
    console.log(path.basename(binary),side,Math.round(performance.now()-start)+'ms',createHash('sha256').update(bytes).digest('hex'));
    return bytes;
  };
  const actual=render(tool);
  if(process.argv[2])assert.ok(actual.equals(render(path.resolve(process.argv[2]))),'tile output changed');
  const decoded=sharp(actual);
  const info=await decoded.metadata();
  assert.deepEqual([info.width,info.height,info.depth],[side,side,'ushort']);
  if(side===4096){
    const alpha=await decoded.extractChannel('alpha').raw().toBuffer();
    assert.ok(alpha.equals(expected),'tile boundary or orientation changed at native scale');
  }
}
