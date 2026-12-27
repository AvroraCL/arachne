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
const {read}=await import('../store.mjs');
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
