// M-01, two tiles with different material channels, no installed project needed.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-tiled-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,commit,travel}=await import('../store.mjs');
const {importModelProject,updateProjectGlb}=await import('../model-registration.mjs');
const model='registration/model.glb';
const archive=await fs.readFile(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const source=Buffer.from(unzipSync(archive,{filter:f=>f.name===model})[model]);
const name='Porcelain';
const scratch=()=>fs.mkdtemp(tmp.path+'/update-');
function coordinates(bytes,make){
  const file=unpack(bytes),out=writer(file.doc,file.bin),uvs=[];
  for(const m of file.doc.meshes)for(const p of m.primitives){
    if(file.doc.materials[p.material].name!==name)continue;
    const values=rows(file,p.attributes.TEXCOORD_0,'VEC2');
    if(make)p.attributes.TEXCOORD_0=out.attribute(values.flatMap(([u,v])=>[u+uvs.length%2,v]),'VEC2',5126);
    uvs.push(values);
  }
  return make?out.finish():uvs;
}
const tiled=coordinates(source,true),original=coordinates(tiled);
assert.ok(original.flat().some(([u])=>u>1));
const input=path.join(tmp.path,'robot.glb');
await fs.writeFile(input,tiled);
const {id}=await importModelProject(input,await scratch(),'glb',{name:'M-01 UDIM',preserveTextures:true});
const layout={size:1024,tiles:[{number:1001,color:'#ff0000'},{number:1002,color:'#00ffff',maps:{roughness:{color:'#808080'}}}]};
commit(id,read(id).revision,d=>{d.paint.textureLayout={[name]:layout};return d;},'设置瓦片');
const before=read(id);
const updated=path.join(tmp.path,'new.glb');
await fs.writeFile(updated,source);
const send=async mode=>updateProjectGlb(before,before.revision,updated,await scratch(),undefined,undefined,mode);
const {summary,token}=await send('preview');
assert.ok(summary.some(s=>s.tiled&&s.material===name&&!s.missed&&s.matched>0));
assert.equal(read(id).revision,before.revision);
await send(token);
const after=read(id);
assert.deepEqual(coordinates(await fs.readFile(after.source.reviewSource)),original);
assert.deepEqual(after.paint.textureLayout[name],layout);
assert.deepEqual(after.paint.layers,before.paint.layers);
travel(id,after.revision,'undo');
assert.equal(read(id).source.reviewSource,before.source.reviewSource);
console.log('M-01 UDIM 1001/1002',summary);

// An unwrapped UDIM mesh may come back without TEXCOORD_0 after edits in
// another DCC. Both intact and reordered triangle corners must retain tile UVs.
for(const mode of ['intact','rotate','weld','move']){
  const file=unpack(source),out=writer(file.doc,file.bin);
  for(const m of file.doc.meshes)for(const p of m.primitives){
    if(file.doc.materials[p.material].name!==name)continue;
    delete p.attributes.TEXCOORD_0;
    if(mode==='rotate'){
      const indices=rows(file,p.indices,'SCALAR',true);
      p.indices=out.attribute(indices.map((_,i)=>indices[i%3===2?i-2:i+1]),'SCALAR',5125);
    }
  }
  const p=file.doc.meshes[file.doc.nodes[2].mesh].primitives[0];
  const xyz=rows(file,p.attributes.POSITION,'VEC3');
  if(mode==='weld'){
    // Same 3D corner, separate original texture coordinates.
    assert.deepEqual(xyz[72],xyz[5]);
    assert.notDeepEqual(original[0][72],original[0][5]);
    const indices=rows(file,p.indices,'SCALAR',true);
    p.indices=out.attribute(indices.map(i=>i===72?5:i),'SCALAR',5125);
  }
  if(mode==='move')p.attributes.POSITION=out.attribute(xyz.flatMap(([x,y,z])=>[x+2,y,z]),'VEC3',5126);
  await fs.writeFile(updated,out.finish());
  const current=read(id);
  const upload=async mode=>updateProjectGlb(current,current.revision,updated,await scratch(),undefined,undefined,mode);
  await assert.rejects(upload(),/UV 已改变/);
  if(mode==='weld'||mode==='move'){
    await assert.rejects(upload('preview'),mode==='weld'?/合并了 UDIM 接缝/:/UDIM 面无法唯一匹配/);
    assert.deepEqual(read(id),current);
    continue;
  }
  const preview=await upload('preview');
  assert.deepEqual(read(id),current);
  assert.ok(preview.summary.some(s=>s.tiled&&s.material===name&&!s.missed&&s.matched>0));
  await upload(preview.token);
  const result=read(id);
  assert.deepEqual(coordinates(await fs.readFile(result.source.reviewSource)),original);
  assert.deepEqual(result.paint.textureLayout[name],layout);
  assert.deepEqual(result.paint.layers,current.paint.layers);
  travel(id,result.revision,'undo');
  assert.equal(read(id).source.reviewSource,current.source.reviewSource);
}

// UDIM 2000 is outside the L-shaped atlas even when every corner of
// a crossing triangle lands on a valid tile.
for(const [edge,triangle] of [
  ['1999',[[8.75,-98.75],[9,-99],[8.25,-98.875]]],
  ['touch',[[8.5,-98.5],[9.5,-97.5],[8.05,-97.6]]],
  ['cross',[[8.75,-98.75],[9.75,-97.75],[8.05,-97.6]]]
]){
  const file=unpack(tiled),out=writer(file.doc,file.bin),p=file.doc.meshes[file.doc.nodes[2].mesh].primitives[0];
  const uv=rows(file,p.attributes.TEXCOORD_0,'VEC2'),index=rows(file,p.indices,'SCALAR',true);
  triangle.forEach((xy,k)=>uv[index[k]]=xy);
  p.attributes.TEXCOORD_0=out.attribute(uv.flat(),'VEC2',5126);
  await fs.writeFile(input,out.finish());
  await fs.writeFile(updated,source);
  const project=await importModelProject(input,await scratch(),'glb',{name:'M-01 '+edge,preserveTextures:true});
  const current=commit(project.id,project.revision,d=>{
    d.paint.textureLayout={[name]:{size:1024,tiles:[...layout.tiles,{number:1999,color:'#8070ff'}]}};
    return d;
  },'设置 UDIM 边界');
  const preview=updateProjectGlb(current,current.revision,updated,await scratch(),undefined,undefined,'preview');
  if(edge==='cross')await assert.rejects(preview,/Porcelain.*原模型 Dorsal 图元 #0.*三角面 #0.*UDIM 1001–1999/);
  else assert.ok((await preview).summary.some(s=>s.tiled&&s.material===name&&!s.missed));
  assert.deepEqual(read(project.id),current);
}
