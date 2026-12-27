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
const islands=process.argv.includes('--islands');
const owners=[];
function distribute(p,count,i){
  if(!islands)return Array(count).fill(i%8);
  // Keep index buffers and triangles untouched. Alternate tiles between
  // connected components of a real M-01 part, not between arbitrary corners.
  const ids=p.indices==null?Array.from({length:count},(_,k)=>k):rows(model,p.indices,'SCALAR',true);
  const labels=Array.from({length:count},(_,k)=>k);
  function root(k){
    while(labels[k]!==k){labels[k]=labels[labels[k]];k=labels[k];}
    return k;
  }
  for(let j=0;j<ids.length;j+=3){
    labels[root(ids[j+1])]=root(ids[j]);
    labels[root(ids[j+2])]=root(ids[j]);
  }
  const groups=new Map();
  return labels.map((_,k)=>{
    const id=root(k);
    if(!groups.has(id))groups.set(id,(i+groups.size)%8);
    return groups.get(id);
  });
}
const original=parts.map((p,i)=>{
  const uv=rows(model,p.attributes.TEXCOORD_0,'VEC2');
  const tiles=distribute(p,uv.length,i);
  owners.push(tiles);
  p.attributes.TEXCOORD_0=build.attribute(uv.flatMap(([u,v],k)=>[u+tiles[k],v]),'VEC2',5126);
  return uv;
});
const mixed=owners.filter(tiles=>new Set(tiles).size>1).length;
if(islands)assert.ok(mixed>0);
const input=build.finish(),config=file('input.json'),out=file('out.glb');
await writeFile(file('source.glb'),input);
await writeFile(config,JSON.stringify({model:{file:file('source.glb'),sha256:sha(input),uvSha256:''},
  material,revision:project.revision,textureSize:4096,out,textureRoot:tmp.path,bake:{files:{},activeChannels:[]},textureSetBakes:{},
  textureLayout:{[material]:{tiles:colors.map((hex,i)=>({number:1001+i,color:'#'+hex,maps:{roughness:{color:'#'+hex}}}))}}}));
const receipt=execFileSync(paintToolsExecutable(),['export-baked-glb',config],{encoding:'utf8'});
const summary=JSON.parse(receipt.trim().split('\n').find(line=>line.startsWith('ARACHNE_GLB_EXPORT ')).slice('ARACHNE_GLB_EXPORT '.length));
assert.deepEqual(summary.udimAtlases,[{material,grid:[3,3],tileSize:1365,folded:true}]);
const result=unpack(await readFile(out)),{doc,bin}=result,targets=painted(doc);
assert.equal(targets.length,parts.length);
const pbr=doc.materials[targets[0].material].pbrMetallicRoughness;
function texture(info){
  const view=doc.bufferViews[doc.images[doc.textures[info.index].source].bufferView];
  return sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength));
}
const {data,info:{width,height}}=await texture(pbr.baseColorTexture).removeAlpha().raw().toBuffer({resolveWithObject:true});
console.log('M-01 4K 8 tiles',width,height,'parts',parts.length,'mixed',mixed);
assert.equal(width,height);
assert.ok(width>=4092&&width<=4096);
const rough=await texture(pbr.metallicRoughnessTexture).extractChannel(1).raw().toBuffer();
let verified=0;
for(const [i,p] of targets.entries()){
  const uv=rows(result,p.attributes.TEXCOORD_0,'VEC2');
  assert.equal(uv.length,original[i].length);
  assert.equal(p.indices,parts[i].indices);
  for(const [k,[u,v]] of uv.entries()){
    const tile=owners[i][k];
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

if(process.argv.includes('--workbench')){
  const {verifyAtlasReceipt}=await import('./udim-delivery-browser.mjs');
  const layout=JSON.parse(await readFile(config,'utf8')).textureLayout;
  await verifyAtlasReceipt(tmp.path,file('source.glb'),layout,summary.udimAtlases);
}
