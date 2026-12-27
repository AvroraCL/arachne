// Raw GLB imports only persist one stack. Other material slots must still
// preview correctly without adding user layers or mutating the checkpoint.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {arachneCliPath} from '../paint-tools.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-untouched-');
const sample=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {doc,bin}=unpack(await fs.readFile(sample.source.reviewSource)),model=writer(doc,bin);
async function texture(background){
  const png=await sharp({create:{width:80,height:40,channels:4,background}}).png().toBuffer();
  const source=(doc.images??=[]).push({bufferView:model.append(png),mimeType:'image/png'})-1;
  return (doc.textures??=[]).push({source})-1;
}
const signal=doc.materials.find(o=>o.name==='Signal');
signal.alphaMode='BLEND';
signal.pbrMetallicRoughness={
  baseColorFactor:[1,1,1,.5],baseColorTexture:{index:await texture({r:48,g:176,b:94,alpha:.75})},
  metallicRoughnessTexture:{index:await texture('#ff8055')},metallicFactor:.75,roughnessFactor:.5
};
const input=path.join(tmp.path,'model.glb');
await fs.writeFile(input,model.finish());
const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),
  [...args,'--json'],{env:{...process.env,ARACHNE_NODE:process.execPath}})).stdout);
const {project}=await cli('project','open',input,'--material',String(doc.materials.findIndex(m=>m.name==='Graphite')));
const fresh=read(project),folder=path.join(tmp.path,'projects',project);
assert.equal(fresh.source.material,'Graphite');
assert.ok(!fresh.paint.textureSets?.Signal);
const preview=(output,...args)=>cli('material','preview','--project',project,'--size','256','--output',output,...args);
const unmodified=async()=>{
  assert.deepEqual(read(project),fresh);
  assert.ok(!(await fs.readdir(folder)).some(f=>f.startsWith('slot-maps-')));
};
const files=async(name)=>{
  const out=path.join(tmp.path,name);
  await preview(out,'--slot','Signal','--channel','all');
  return Promise.all(['color','alpha','metallic','roughness'].map(k=>fs.readFile(path.join(out,k+'.png'))));
};
async function firstPixel(png){
  const data=await sharp(png).ensureAlpha().raw().toBuffer();
  return Array.from(data.subarray(0,4));
}
const original=await files('standalone');
const rawSize=path.join(tmp.path,'original.png');
const sourceSize=async output=>cli('material','preview','--project',project,'--slot','Signal',
  '--channel','color','--size','original','--output',output);
const source=await sourceSize(rawSize);
assert.deepEqual(source.size,[80,40]);
assert.ok(!source.sizeFallback);
assert.deepEqual(await Promise.all(original.map(firstPixel)),[
  [48,176,94,96],[96,96,96,255],[64,64,64,255],[64,64,64,255]
]);
const invalid=path.join(tmp.path,'invalid');
await assert.rejects(preview(invalid,'--slot','Signal','--slot','unknown'),/纹理集/);
await assert.rejects(fs.stat(invalid),{code:'ENOENT'});
await unmodified();
if(process.argv.includes('--browser')){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,project,async({serverRead,serverBefore})=>{
    // Opening the app can migrate a legacy working color space on startup.
    // Compare the ready document on either side of the actual CLI read.
    assert.ok((await cli('project','list')).workbench?.service);
    assert.equal(serverBefore.revision,fresh.revision);
    const online=await files('online');
    const onlineSize=path.join(tmp.path,'online-original.png');
    assert.deepEqual((await sourceSize(onlineSize)).size,[80,40]);
    assert.ok((await fs.readFile(rawSize)).equals(await fs.readFile(onlineSize)));
    for(const [i,png] of online.entries())assert.ok(png.equals(original[i]));
    assert.deepEqual(await serverRead(),serverBefore);
    assert.ok(!(await fs.readdir(folder)).some(f=>f.startsWith('slot-maps-')));
  });
}
const fork=await cli('part','material','--project',project,'--name','Tail','--make-unique','--color','#ee0000');
const slot=fork.derived.find(s=>s.source==='Signal').name;
const changed=read(project);
assert.ok(!changed.paint.textureSets?.[slot]);
const output=path.join(tmp.path,'fork.png');
await preview(output,'--slot',slot);
const pixels=await fs.readFile(output);
const [r,g,b,a]=await firstPixel(pixels);
assert.ok(r>0&&r<48);
assert.deepEqual([g,b,a],[0,0,96]);
assert.deepEqual(read(project),changed);

// Materialize the source through a normal first edit and compare the result.
const {runPaintCommands}=await import('../paint.mjs');
await runPaintCommands(changed,{revision:changed.revision,operations:[
  {op:'textureSet',name:slot,edit:{op:'add',kind:'paint',patch:{name:'补漆'}}}
]});
assert.ok(read(project).paint.textureSets[slot].layers[0].maps.color);
const persisted=path.join(tmp.path,'persisted.png');
await preview(persisted,'--slot',slot);
assert.ok(pixels.equals(await fs.readFile(persisted)));
console.log('PASS M-01 untouched GLB slot, embedded opacity and PBR maps, failure cleanup, material fork and first edit');

// Mix a mapped 80x40 source and a fallback 512x512 stack in one snapshot.
// Reusing the decoder must not reuse another slot's crop, size or coverage.
const mixed=path.join(tmp.path,'mixed'),fallback=fresh.source.material;
const crop=['--crop','0.125,0.25,0.875,0.75'];
const batch=await cli('material','preview','--project',project,'--slot',slot,'--slot',fallback,
  '--size','original',...crop,'--output',mixed);
assert.deepEqual(batch.slots.map(row=>[row.slot,row.size,!!row.sizeFallback]),[
  [slot,[60,20],false],[fallback,[384,256],true]
]);
for(const [i,name,size] of [[0,slot,'80x40'],[1,fallback,'512']]){
  const one=path.join(tmp.path,'single-'+i+'.png');
  await cli('material','preview','--project',project,'--slot',name,'--size',size,...crop,'--output',one);
  assert.ok((await fs.readFile(one)).equals(await fs.readFile(path.join(mixed,batch.slots[i].files.color))));
}
console.log('PASS M-01 mixed original dimensions, crop and per-slot PNG equality');
