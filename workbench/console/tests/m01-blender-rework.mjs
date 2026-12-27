// Optional integration with an installed Blender, e.g.
// ARACHNE_BLENDER=/path/to/blender node tests/m01-blender-rework.mjs
// Or pass an M-01 GLB from a default Blender import/export as argv[2].
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inflateSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {transferReport} from '../public/model-transfer-report.mjs';

await using tmp=await createTestRun('m01-blender-rework-');
const before=await openM01Fixture(tmp.path);
const {read,travel,commit}=await import('../store.mjs');
const {updateProjectGlb,importModelProject}=await import('../model-registration.mjs');
const original=await fs.readFile(before.source.reviewSource),old=unpack(original).doc;
const edited=process.argv[2]||path.join(tmp.path,'blender.glb');
const moved=process.argv[2]?process.argv[3]:edited+'-moved.glb';
const mapped=process.argv[2]?process.argv[4]:edited+'-uv.glb';
const slots=process.argv[2]?process.argv[5]:edited+'-slots.glb';
const parent=process.argv[2]?process.argv[6]:edited+'-parent.glb';
const child=process.argv[2]?process.argv[7]:edited+'-child.glb';
const rigged=process.argv[2]?process.argv[8]:edited+'-rig.glb';
if(!process.argv[2]){
  await promisify(execFile)(process.env.ARACHNE_BLENDER||'blender',
    ['-b','-t','2','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',`
import bpy,sys
bpy.ops.wm.read_factory_settings(use_empty=True)
assert 'FINISHED' in bpy.ops.import_scene.gltf(filepath=sys.argv[-2])
target=sys.argv[-1]
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target)
mesh=bpy.data.objects['Dorsal'].data
old=mesh.vertices[0].co.x
mesh.vertices[0].co.x+=.00001
mesh.update()
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-moved.glb')
mesh.vertices[0].co.x=old
saved_u=mesh.uv_layers.active.data[0].uv.x
mesh.uv_layers.active.data[0].uv.x+=.00001
mesh.update()
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-uv.glb')
mesh.uv_layers.active.data[0].uv.x=saved_u
mesh.update()
service=bpy.data.objects['Service']
old_x=service.data.vertices[0].co.x
service.data.vertices[0].co.x+=.00001
service.data.update()
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-rig.glb')
service.data.vertices[0].co.x=old_x
service.data.update()
bpy.context.view_layer.objects.active=service
service.active_material_index=0
assert 'FINISHED' in bpy.ops.object.material_slot_move(direction='DOWN')
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-slots.glb')
assert 'FINISHED' in bpy.ops.object.material_slot_move(direction='UP')
root=bpy.data.objects.new('RigRoot',None)
bpy.context.scene.collection.objects.link(root)
bpy.data.objects['Dorsal'].parent=root
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-parent.glb')
bpy.data.objects['Dorsal'].parent=service
bpy.data.objects.remove(root,do_unlink=True)
assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-child.glb')
`,'--',before.source.reviewSource,edited]);
}
const bytes=await fs.readFile(edited),incoming=unpack(bytes);
const file=path.join(tmp.path,'update.glb');
const report={generator:incoming.doc.asset.generator,
  moved:old.nodes.filter((n,i)=>n.name!==incoming.doc.nodes[i].name).length,rejected:{}};
assert.ok(report.moved,'Expected a Blender export with reordered roots');
const send=async (mode,d=before)=>updateProjectGlb(d,d.revision,file,await fs.mkdtemp(path.join(tmp.path,'glb-')),undefined,undefined,mode);
await fs.writeFile(file,bytes);
await assert.rejects(send(),/物体顺序已改变|物体层级、网格或材质槽已改变/);
const preview=await send('preview');
assert.equal(preview.restoredOrder,true);
assert.match(transferReport(preview.summary,{},preview.restoredOrder),/Blender.*原工程顺序/);
assert.equal(preview.summary.length,old.materials.length);
for(const row of preview.summary){
  assert.ok(row.matched>0);
  assert.equal(row.missed+row.removed,0);
}
report.matched=preview.summary.reduce((sum,row)=>sum+row.matched,0);
assert.deepEqual(read(before.id),before);

// A name alone never authorizes rebinding. Also check primitive 1 so that
// validating just the leading material of each mesh cannot pass this test.
const invalid={
  unmarked:d=>delete d.asset.generator,
  missingName:d=>delete d.nodes[0].name,
  duplicateObject:d=>d.nodes[0].name=d.nodes[1].name,
  duplicateMesh:d=>d.meshes[0].name=d.meshes[1].name,
  duplicateMaterial:d=>d.materials[0].name=d.materials[1].name,
  scale:d=>d.nodes[0].scale=[1.001,1,1],
  rotate:d=>d.nodes[0].rotation=[0,0,1,0],
  shared:d=>d.nodes[0].mesh=d.nodes[1].mesh,
  material:d=>{
    const p=d.meshes.find(m=>m.primitives.length>1).primitives[1];
    p.material=(p.material+1)%d.materials.length;
  },
  // The first two Service slots both have 300 triangles, but exchanging
  // only their materials changes the actual surface binding.
  reassigned:d=>{
    const {primitives:[a,b]}=d.meshes[d.nodes.find(n=>n.name==='Service').mesh];
    assert.equal(d.accessors[a.indices].count,d.accessors[b.indices].count);
    [a.material,b.material]=[b.material,a.material];
  },
  animations:d=>d.animations=[],
};
function variant(which){
  const f=unpack(which==='slotsOnly'?original:bytes),out=writer(f.doc,f.bin);
  if(which==='slotsOnly'||which==='slotsAndEdit'){
    f.doc.asset.generator=incoming.doc.asset.generator;
    const parts=f.doc.meshes[f.doc.nodes.find(n=>n.name==='Service').mesh].primitives;
    [parts[0],parts[1]]=[parts[1],parts[0]];
  }
  const index=f.doc.nodes.find(n=>n.name==='Dorsal').mesh;
  let attrs=f.doc.meshes[index].primitives[0].attributes;
  function edit(key,map){
    const type=f.doc.accessors[attrs[key]].type;
    const data=rows(f,attrs[key],type);
    attrs[key]=out.attribute(data.flatMap(map),type,5126);
  }
  if(which==='slotsAndEdit'){
    attrs=f.doc.meshes[f.doc.nodes.find(n=>n.name==='Service').mesh].primitives[1].attributes;
    edit('POSITION',([x,y,z])=>[x+.00001,y,z]);
  }
  if(invalid[which])invalid[which](f.doc);
  if(['collapsed','both','manyPositions'].includes(which)){
    edit('POSITION',([x,y,z])=>which==='collapsed'?[0,0,0]:[x+.0001,y,z]);
  }
  if(['collapsedUV','both','manyUv','mixed'].includes(which)){
    edit('TEXCOORD_0',([u,v])=>which==='collapsedUV'?[0,0]:[u*.99999,v*.99999]);
  }
  if(which==='allMoved'){
    for(const mesh of f.doc.meshes)for(const part of mesh.primitives){
      attrs=part.attributes;
      edit('POSITION',([x,y,z])=>[x+.000001,y,z]);
    }
  }
  if(which==='mixed'){
    const other=f.doc.nodes.find(n=>n.name==='Service').mesh;
    attrs=f.doc.meshes[other].primitives.find(p=>f.doc.materials[p.material].name==='Porcelain').attributes;
    edit('POSITION',([x,y,z])=>[x+.0001,y,z]);
  }
  return out.finish();
}
for(const which of [...Object.keys(invalid),'slotsAndEdit','collapsed','collapsedUV','both']){
  await fs.writeFile(file,variant(which));
  await assert.rejects(send('preview'),err=>{
    report.rejected[which]=err.message;
    if(which==='slotsAndEdit'||which==='reassigned')return /Service.*图元.*材质和网格对应关系变化/.test(err.message);
    if(which==='both')return /Dorsal.*位置和 UV 同时变化/.test(err.message);
    if(which==='collapsed')return /Dorsal.*三角面塌陷/.test(err.message);
    if(which==='collapsedUV')return /Dorsal.*UV 已退化/.test(err.message);
    return /不能自动恢复|缺少名称|共用网格|变换已变化|重名|物体 #|网格或材质槽/.test(err.message);
  });
  assert.deepEqual(read(before.id),before);
}
for(const [name,input] of [['RigRoot',parent],['Service',child]]){
  if(!input)continue;
  await fs.writeFile(file,await fs.readFile(input));
  for(const mode of [undefined,'preview']){
    await assert.rejects(send(mode),err=>{
      report.rejected['parent'+name]=err.message;
      return err.message.includes('Dorsal')&&err.message.includes(name)&&err.message.includes('恢复为根物体');
    });
  }
  assert.deepEqual(read(before.id),before);
}
if(rigged){
  const {runPaintCommands,verifyPaint}=await import('../paint.mjs');
  const {forkProject}=await import('../store.mjs');
  const data=await fs.readFile(rigged);
  const clip={start:1,end:4,fps:24,tracks:[],
    bones:[{id:'B',name:'Hatch',object:'Service',head:[0,0,0],tail:[1,0,0],weight:0,weights:{0:.5,216:.7}}],
    shapes:[{id:'S',name:'Open',object:'Service',deltas:{0:[.1,0,0],216:[0,.1,0]}}]};
  const animate=d=>runPaintCommands(d,{revision:d.revision,operations:[{op:'animation',clip}]});
  const rig=await animate(await forkProject(before.id,before,'M-01 rig',{copyPaintAssets:true}));
  await fs.writeFile(file,data);
  const check=await send('preview',rig);
  assert.equal(check.remappedObjects,1);
  assert.equal(check.orderChanges[3].kind,'positions');
  const result=await send(check.token,rig);
  await verifyPaint(result);
  const {doc}=unpack(await fs.readFile(result.source.reviewSource));
  const layer=doc.meshes[doc.nodes[3].mesh].primitives[0];
  const offset=doc.accessors[layer.attributes.POSITION].count;
  assert.ok(offset>216,'Expected Blender shading splits on Service');
  assert.deepEqual(result.paint.animation.bones[0].weights,{0:.5,[offset]:.7});
  assert.deepEqual(result.paint.animation.shapes[0].deltas,{0:[.1,0,0],[offset]:[0,.1,0]});
  report.rig={start:216,offset};
  travel(result.id,result.revision,'undo');
  assert.deepEqual(read(result.id).paint,rig.paint);
  // The last face corner and the moved corner share UVs but occupy
  // different positions. A matching order alone cannot identify this edit.
  function overlap(bytes){
    const m=unpack(bytes),out=writer(m.doc,m.bin);
    const part=m.doc.meshes[m.doc.nodes.find(n=>n.name==='Service').mesh].primitives[0];
    const uv=rows(m,part.attributes.TEXCOORD_0,'VEC2'),indices=rows(m,part.indices,'SCALAR',true);
    uv[indices.at(-1)]=uv[indices[0]];
    part.attributes.TEXCOORD_0=out.attribute(uv.flat(),'VEC2',5126);
    return out.finish();
  }
  await fs.writeFile(file,overlap(original));
  const base=await importModelProject(file,await fs.mkdtemp(path.join(tmp.path,'uv-')),'glb',{name:'M-01 stacked UV'});
  const stacked=await animate(base);
  await fs.writeFile(file,overlap(data));
  await assert.rejects(send('preview',stacked),/Service.*共用 UV/);
  assert.deepEqual(read(stacked.id),stacked);
}
// The receipt is bounded even when every object changed. It must still
// report how many objects changed and check all the painted faces.
await fs.writeFile(file,variant('allMoved'));
const many=await send('preview');
assert.equal(many.orderChangeTotal,old.nodes.length);
assert.equal(Object.keys(many.orderChanges).length,8);
assert.ok(many.summary.every(s=>!s.missed&&!s.removed));
assert.match(transferReport(many.summary,{},true,many.orderChanges,many.orderChangeTotal),/改动 80 个物体[\s\S]*另有 72 个物体/);
assert.deepEqual(read(before.id),before);
// A different, otherwise safe model selected between preview and apply
// must never reuse an old confirmation.
const stale=unpack(bytes);
stale.doc.scenes[0].name='different';
await fs.writeFile(file,writer(stale.doc,stale.bin).finish());
await assert.rejects(send(preview.token),/迁移预览已变化/);
assert.deepEqual(read(before.id),before);
await fs.writeFile(file,bytes);
await send(preview.token);
const saved=read(before.id);
assert.deepEqual(saved.paint.layers,before.paint.layers);
assert.deepEqual(saved.paint.textureSets,before.paint.textureSets);
assert.deepEqual(saved.paint.objectNames,before.paint.objectNames);
const result=await fs.readFile(saved.source.reviewSource),updated=unpack(result);
assert.ok(updated.bin.equals(incoming.bin),'Unexpected modification of geometry, shading or embedded texture data');
assert.deepEqual(updated.doc.nodes,old.nodes);
assert.deepEqual(updated.doc.scenes[0].nodes,old.scenes[0].nodes);
for(const n of updated.doc.nodes){
  const src=incoming.doc.nodes.find(o=>o.name===n.name);
  assert.deepEqual(updated.doc.meshes[n.mesh],incoming.doc.meshes[src.mesh]);
}
assert.ok(bytes.equals(await fs.readFile(edited)));
assert.ok(original.equals(await fs.readFile(before.source.reviewSource)));
travel(before.id,saved.revision,'undo');
assert.deepEqual(read(before.id).source,before.source);
// Keep untouched objects, layers, and other materials byte-for-byte.
// On a UV edit verify the actual transfer includes the changed corners.
report.edits={};
async function check(label,kind,source,tiled=false){
  const current=read(before.id);
  const start=tiled?commit(before.id,current.revision,d=>{
    d.paint.textureLayout={Porcelain:{size:1024,tiles:[{number:1001,color:'#ffffff'},{number:1002,color:'#808080'}]}};
    return d;
  },'检查 UDIM'):current;
  await fs.writeFile(file,source);
  if(label==='slotsOnly')await assert.rejects(send(undefined,start),/材质槽顺序已改变/);
  const {restoredOrder,summary,token,orderChanges}=await send('preview',start);
  assert.ok(restoredOrder);
  const expected=kind==='slots'?{3:{object:'Service',kind}}:{2:{object:'Dorsal',kind}};
  if(label==='mixed')expected[3]={object:'Service',kind:'positions'};
  assert.deepEqual(orderChanges,expected);
  const detail=transferReport(summary,{Dorsal:'陶瓷上盖'},restoredOrder,orderChanges);
  if(kind==='slots')assert.match(detail,/Service.*恢复材质槽顺序/);
  else assert.match(detail,kind==='uv'?/陶瓷上盖.*UV 调整/:/陶瓷上盖.*顶点移动/);
  assert.ok(summary.every(s=>!s.missed&&!s.removed));
  assert.deepEqual(read(before.id),start);
  await send(token,start);
  const updated=read(before.id);
  const model=unpack(await fs.readFile(updated.source.reviewSource));
  const payload=model.bin;
  const incoming=unpack(source).bin;
  assert.ok(payload.subarray(0,incoming.length).equals(incoming));
  assert.deepEqual(updated.paint.layers,start.paint.layers);
  assert.deepEqual(updated.paint.textureSets,start.paint.textureSets);
  assert.deepEqual(updated.paint.textureLayout,start.paint.textureLayout);
  assert.deepEqual(updated.paint.objectNames,start.paint.objectNames);
  if(kind==='slots'){
    const labels=d=>d.meshes[d.nodes[3].mesh].primitives.map(p=>d.materials[p.material].name);
    assert.deepEqual(labels(model.doc),labels(old));
    const raw=unpack(source).doc;
    const parts=raw.meshes[raw.nodes.find(n=>n.name==='Service').mesh].primitives;
    assert.deepEqual(model.doc.meshes[model.doc.nodes[3].mesh].primitives,[parts[1],parts[0],parts[2]]);
  }
  if(tiled){
    const uv=f=>{
      const p=f.doc.meshes[f.doc.nodes[2].mesh].primitives[0];
      const a=rows(f,p.attributes.TEXCOORD_0,'VEC2');
      return rows(f,p.indices,'SCALAR',true).map(i=>a[i]);
    };
    assert.deepEqual(uv(model),uv(unpack(original)));
  }
  let changed=0;
  if(kind==='uv'&&!tiled){
    const layout=updated.paint.uvTransfers.at(-1);
    assert.equal(layout.material,'Porcelain');
    const [from,to]=[layout.from,layout.to].map(b=>inflateSync(Buffer.from(b,'base64')));
    for(let i=0;i<from.length;i+=8)if(from.readFloatLE(i)!==to.readFloatLE(i))changed++;
    assert.ok(changed>0);
    assert.equal(changed,label==='singleUv'?1:900);
  }else assert.deepEqual(updated.paint.uvTransfers,start.paint.uvTransfers);
  if(label==='mixed'){
    const next=await reopenTransfer(updated,tmp.path);
    await fs.writeFile(file,bytes);
    const preview=await send('preview',next);
    assert.ok(preview.summary.every(s=>!s.missed&&!s.removed));
    report.reopenedMaterials=preview.summary.length;
  }
  report.edits[label]={matched:summary.reduce((sum,row)=>sum+row.matched,0),remappedCorners:changed};
  travel(before.id,updated.revision,'undo');
  if(tiled)travel(before.id,read(before.id).revision,'undo');
  assert.deepEqual(read(before.id).source,before.source);
}
if(moved)await check('singlePosition','positions',await fs.readFile(moved));
if(mapped)await check('singleUv','uv',await fs.readFile(mapped));
if(slots)await check('blenderSlots','slots',await fs.readFile(slots));
await check('slotsOnly','slots',variant('slotsOnly'));
await check('manyPositions','positions',variant('manyPositions'));
await check('manyUv','uv',variant('manyUv'));
await check('mixed','uv',variant('mixed'));
await check('tiledPositions','positions',variant('manyPositions'),true);
await check('tiledUv','uv',variant('manyUv'),true);
report.inputBytes=bytes.length;
report.outputBytes=result.length;
report.payloadBytes=updated.bin.length;
if(process.env.ARACHNE_ROUNDTRIP_EVIDENCE){
  const dir=process.env.ARACHNE_ROUNDTRIP_EVIDENCE;
  await fs.writeFile(path.join(dir,'M01-restored.glb'),result);
  await fs.writeFile(path.join(dir,'roundtrip-report.json'),JSON.stringify(report,null,2));
}
console.log(report);
if(process.env.ARACHNE_VERIFY_BROWSER==='1'){
  const {verifyBlenderReorder}=await import('./model-transfer-browser.mjs');
  await verifyBlenderReorder(tmp.path,before.id,moved?await fs.readFile(moved):variant('manyPositions'),
    mapped?await fs.readFile(mapped):variant('manyUv'),variant('both'),variant('slotsOnly'));
}
