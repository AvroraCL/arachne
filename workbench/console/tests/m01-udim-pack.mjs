// Spread M-01 over a row of eight tiles. Check the serialized GLB rather than
// inferring density from a planner, including the padding of a non-square count.
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

await using tmp=await createTestRun('m01udimpack-');
const project=await openM01Fixture(tmp.path);
const file=name=>path.join(tmp.path,name);
const sha=b=>createHash('sha256').update(b).digest('hex');
const model=unpack(await readFile(project.source.reviewSource)),material=project.source.material;
const build=writer(model.doc,model.bin);
const painted=doc=>doc.meshes.flatMap(m=>m.primitives).filter(p=>doc.materials[p.material].name===material);
const parts=painted(model.doc);
const colors=['ff0000','00ff00','0000ff','00ffff','ffff00','ff00ff','ffffff','202020'];
const original=parts.map((p,i)=>{
  const uv=rows(model,p.attributes.TEXCOORD_0,'VEC2');
  p.attributes.TEXCOORD_0=build.attribute(uv.flatMap(([u,v])=>[u+i%8,v]),'VEC2',5126);
  return uv;
});
const input=build.finish(),config=file('input.json'),out=file('out.glb');
await writeFile(file('source.glb'),input);
await writeFile(config,JSON.stringify({model:{file:file('source.glb'),sha256:sha(input),uvSha256:''},
  material,revision:project.revision,textureSize:4096,out,textureRoot:tmp.path,bake:{files:{},activeChannels:[]},textureSetBakes:{},
  textureLayout:{[material]:{tiles:colors.map((hex,i)=>({number:1001+i,color:'#'+hex,maps:{roughness:{color:'#'+hex}}}))}}}));
execFileSync(paintToolsExecutable(),['export-baked-glb',config]);
const result=unpack(await readFile(out)),{doc,bin}=result,targets=painted(doc);
assert.equal(targets.length,parts.length);
const pbr=doc.materials[targets[0].material].pbrMetallicRoughness;
function texture(info){
  const view=doc.bufferViews[doc.images[doc.textures[info.index].source].bufferView];
  return sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength));
}
const {data,info:{width,height}}=await texture(pbr.baseColorTexture).removeAlpha().raw().toBuffer({resolveWithObject:true});
console.log('M-01 4K 8 tiles',width,height,'parts',parts.length);
assert.equal(width,height);
assert.ok(width>=4092&&width<=4096);
const rough=await texture(pbr.metallicRoughnessTexture).extractChannel(1).raw().toBuffer();
let verified=0;
for(const [i,p] of targets.entries()){
  const uv=rows(result,p.attributes.TEXCOORD_0,'VEC2');
  assert.equal(uv.length,original[i].length);
  const tile=i%8;
  for(const [k,[u,v]] of uv.entries()){
    const [x,y]=original[i][k];
    assert.ok(Math.abs(3*u-tile%3-x)<1e-6&&Math.abs(3*v-2+Math.floor(tile/3)-y)<1e-6);
    const off=Math.floor(v*height)*width+Math.floor(u*width);
    assert.equal(data.toString('hex',3*off,3*off+3),colors[tile]);
    assert.equal(rough[off],Number.parseInt(colors[tile].slice(0,2),16));
    verified++;
  }
}
assert.equal(sha(await readFile(file('source.glb'))),sha(input));
console.log('PASS M-01',verified,'UV vertices and two channels');
