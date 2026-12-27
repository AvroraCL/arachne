// Use the production projection history as the only copy of the original GLB.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-model-recovery-');
const doc=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {editPaint,savePaintCopy,verifyPaint}=await import('../paint.mjs');
const {recoverProjectCopy}=await import('../project-model-recovery.mjs');
const layer=editPaint(doc,{revision:doc.revision,operations:[
  {op:'add',kind:'fill',patch:{name:'历史投影',maskEnabled:true,maskBase:.6}},
]});
const painted=editPaint(layer,{revision:layer.revision,operations:[
  {op:'stroke',target:'mask',id:layer.paint.layers.at(-1).id,stroke:{
    radius:.12,opacity:1,hardness:.9,value:1,stamps:Array.from({length:1024},()=>[.30,0,.225,0,0,1]),
  }},
]});
const original=await savePaintCopy(painted,{name:'M-01 原始工程',revision:painted.revision});
const {reviewSource,baseImage,files}=original.source;
const mesh=await fs.readFile(reviewSource),input=path.join(tmp.path,'edited.glb');
const model=unpack(mesh);
model.doc.nodes[4].translation[0]+=.001;
await fs.writeFile(input,writer(model.doc,model.bin).finish());
const updated=await updateProjectGlb(painted,painted.revision,input,await fs.mkdtemp(path.join(tmp.path,'change-')));
const history=path.join(path.dirname(updated.source.reviewSource),'history',files[reviewSource]);
const candidate=path.join(history,'model.glb');
assert.ok((await fs.readFile(candidate)).equals(mesh));
const check=snapshot=>recoverProjectCopy(snapshot.id,snapshot,{checkModel:true});
const restore=(snapshot,proof,revision=snapshot.revision)=>recoverProjectCopy(snapshot.id,snapshot,{repair:proof,revision});
assert.equal((await check(original)).broken,0);
assert.equal((await check(updated)).total,8);
const entries=async()=>Promise.all(['model-sources','projects'].map(async dir=>(await fs.readdir(path.join(tmp.path,dir))).sort()));
const before=await entries();
const {startViewport,viewportTopology,viewportFile}=await import('../viewport.mjs');
const manifest=await startViewport(original);
assert.equal(manifest.status,'ready');
await fs.copyFile(input,reviewSource);
await assert.rejects(startViewport(original),/GLB 文件已变化/);
await assert.rejects(viewportFile(original,'model.glb',manifest.key),/GLB 文件已变化/);
await assert.rejects(viewportTopology(original),/GLB 文件已变化/);
await fs.unlink(reviewSource);
await fs.appendFile(baseImage,'modified');
await assert.rejects(restore(original),/检查模型/);
const report=await check(original);
assert.equal(report.broken,2);
assert.equal(report.found,2);
assert.deepEqual(report.examples.sort(),['base.png','model.glb']);
assert.match(report.proof,/^[a-f0-9]{64}$/);
await assert.rejects(restore(original,report.proof,original.revision+1),/工程已修改/);
await assert.rejects(restore(original,'wrong'),/重新检查/);
const registration=path.join(path.dirname(reviewSource),'registration.json');
const saved=await fs.readFile(registration);
await fs.appendFile(registration,'changed');
await assert.rejects(restore(original,report.proof),/重新检查/);
await fs.writeFile(registration,saved);
if(process.platform!=='win32'){
  const hidden=path.join(tmp.path,'other.glb');
  await fs.rename(candidate,hidden);
  await fs.symlink(hidden,candidate);
  assert.equal((await check(original)).proof,null);
  await fs.unlink(candidate);
  await fs.rename(hidden,candidate);
}
await fs.copyFile(input,candidate);
assert.equal((await check(original)).proof,null);
await assert.rejects(restore(original,report.proof),/重新检查/);
await fs.writeFile(candidate,mesh);
await assert.rejects(restore({...original,source:{...original.source,uvSha256:'a'.repeat(64)}},report.proof),/清单不完整/);
assert.deepEqual(await entries(),before);
const recovered=read((await restore(original,report.proof)).id);
assert.notEqual(recovered.source.reviewSource,reviewSource);
assert.notEqual(recovered.source.reviewSource,updated.source.reviewSource);
assert.deepEqual(recovered.paint.layers,original.paint.layers);
assert.deepEqual(read(original.id),original);
assert.deepEqual(read(updated.id),updated);
await assert.rejects(fs.stat(reviewSource),{code:'ENOENT'});
assert.ok((await fs.readFile(baseImage)).subarray(-8).equals(Buffer.from('modified')));
await verifyPaint(recovered);


// The inverse direction also restores a broken pinned revision from another registration.
await fs.unlink(candidate);
const historyReport=await check(updated);
assert.equal(historyReport.broken,1);
assert.equal(historyReport.found,1);
const repaired=read((await restore(updated,historyReport.proof)).id);
assert.deepEqual(repaired.source.history,updated.source.history);
assert.deepEqual(repaired.paint.layers,updated.paint.layers);
await verifyPaint(repaired);
if(process.argv.includes('--browser')){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,repaired.id,async({page,serverBefore,serverRead})=>{
    const model=path.join(path.dirname(repaired.source.reviewSource),'history',files[reviewSource],'model.glb');
    const requests=[];
    page.on('request',r=>{if(r.url().endsWith('/paint/recovery')&&r.method()==='POST')requests.push(r.postDataJSON());});
    const liveModel=repaired.source.reviewSource,matching=updated.source.reviewSource;
    const existing=await fs.readFile(liveModel);
    await fs.writeFile(liveModel,mesh); // Valid GLB for a different revision.
    await fs.unlink(matching);
    await page.reload();
    const prompt=page.locator('.viewport-recovery:visible').first();
    await prompt.getByText('GLB 文件已变化',{exact:false}).waitFor();
    if(process.env.ARACHNE_RECOVERY_SCREENSHOT)await page.screenshot({path:process.env.ARACHNE_RECOVERY_SCREENSHOT.replace('.png','-prompt.png')});
    const action=prompt.getByRole('button',{name:'打开保存与恢复'});
    await action.focus();await action.press('Enter');
    const section=page.locator('#settings-saving');
    const check=section.getByRole('button',{name:'检查模型'});
    const copy=section.getByRole('button',{name:'恢复为副本'});
    await check.waitFor();
    await page.waitForFunction(()=>document.activeElement?.textContent==='检查模型');
    assert.deepEqual(requests,[]);
    await page.keyboard.press('Enter');
    await section.getByText('请打开完好的 .arcd 工程包',{exact:false}).waitFor();
    assert.ok(await copy.isDisabled());
    await fs.writeFile(matching,existing);
    await fs.unlink(model);
    await check.click();
    await section.getByText('已找到全部匹配文件',{exact:false}).waitFor();
    assert.equal(requests.length,2);
    assert.equal(requests[0].checkModel,true);
    const bounds=await section.locator('.studio-row').last().evaluate(el=>({scroll:el.scrollWidth,w:el.clientWidth}));
    assert.ok(bounds.scroll<=bounds.w);
    assert.ok((await copy.boundingBox()).height<40,'Recovery controls should fit on one line');
    if(process.env.ARACHNE_RECOVERY_SCREENSHOT)await page.locator('#settings-dialog').screenshot({path:process.env.ARACHNE_RECOVERY_SCREENSHOT});
    const pending=page.waitForResponse(r=>r.url().endsWith('/paint/recovery')&&r.request().method()==='POST');
    await copy.click();
    const response=await pending;
    assert.equal(response.status(),201);
    const result=await response.json();
    await section.getByText('已创建 '+result.name,{exact:false}).waitFor();
    assert.notEqual(result.id,repaired.id);
    await verifyPaint(read(result.id));
    assert.deepEqual(await serverRead(),serverBefore);
    await assert.rejects(fs.stat(model),{code:'ENOENT'});
    assert.ok((await fs.readFile(liveModel)).equals(mesh));
    await fs.writeFile(liveModel,existing);
    await fs.writeFile(model,mesh);
    console.log('PASS browser recovery: on demand, correct history file, verified copy, original unchanged');
  });
}
await reopenTransfer(repaired,tmp.path);
console.log('PASS M-01 GLB recovery: missing input, corrupt base, stale proof, incomplete history, isolated copies, pinned strokes, reopen');
