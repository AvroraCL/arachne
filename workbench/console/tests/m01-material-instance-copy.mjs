// Making a material independent must not introduce another synchronized user.
import assert from 'node:assert/strict';
import path from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {arachneCliPath} from '../paint-tools.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import fs from 'node:fs/promises';
import {unpack,writer} from '../mesh-glb.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';

await using tmp=await createTestRun('m01-material-instance-');
const sample=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {runPaintCommands}=await import('../paint.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {doc}=unpack(await fs.readFile(sample.source.reviewSource));
const material=sample.source.material,id=sample.paint.layers[0].id;
const node=doc.nodes.findIndex(n=>doc.meshes[n.mesh]?.primitives.some(p=>doc.materials[p.material].name===material));
async function edit(doc,name,edit){
  await runPaintCommands(doc,{revision:doc.revision,operations:[{op:'textureSet',name,edit}]});
  return read(doc.id);
}
const update=color=>({op:'update',id,patch:{values:{color}}});
try{
  const instance=await edit(sample,'Signal',{op:'instance',sourceSet:material,id});
  const asset=sample.paint.layers.find(l=>l.mask).mask;
  const layout={[material]:{size:4096,tiles:[
    {number:1001,color:'#ccddff'},{number:1012,asset,maps:{roughness:{asset}}}
  ]}};
  await runPaintCommands(instance,{revision:instance.revision,operations:[{op:'textureLayout',layout}]});
  const linked=read(instance.id);
  const original=linked.paint.layers[0];
  assert.ok(original.instanceId);
  if(process.argv.includes('--cli')||process.argv.includes('--cli-delivery'))await checkArchiveFork(linked,asset);
  const result=await editProjectMesh(linked,{revision:linked.revision,operation:{
    type:'assignMaterial',node,nodes:[node],source:material,mode:'copy'
  }});
  const copy=read(sample.id),name=result.meshSelection.material;
  assert.equal(copy.paint.textureSets[name].layers[0].instanceId,undefined);
  const changed=await edit(copy,name,update('#991122'));
  assert.deepEqual(changed.paint.layers,linked.paint.layers);
  assert.deepEqual(changed.paint.textureSets.Signal,linked.paint.textureSets.Signal);
  const synced=await edit(changed,material,update('#225588'));
  function verify(d){
    const signal=d.paint.textureSets.Signal.layers.find(l=>l.instanceId===original.instanceId);
    assert.deepEqual(d.paint.textureLayout[material],linked.paint.textureLayout[material]);
    assert.deepEqual(d.paint.textureLayout[name],linked.paint.textureLayout[material]);
    assert.equal(d.paint.textureLayout[name].tiles.length,2);
    assert.equal(d.paint.layers[0].values.color,'#225588');
    assert.equal(signal.values.color,'#225588');
    assert.equal(d.paint.textureSets[name].layers[0].values.color,'#991122');
  }
  verify(synced);
  for(const expected of [changed,copy,linked]){
    travel(sample.id,read(sample.id).revision,'undo');
    assert.deepEqual(read(sample.id).paint,expected.paint);
  }
  for(let i=0;i<3;i++)travel(sample.id,read(sample.id).revision,'redo');
  const active=read(sample.id);
  verify(active);
  async function assign(doc,source,name,useCurrentMesh=false){
    await editProjectMesh(doc,{revision:doc.revision,useCurrentMesh,operation:{
      type:'assignMaterial',node,nodes:[node],source,name,mode:'existing'
    }});
    return read(doc.id);
  }
  const idle=await assign(active,name,material);
  const {renderSceneObjects}=await import('../render-scene-objects.mjs');
  const scene=await renderSceneObjects(idle);
  assert.ok(!Object.hasOwn(scene.textureSlots,name));
  assert.ok(scene.unusedTextureSlots.includes(name));
  const reopened=process.argv.includes('--delivery')?await deliver(idle,name):await reopenTransfer(idle,tmp.path);
  verify(reopened);
  const updated=await rework(reopened,name);
  verify(updated);
  await assert.rejects(assign(updated,material,name),/操作栈之后源模型已更新/);
  const reused=process.argv.includes('--assign-browser')?await checkReassignment(updated,name):await assign(updated,material,name,true);
  verify(reused);
  assert.ok(Object.hasOwn((await renderSceneObjects(reused)).textureSlots,name));
  if(process.argv.includes('--browser'))await checkUnusedSlot(idle,name);
  console.log('PASS M-01 independent material edit, original instances, two UDIMs, idle slot backup and reassignment, undo and redo');
}finally{stopMeshWorker();}

// Opt-in: run the real 4K bake, both delivery paths and reassign the
// archived dormant material to a mesh after restoring the texture package.
async function deliver(doc,idle,{cliFork=false}={}){
  const {setBaseUrl,submit,getJob,jobDir,stop}=await import('../jobs.mjs');
  const {previewState}=await import('../public/paint-delivery-jobs.mjs');
  const {restorePaint,checkPaintPreview}=await import('../paint.mjs');
  const {setTimeout:delay}=await import('node:timers/promises');
  setBaseUrl('http://127.0.0.1/');
  async function run(type,options){
    const job=submit(doc.id,type,doc.revision,crypto.randomUUID(),null,null,options);
    const deadline=Date.now()+180000;
    for(;;){
      const state=getJob(doc.id,job.id);
      if(state.status==='completed')return state;
      assert.ok(state.status!=='failed'&&Date.now()<deadline,state.error??state.status);
      await delay(100);
    }
  }
  try{
    const preview=await run('paint-preview');
    assert.deepEqual(preview.unusedTextureSets,[idle]);
    assert.ok(!Object.hasOwn(preview.textureSetBakes,idle));
    assert.equal(previewState(doc,[preview]).ready,preview);
    const partial=structuredClone(preview);
    delete partial.textureSetBakes.Signal;
    partial.unusedTextureSets.push('Signal');
    await assert.rejects(checkPaintPreview(doc,partial),/材质指派已变化/);
    const confirmation={previewId:preview.id,confirmed:true};
    const glb=await run('paint-glb-export',confirmation);
    const {doc:model}=unpack(await fs.readFile(jobDir(doc.id,glb.id)+'/model.glb'));
    const slot=model.materials.findIndex(m=>m.name===idle);
    assert.ok(!model.nodes.some(n=>model.meshes[n.mesh]?.primitives.some(p=>p.material===slot)));
    if(!cliFork)assert.ok(!model.meshes.some(m=>m.primitives.some(p=>p.material===slot)));
    const textures=await run('paint-texture-export',confirmation);
    const archive=jobDir(doc.id,textures.id)+'/textures/project.zip';
    const reopened=await restorePaint(archive,await fs.mkdtemp(tmp.path+'/restore-textures-'));
    const restored=read(reopened.id);
    assert.deepEqual(restored.paint.textureSets,doc.paint.textureSets);
    const {unzipSync,zipSync}=await import('three/addons/libs/fflate.module.js');
    const files=unzipSync(await fs.readFile(archive));
    const report=JSON.parse(Buffer.from(files['project-report.json']));
    assert.deepEqual(report.unusedTextureSets,[idle]);
    delete report.textureSets.Signal;
    report.unusedTextureSets.push('Signal');
    files['project-report.json']=Buffer.from(JSON.stringify(report));
    const forged=tmp.path+'/forged.zip';
    await fs.writeFile(forged,zipSync(files,{level:0}));
    await assert.rejects(restorePaint(forged,await fs.mkdtemp(tmp.path+'/reject-')),/仍有物体使用/);
    console.log('PASS M-01 4K material bake, GLB, texture ZIP and verified dormant slot');
    return restored;
  }finally{if(!cliFork)await stop();}
}

async function checkUnusedSlot(doc,name){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,doc.id,async({page,serverRead,until})=>{
    const requests=[];
    page.on('request',request=>{
      if(request.url().includes('/paint/live'))requests.push(request.postDataJSON()?.textureSet);
    });
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=material]:enabled').click();
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
    const slot=page.locator('.texture-set-row[aria-label="'+name+'"]:visible');
    await slot.waitFor();
    await slot.scrollIntoViewIfNeeded();
    await until(()=>requests.some(Boolean),'活动材质预览请求');
    const active=page.locator('.texture-set-row[aria-label=Signal]:visible');
    await active.click();
    await page.locator('.texture-set-row[aria-label=Signal][aria-pressed=true]:visible').waitFor();
    if(process.env.ARACHNE_IDLE_SLOT_SCREENSHOT){
      await slot.scrollIntoViewIfNeeded();
      await page.locator('.editor-area[data-editor=textureSets]:visible').screenshot({path:process.env.ARACHNE_IDLE_SLOT_SCREENSHOT});
    }
    assert.equal((await serverRead()).revision,doc.revision);
    assert.equal(await slot.locator('small').textContent(),'未指派');
    assert.ok(await slot.isDisabled());
    assert.match(await slot.getAttribute('title'),/指定材质 → 已有材质/);
    assert.ok(await slot.locator('..').locator('.texture-set-eye').isDisabled());
    assert.ok(!requests.includes(name));
    await page.locator('.editor-viewport[data-state=ready]:visible').first().hover();
    await page.keyboard.press('Control+z');
    await until(async()=>await slot.isEnabled()&&requests.includes(name),'撤销后恢复材质和预览');
    await slot.click();
    await until(async()=>await slot.getAttribute('aria-pressed')==='true','选择恢复的材质');
    await page.locator('.editor-viewport[data-state=ready]:visible').first().hover();
    await page.keyboard.press('Control+Shift+z');
    await until(async()=>await slot.isDisabled()&&(await slot.locator('small').textContent())==='未指派','重做后不再使用此材质');
    await page.locator('.texture-set-row[aria-pressed=true]:enabled:visible').waitFor();
    console.log('PASS M-01 idle slot, undo / redo and active requests for reassigned materials only');
  });
}

// A spare stack has no faces to reproject. Keep its assets only if both
// files still declare exactly one identically named, unassigned slot.
async function rework(doc,idle){
  const {updateProjectGlb}=await import('../model-registration.mjs');
  const source=unpack(await fs.readFile(doc.source.reviewSource));
  const input=tmp.path+'/revision.glb';
  const write=async change=>{
    const copy=structuredClone(source.doc);
    change(copy,copy.materials.findIndex(m=>m.name===idle));
    await fs.writeFile(input,writer(copy,source.bin).finish());
  };
  const send=async(current,mode)=>updateProjectGlb(current,current.revision,input,
    await fs.mkdtemp(tmp.path+'/rework-'),undefined,undefined,mode);
  await write((file,index)=>{file.materials[index].name='Other';});
  await assert.rejects(send(doc,'preview'),/未指派的材质.*唯一同名/);
  await write((file,index)=>{file.materials.push(structuredClone(file.materials[index]));});
  await assert.rejects(send(doc,'preview'),/未指派的材质.*唯一同名|重名|重复/);
  await write((file,index)=>{
    // Assign an actual user. Appending an orphan mesh alone does not
    // reference this slot from any object (see checkArchiveFork).
    file.meshes[file.nodes[node].mesh].primitives[0].material=index;
  });
  await assert.rejects(send(doc,'preview'),/未指派的材质.*唯一同名/);
  assert.equal(read(doc.id).revision,doc.revision);
  await write(file=>{file.asset.generator='Direct edit';});
  const direct=await send(doc);
  assert.deepEqual(direct.paint.textureSets[idle],doc.paint.textureSets[idle]);
  await write(file=>{file.asset.generator='Checked reprojection';});
  const review=await send(direct,'preview');
  assert.deepEqual(review.unusedTransfers,[idle]);
  assert.ok(!review.summary.some(row=>row.material===idle));
  const next=await send(direct,review.token);
  assert.deepEqual(next.paint.textureSets[idle],doc.paint.textureSets[idle]);
  return next;
}

async function checkReassignment(doc,name){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,doc.id,async({page,serverRead,until})=>{
    page.setDefaultTimeout(9000);
    const object=page.locator('[data-scene-object-id="'+node+'"] .editor-layer-name:visible');
    if(!await object.count()){
      await page.locator('[data-scene-collection-id] button[aria-expanded=false]:visible').first().click();
    }
    await object.click();
    const inspector=page.locator('.object-property-editor:visible');
    const assign=inspector.getByRole('button',{name:'指定材质',exact:true});
    if(!await assign.isVisible())await inspector.locator('summary').filter({hasText:'涂装材质'}).first().click();
    await assign.click();
    const dialog=page.locator('dialog.assign-material[open]');
    const submit=dialog.getByRole('button',{name:'指定',exact:true});
    await dialog.locator('[name=slot]').selectOption(name,{force:true});
    await submit.click();
    await dialog.getByRole('alert').filter({hasText:'旧的建模步骤'}).waitFor();
    assert.equal((await serverRead()).revision,doc.revision);
    const reset=dialog.getByRole('checkbox',{name:/使用当前网格作为新起点/});
    if(process.env.ARACHNE_RESET_SCREENSHOT)await dialog.screenshot({path:process.env.ARACHNE_RESET_SCREENSHOT});
    assert.equal(await reset.count(),1);
    assert.ok(!await reset.isChecked());
    assert.ok(await submit.isDisabled());
    await dialog.getByRole('button',{name:'取消'}).click();
    assert.equal((await serverRead()).revision,doc.revision);
    await assign.click();
    await dialog.locator('[name=slot]').selectOption(name,{force:true});
    await submit.click();
    await reset.waitFor();
    assert.ok(!await reset.isChecked());
    await reset.check();
    await submit.click();
    await dialog.waitFor({state:'hidden'});
    await until(async()=>(await serverRead()).revision===doc.revision+1,'指定保留的材质');
    console.log('PASS M-01 reassign only after explicit confirmation of mesh history reset');
  });
  return read(doc.id);
}

// A CLI fork must behave exactly like Make Independent in the mesh editor,
// including UV history for both the painted material and the UDIM bitmap.
async function checkArchiveFork(linked,asset){
  const {forkProject}=await import('../store.mjs');
  const {restorePaint,verifyPaint}=await import('../paint.mjs');
  const start=await forkProject(linked.id,linked,'M-01 CLI fork',{copyPaintAssets:true});
  const layout=structuredClone(start.paint.textureLayout);
  layout[material].tiles[0]={number:1001,asset};
  await runPaintCommands(start,{revision:start.revision,operations:[{op:'textureLayout',layout}]});
  const p=readUVLayout(unpack(await fs.readFile(start.source.reviewSource)),material).layout[0];
  const [x,y]=p.vertices.reduce(([a,b],[u,v])=>[a+u/p.vertices.length,b+v/p.vertices.length],[0,0]);
  const points=p.vertices.map(([u,v],i)=>[i,x+(u-x)*.65,y+(v-y)*.65]);
  const before=read(start.id);
  await editProjectMesh(before,{revision:before.revision,operation:{
    type:'uvEdit',material,keepPaint:true,changes:[{node:p.node,primitive:p.primitive,points}]
  }});
  const original=read(start.id),input=path.join(tmp.path,'source.arcd'),output=path.join(tmp.path,'fork.arcd');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),[...args,'--json'],
    {env:{...process.env,ARACHNE_NODE:process.execPath}})).stdout);
  await checkLongSlotNames(cli);
  await cli('project','save','--project',original.id,'--output',input);
  const names=doc.nodes.filter(n=>n.mesh!=null&&n.name!=='Service').map(n=>n.name);
  const many=await cli('part','material','--archive',input,'--output',path.join(tmp.path,'many.arcd'),
    ...names.flatMap(n=>['--name',n]),'--make-unique','--metallic','0.3');
  assert.equal(many.forkUsers,undefined);
  for(const {source,name} of many.derived){
    const users=new Set(many.verification.bindings.filter(b=>b.source===source).map(b=>b.object));
    assert.equal(name,source+' · '+names.find(n=>users.has(n)));
  }
  const result=await cli('part','material','--archive',input,'--output',output,
    '--name',doc.nodes[node].name,'--make-unique','--roughness','0.37');
  assert.equal(result.verification.originalPaintAndMasksUnchanged,true);
  const name=result.derived[0].name;
  const copy=read((await restorePaint(output,await fs.mkdtemp(path.join(tmp.path,'fork-')))).id);
  await verifyPaint(copy);
  assert.equal(copy.paint.textureSets[name].base.roughness,.37);
  assert.deepEqual(copy.paint.textureLayout[name],original.paint.textureLayout[material]);
  assert.equal(copy.paint.textureSets[name].layers[0].instanceId,undefined);
  for(const key of ['material','tileMaterial']){
    const from=original.paint.uvTransfers.find(row=>row[key]===material);
    const to=copy.paint.uvTransfers.find(row=>row[key]===name);
    assert.ok(from&&to);
    assert.equal(to.from,from.from);
    if(key==='tileMaterial'){
      assert.match(to.checksum,/^[a-f0-9]{64}$/);
      assert.notEqual(to.checksum,from.checksum);
    }
  }
  const changed=await edit(copy,name,update('#773311'));
  assert.equal(changed.paint.textureSets[name].layers[0].values.color,'#773311');
  assert.deepEqual(changed.paint.layers,original.paint.layers);
  assert.deepEqual(changed.paint.textureSets.Signal,original.paint.textureSets.Signal);
  assert.deepEqual(read(original.id).paint,original.paint);
  // Forking the last user again leaves unreferenced mesh records in a
  // lossless GLB. They must not reactivate the first material's bake.
  const next=path.join(tmp.path,'second.arcd');
  const second=await cli('part','material','--archive',output,'--output',next,
    '--name',doc.nodes[node].name,'--make-unique','--roughness','0.64');
  const detached=read((await restorePaint(next,await fs.mkdtemp(path.join(tmp.path,'second-')))).id);
  await verifyPaint(detached);
  const {renderSceneObjects}=await import('../render-scene-objects.mjs');
  const scene=await renderSceneObjects(detached),active=second.derived[0].name;
  assert.ok(scene.unusedTextureSlots.includes(name));
  assert.ok(Object.hasOwn(scene.textureSlots,active));
  assert.equal(Object.hasOwn(scene.textureSlots,name),false);
  assert.deepEqual(detached.paint.textureSets[name],copy.paint.textureSets[name]);
  assert.deepEqual(detached.paint.textureLayout[active],copy.paint.textureLayout[name]);
  if(process.argv.includes('--cli-delivery')){
    const restored=await deliver(detached,name,{cliFork:true});
    assert.deepEqual(restored.paint.textureLayout,detached.paint.textureLayout);
  }
  console.log('PASS M-01 CLI independent material, both UV histories, two UDIMs and original linked layers');
}

// CAD names can each fit independently but exceed the GLB name budget when
// combined. A second fork must not rename either the node or the first slot.
async function checkLongSlotNames(cli){
  const model=unpack(await fs.readFile(sample.source.reviewSource));
  const index=model.doc.materials.findIndex(m=>m.name===material);
  const name='M-01-'+('上甲板机电系统'.repeat(29))+'左舷-01';
  model.doc.nodes[node].name=name;
  const pathGLB=path.join(tmp.path,'long.glb');
  await fs.writeFile(pathGLB,writer(model.doc,model.bin).finish());
  const {project}=await cli('project','open',pathGLB,'--material',String(index));
  const first=await cli('part','material','--project',project,'--name',name,'--make-unique','--roughness','0.32');
  const input=path.join(tmp.path,'long.arcd'),output=path.join(tmp.path,'long-second.arcd');
  await cli('project','save','--project',project,'--output',input);
  const second=await cli('part','material','--archive',input,'--output',output,
    '--name',name,'--make-unique','--metallic','0.8');
  assert.equal(second.verification.originalPaintAndMasksUnchanged,true);
  assert.equal(first.derived[0].name,second.derived[0].source);
  assert.notEqual(first.derived[0].name,second.derived[0].name);
  assert.ok(second.derived[0].name.startsWith(material));
  assert.ok(second.derived[0].name.endsWith('左舷-01'));
}
