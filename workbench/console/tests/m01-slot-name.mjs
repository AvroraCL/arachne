// Run with --browser to exercise the active workbench's upload route as well.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {arachneCliPath} from '../paint-tools.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-slot-name-');
const sample=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {doc,bin}=unpack(await fs.readFile(sample.source.reviewSource));
const input=path.join(tmp.path,'named.glb');
const save=()=>fs.writeFile(input,writer(doc,bin).finish());
const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),
  [...args,'--json'],{env:{...process.env,ARACHNE_NODE:process.execPath}})).stdout);
async function check(expected,file,...args){
  const reply=await cli('project','open',file,...args);
  assert.equal(reply.import.material,expected);
  assert.equal(read(reply.project).source.material,expected);
}
async function reject(slot,expected){
  const projects=path.join(tmp.path,'projects');
  const before=await fs.readdir(projects);
  await assert.rejects(cli('project','open',input,'--material',slot),e=>{
    assert.match(e.stdout+e.stderr,expected);
    return true;
  });
  assert.deepEqual(await fs.readdir(projects),before);
}

const original=doc.materials.findIndex(m=>m.name==='Graphite');
await save();
await check('Graphite',input,'--material','Graphite');
// Simulate a DCC reordering slots without changing assignments.
doc.materials.reverse();
for(const mesh of doc.meshes)for(const p of mesh.primitives)
  if(p.material!=null)p.material=doc.materials.length-1-p.material;
const i=doc.materials.findIndex(m=>m.name==='Graphite');
assert.notEqual(original,i);
await save();
await check('Graphite',input,'--material','Graphite');
const label='机身 + 装甲 & 蓝';
doc.materials[i].name=label;
const gltf=path.join(tmp.path,'named.gltf'),buffer=path.join(tmp.path,'mesh.bin');
const json=structuredClone(doc);
json.buffers[0].uri='mesh.bin';
await fs.writeFile(gltf,JSON.stringify(json));
await fs.writeFile(buffer,bin);
await check(label,gltf,'--attachment',buffer,'--material',label);

// Split the same M-01 binary on an aligned view boundary. Both buffers are
// named mesh.bin, selected in reverse order, on both CLI transport paths.
const split=structuredClone(json);
const cut=split.bufferViews.map(v=>v.byteOffset||0).find(n=>n>0&&n%4===0&&
  split.bufferViews.every(v=>(v.byteOffset||0)>=n||(v.byteOffset||0)+v.byteLength<=n));
assert.ok(cut);
const pieces=[bin.subarray(0,cut),bin.subarray(cut)];
const tree=path.join(tmp.path,'同名附件'),pair=path.join(tree,'paired.gltf');
const paths=['前','后'].map(dir=>path.join(tree,dir,'mesh.bin'));
split.buffers=pieces.map((piece,i)=>({uri:encodeURIComponent(path.basename(path.dirname(paths[i])))+'/mesh.bin',byteLength:piece.length}));
for(const view of split.bufferViews)if(view.byteOffset>=cut){view.buffer=1;view.byteOffset-=cut;}
for(const [index,file] of paths.entries()){
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,pieces[index]);
}
await fs.writeFile(pair,JSON.stringify(split));
async function checkPair(){
  const reply=await cli('project','open',pair,'--attachment',paths[1],'--attachment',paths[0],'--material',label);
  assert.equal(reply.import.material,label);
  const source=read(reply.project).source.reviewSource;
  assert.ok(unpack(await fs.readFile(source)).bin.equals(bin));
}
await checkPair();

const duplicateSlot=doc.materials.findIndex(m=>m.name==='Signal');
const [first,last]=[i,duplicateSlot].sort((a,b)=>a-b);
const verifyDuplicates=async()=>{
  doc.materials[duplicateSlot].name=label;
  await save();
  await reject(label,new RegExp('同名槽.*--material.*'+first+'、'+last));
  await reject(label+' (2)',/未找到原名/);
  await check(label+' (2)',input,'--material',String(last));
};
await verifyDuplicates();
for(const name of ['0','default']){
  doc.materials[i].name=name;
  await save();
  await check(name,input,'--material-name',name);
}
if(process.argv.includes('--browser')){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,sample.id,async({page,serverRead,serverBefore})=>{
    assert.ok((await cli('project','list')).workbench?.service);
    doc.materials[i].name=label;
    doc.materials[duplicateSlot].name='Signal';
    await save();
    await check(label,input,'--material',label);
    await check(label,gltf,'--attachment',buffer,'--material',label);
    await checkPair();
    await verifyDuplicates();
    await page.locator('.paint-menu summary').getByText('文件',{exact:true}).click();
    await page.locator('#file-import-trigger').press('ArrowRight');
    await page.locator('#import-model-gltf').press('Enter');
    const dialog=page.locator('#new-paint-dialog');
    await dialog.locator('input[webkitdirectory]').setInputFiles(tree);
    const entry=name=>dialog.locator('.model-browser-entries').getByRole('button',{name,exact:true});
    await entry('paired.gltf').click();
    for(const side of ['后','前']){
      await entry(side).dblclick();
      assert.equal(await entry('mesh.bin').getAttribute('aria-pressed'),'false');
      await entry('mesh.bin').click();
      await entry('mesh.bin').press('Alt+ArrowUp');
    }
    await entry('后').dblclick();
    assert.equal(await entry('mesh.bin').getAttribute('aria-pressed'),'true');
    await dialog.locator('#new-paint-model-drop[aria-busy=false]').waitFor({state:'attached'});
    assert.ok(await dialog.locator('#new-paint-submit').isEnabled(),await dialog.locator('#new-paint-error').textContent());
    const uploaded=page.waitForResponse(r=>r.url().includes('/api/projects/gltf-import?'));
    await dialog.locator('#new-paint-submit').click();
    const result=await (await uploaded).json();
    assert.ok(result.id,result.error);
    assert.ok(unpack(await fs.readFile(read(result.id).source.reviewSource)).bin.equals(bin));
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await serverRead(),serverBefore);
  });
}
console.log('PASS M-01 separate same-named BINs, material by original GLB/glTF name, reorder, reserved names, duplicate refusal and explicit index');
