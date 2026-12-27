// Validate a replacement before publishing any mesh or layer changes.
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

await using tmp=await createTestRun('m01-material-transfer-');
const doc=await openM01Fixture(tmp.path);
const {updateProjectGlb}=await import('../model-registration.mjs');
const {read,travel}=await import('../store.mjs');
const source=await fs.readFile(doc.source.reviewSource),input=path.join(tmp.path,'model.glb');
async function test(kind){
  const model=unpack(source),out=writer(model.doc,model.bin);
  const [lid,hatch]=model.doc.meshes.flatMap(m=>m.primitives)
    .filter(p=>model.doc.materials[p.material].name===doc.source.material);
  const uv=rows(model,lid.attributes.TEXCOORD_0,'VEC2');
  const attr=hatch.attributes;
  switch(kind){
    case 'renamed': model.doc.materials[lid.material].name='Porcelain v2';break;
    case 'swapped': hatch.material=model.doc.materials.findIndex(m=>m.name==='Alloy');break;
    case 'missing': delete attr.TEXCOORD_0;break;
    case 'object': model.doc.nodes[2].name='Dorsal revision';break;
    case 'shared': attr.TEXCOORD_0=lid.attributes.TEXCOORD_0;break;
    case 'overlap': attr.TEXCOORD_0=out.attribute(uv.flatMap(([u,v])=>[u+.0003,v]),'VEC2',5126);break;
    case 'collapsed': attr.TEXCOORD_0=out.attribute(uv.flatMap(()=>[.2,.2]),'VEC2',5126);break;
  }
  await fs.writeFile(input,out.finish());
  const send=async mode=>updateProjectGlb(doc,doc.revision,input,await fs.mkdtemp(tmp.path+'/glb-'),undefined,undefined,mode);
  const mismatch={
    renamed:/缺少原材质.*Porcelain.*Dorsal.*图元 #0.*Porcelain v2/,
    swapped:/Service.*图元 #0.*Alloy.*Porcelain/,
    object:/物体 #2.*Dorsal revision.*Dorsal/
  }[kind];
  if(mismatch){
    await assert.rejects(send(),mismatch);
    await assert.rejects(send('preview'),mismatch);
  }else if(kind==='missing')await assert.rejects(send('preview'),/缺少 UV/);
  else await assert.rejects(send('preview'),kind==='collapsed'
    ? /Porcelain.*Service.*面 #0.*UV 已退化/
    : /Porcelain.*UV 重叠.*Service.*面 #0.*Dorsal.*面 #0/);
  assert.deepEqual(read(doc.id),doc);
}
for(const kind of ['renamed','swapped','object','missing','shared','overlap','collapsed'])await test(kind);

// A periodic, untextured slot can lie completely outside [0,1]. The DCC
// re-export has no knowledge of the workbench's repeat opt-in.
const {importModelProject}=await import('../model-registration.mjs');
const periodic=unpack(source),out=writer(periodic.doc,periodic.bin);
const slot=periodic.doc.materials.findIndex(m=>m.name==='Alloy');
delete periodic.doc.materials[slot].pbrMetallicRoughness.baseColorTexture;
for(const p of periodic.doc.meshes.flatMap(m=>m.primitives)){
  if(p.material!==slot)continue;
  const attr=p.attributes,uv=rows(periodic,attr.TEXCOORD_0,'VEC2');
  attr.TEXCOORD_0=out.attribute(uv.flatMap(([u,v])=>[u+1,v]),'VEC2',5126);
}
const raw=out.finish();
await fs.writeFile(input,raw);
const scratch=()=>fs.mkdtemp(tmp.path+'/repeat-');
const imported=await importModelProject(input,await scratch(),'glb',{name:'M-01 repeat',material:slot,repeatUv:true,preserveTextures:true});
const original=read(imported.id);
assert.equal(original.source.material,'Alloy');
const muted=unpack(raw);
muted.doc.materials[slot].extras={arachneRepeatUV:false};
await fs.writeFile(input,writer(muted.doc,muted.bin).finish());
await assert.rejects(updateProjectGlb(original,original.revision,input,await scratch()),/原涂装材质已无有效 UV 面/);
assert.deepEqual(read(imported.id),original);
await fs.writeFile(input,raw);
await assert.rejects(updateProjectGlb(original,original.revision,input,await scratch()),/所选模型与当前工程相同/);
const edited=unpack(raw);
edited.doc.materials[slot].pbrMetallicRoughness.roughnessFactor=.314;
await fs.writeFile(input,writer(edited.doc,edited.bin).finish());
await updateProjectGlb(original,original.revision,input,await scratch());
const after=read(imported.id),review=unpack(await fs.readFile(after.source.reviewSource));
assert.equal(review.doc.materials[slot].extras.arachneRepeatUV,true);

const {editPaint}=await import('../paint.mjs');
const painted=editPaint(after,{revision:after.revision,operations:[{op:'add',kind:'fill',patch:{name:'Alloy repeat'}}]});
const changed=unpack(raw),next=writer(changed.doc,changed.bin);
for(const p of changed.doc.meshes.flatMap(m=>m.primitives)){
  if(changed.doc.materials[p.material].name!=='Porcelain')continue;
  const attr=p.attributes,uv=rows(changed,attr.TEXCOORD_0,'VEC2');
  attr.TEXCOORD_0=next.attribute(uv.flatMap(([u,v])=>[1-u,v]),'VEC2',5126);
}
await fs.writeFile(input,next.finish());
const apply=async mode=>updateProjectGlb(painted,painted.revision,input,await scratch(),undefined,undefined,mode);
const plan=await apply('preview');
assert.ok(plan.summary.some(s=>s.material==='Alloy'&&s.matched>0&&!s.missed));
await apply(plan.token);
const final=read(imported.id);
assert.deepEqual(final.paint.layers,painted.paint.layers);
assert.ok(!final.paint.uvTransfers?.some(x=>x.material==='Alloy'));

assert.equal(unpack(await fs.readFile(final.source.reviewSource)).doc.materials[slot].extras.arachneRepeatUV,true);
travel(imported.id,final.revision,'undo');
assert.equal(read(imported.id).source.reviewSource,painted.source.reviewSource);

// Never use that fast path when the periodic UV coordinates really moved.
const changedSlot=unpack(raw),shift=writer(changedSlot.doc,changedSlot.bin);
const repeated=changedSlot.doc.meshes.flatMap(m=>m.primitives).find(p=>p.material===slot);
const uv=rows(changedSlot,repeated.attributes.TEXCOORD_0,'VEC2');
repeated.attributes.TEXCOORD_0=shift.attribute(uv.flatMap(([u,v])=>[u+.1,v]),'VEC2',5126);
await fs.writeFile(input,shift.finish());
const current=read(imported.id);
await assert.rejects(updateProjectGlb(current,current.revision,input,await scratch(),undefined,undefined,'preview'),/仅适用于 0–1 UV/);
assert.deepEqual(read(imported.id),current);

// All UVs of Alloy are in the next period. A successful registration
// must also wrap the textures Three actually draws after the replacement.
if(process.argv.includes('--browser')){
  const {withTransferBrowser}=await import('./model-transfer-browser.mjs');
  await withTransferBrowser(tmp.path,current.id,async({page,serverRead,serverBefore,until})=>{
    await page.evaluate(async()=>{
      const T=await import('three'),original=T.Material.prototype.onBeforeRender;
      T.Material.prototype.onBeforeRender=function(...args){
        if(this.userData?.sourceMaterial==='Alloy'&&this.map?.isDataTexture){
          const key=this.isMeshBasicMaterial?'inspection':'surface';
          window[key]=this.map.wrapS===T.RepeatWrapping&&this.map.wrapT===T.RepeatWrapping?'repeat':'clamp';
        }
        return original.apply(this,args);
      };
    });
    await page.locator('[data-area-mode=material]:enabled').click();
    const viewport=page.locator('.editor-viewport[data-state=ready]:visible').first();
    await viewport.hover();
    assert.equal(await until(()=>page.evaluate(()=>window.surface),'读取平铺材质'),'repeat');
    const canvas=viewport.locator('canvas').first();
    await viewport.and(page.locator('[data-material-inspection]')).waitFor();
    await canvas.press('c');
    await viewport.and(page.locator('[data-inspected-channel=color]')).waitFor();
    await page.evaluate(()=>{window.inspection=null;});
    await canvas.press('c');
    await viewport.and(page.locator('[data-inspected-channel=metallic]')).waitFor();
    assert.equal(await until(()=>page.evaluate(()=>window.inspection),'读取金属度贴图'),'repeat');
    assert.deepEqual(await serverRead(),serverBefore);
  });
  console.log('PASS M-01 repeat UV after replacement: rendered material and single-channel inspection');
}
