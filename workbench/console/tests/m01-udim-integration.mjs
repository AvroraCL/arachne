// Run against a local M-01 installation, with all derived files in a scratch folder.
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {read} from '../store.mjs';
import {renderPathTrace} from '../path-trace-render.mjs';

await using tmp=await createTestRun('m01udim-');
const d=read(process.argv[2]??'de204ee8-87b3-455e-a1f0-06c269d09156');
const file=unpack(await fs.readFile(d.source.reviewSource));
const writerGLB=writer(file.doc,file.bin),name=d.source.material;
let count=0;
for(const m of file.doc.meshes)for(const p of m.primitives){
  if(file.doc.materials[p.material].name!==name)continue;
  const a=p.attributes,shift=count++%2;
  a.TEXCOORD_0=writerGLB.attribute(rows(file,a.TEXCOORD_0,'VEC2').flatMap(([u,v])=>[u+shift,v]),'VEC2',5126);
}
assert.ok(count>=2);
const bytes=writerGLB.finish(),input=path.join(tmp.path,'two.glb'),out=path.join(tmp.path,'atlas.glb');
const cfg=path.join(tmp.path,'in.json');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const cyan=await sharp({create:{width:16,height:16,channels:3,background:'#00ffff'}}).png().toBuffer();
const asset=sha(cyan);
await fs.writeFile(path.join(tmp.path,'cyan.png'),cyan);
await fs.writeFile(input,bytes);
await fs.writeFile(cfg,JSON.stringify({model:{file:input,sha256:sha(bytes),uvSha256:''},revision:d.revision,out,textureSize:512,
  assetFiles:{assetRoot:tmp.path,assets:{[asset]:{file:'cyan.png'}}},
  textureLayout:{[name]:{tiles:[{number:1001,color:'#ff0000'},{number:1002,asset,maps:{roughness:{color:'#808080'}}}]}}}));
execFileSync(paintToolsExecutable(),['model-glb',cfg]);
const exported=unpack(await fs.readFile(out)),{doc,bin}=exported;
const pbr=doc.materials.find(m=>m.name===name).pbrMetallicRoughness;
const view=doc.bufferViews[doc.images[doc.textures[pbr.baseColorTexture.index].source].bufferView];
const pixels=await sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength)).raw().toBuffer();
assert.deepEqual([...pixels.slice(0,3)],[255,0,0]);
assert.deepEqual([...pixels.slice(-4,-1)],[0,255,255]);
for(const m of doc.meshes)for(const p of m.primitives)if(doc.materials[p.material].name===name)
  assert.ok(rows(exported,p.attributes.TEXCOORD_0,'VEC2').every(([u,v])=>u>=0&&v>=0&&u<=1&&v<=1));
console.log('PASS M-01 GLB',count,'parts');
const settings={width:384,height:288,samples:3,maxBounces:2,transparent:false,fileFormat:'PNG',bitDepth:8,
  device:'cpu',camera:{projection:'orthographic',eye:[2,1.7,3],target:[0,.36,0],up:[0,1,0],orthoHeight:1.65}};
const result=await renderPathTrace({settings,material:name,maps:{},visibility:{},defaultVisibility:{}},{'/input/model.glb':out},{onSample(){}});
await fs.writeFile(path.join(tmp.path,'render.png'),result.png);
const rgb=await sharp(result.png).removeAlpha().raw().toBuffer();
let red=0,blue=0;
for(let i=0;i<rgb.length;i+=3){
  if(rgb[i]>100&&rgb[i+1]<rgb[i]/2)red++;
  if(rgb[i+1]>100&&rgb[i]<rgb[i+1]/2&&rgb[i+2]>100)blue++;
}
assert.ok(red>100&&blue>100);
console.log('PASS path trace',red,blue,tmp.path);
