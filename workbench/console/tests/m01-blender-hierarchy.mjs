// A four-level static hierarchy with named empties and a mesh parent.
// ARACHNE_BLENDER=/path/to/blender node tests/m01-blender-hierarchy.mjs
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inflateSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-blender-tree-');
const sample=await openM01Fixture(tmp.path);
const {read,travel,commit}=await import('../store.mjs');
const {editPaint}=await import('../paint.mjs');
const {importModelProject,updateProjectGlb}=await import('../model-registration.mjs');
const {doc,bin}=unpack(await fs.readFile(sample.source.reviewSource));
const group=doc.nodes.length,root=group+1;
doc.nodes[1].children=[3,2]; // Spine > Service, Dorsal
doc.nodes.push({name:'Assembly',children:[1,0],scale:[1,.5,2]});
doc.nodes.push({name:'Robot',translation:[.125,-.25,0],children:[group,4]});
doc.scenes[0].nodes=[root,...doc.scenes[0].nodes.filter(i=>i>4)];
const file=path.join(tmp.path,'edit.glb'),scratch=()=>fs.mkdtemp(path.join(tmp.path,'stage-'));
await fs.writeFile(file,writer(doc,bin).finish());
const {id}=await importModelProject(file,await scratch(),'glb',{name:'M-01 static rig',material:doc.materials.findIndex(m=>m.name==='Porcelain'),preserveTextures:true});
const initial=read(id);
const painted=editPaint(initial,{revision:initial.revision,operations:[{op:'add',kind:'fill',patch:{name:'Lid'}}]});
const sha=d=>d.source.files[d.source.reviewSource];
const before=commit(id,painted.revision,d=>{
  d.paint.objectNames={Dorsal:'上盖',Spine:'支架'};
  d.paint.layers.at(-1).geometryMask={enabled:true,exclude:false,objects:[2]};
  d.paint.sceneCollections={collections:[],members:{},transformLocks:{[sha(d)+':2']:7}};
  return d;
},'命名子物体');
const original=unpack(await fs.readFile(before.source.reviewSource));
const send=async mode=>updateProjectGlb(before,before.revision,file,await scratch(),undefined,undefined,mode);
const dir=process.env.ARACHNE_ROUNDTRIP_EVIDENCE||tmp.path;
const dst=path.join(dir,'hierarchy');
if(!process.argv.includes('--reuse')){
  await promisify(execFile)(process.env.ARACHNE_BLENDER||'blender',
    ['-b','-t','2','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',`
import bpy,sys
bpy.ops.wm.read_factory_settings(use_empty=True)
assert 'FINISHED' in bpy.ops.import_scene.gltf(filepath=sys.argv[-2])
target=sys.argv[-1]
def save(tag):
    assert 'FINISHED' in bpy.ops.export_scene.gltf(filepath=target+'-'+tag+'.glb')
save('same')
obj=bpy.data.objects['Dorsal']
obj.data.uv_layers.active.data[0].uv.x+=.00001
obj.data.update()
save('uv')
obj.parent=bpy.data.objects['Assembly']
save('parent')
obj.parent=bpy.data.objects['Spine']
bpy.data.objects['Robot'].location.x+=.000001
save('shift')
`,'--',before.source.reviewSource,dst]);
}
const load=tag=>fs.readFile(dst+'-'+tag+'.glb');
const incoming=await load('uv');
const edited=unpack(incoming);
const byName=(d,name)=>d.nodes.find(n=>n.name===name);
assert.notDeepEqual(edited.doc.nodes.map(n=>n.name),doc.nodes.map(n=>n.name));
assert.notDeepEqual(byName(edited.doc,'Spine').children.map(i=>edited.doc.nodes[i].name),['Service','Dorsal']);
const rejects={
  parent:/Dorsal.*Assembly.*恢复原父级.*Spine/,
  shift:/Robot.*变换已变化/,
  duplicate:/重名/,
  detached:/不能自动恢复|物体层级|物体 #/,
  shared:/共用网格/,
  swapped:/恢复原网格/,
  animation:/不能自动恢复/,
  rounding:/Robot.*变换已变化/,
  childRounding:/Dorsal.*变换已变化.*Z/,
  childWrongWay:/Dorsal.*变换已变化.*Z/,
  scale:/Assembly.*旋转或缩放/,
};
for(const [tag,reason] of Object.entries(rejects)){
  const f=unpack(incoming),d=f.doc;
  let raw;
  switch(tag){
    case 'parent':case 'shift':raw=await load(tag);break;
    case 'duplicate':byName(d,'Dorsal').name='Service';break;
    case 'shared':byName(d,'Dorsal').mesh=byName(d,'Service').mesh;break;
    case 'swapped':{
      const x=byName(d,'Dorsal'),y=byName(d,'Service');
      [x.mesh,y.mesh]=[y.mesh,x.mesh];
      break;
    }
    case 'animation':d.animations=[];break;
    case 'detached':d.scenes[0].nodes.pop();break;
    case 'childRounding':byName(d,'Dorsal').translation[2]-=2**-30;break;
    case 'childWrongWay':byName(d,'Dorsal').translation[2]=doc.nodes[2].translation[2]+2**-31;break;
    case 'scale':byName(d,'Assembly').scale[1]+=2**-23;break;
    case 'rounding':byName(d,'Robot').translation[1]+=Number.EPSILON;break;
  }
  await fs.writeFile(file,raw||writer(d,f.bin).finish());
  await assert.rejects(send('preview'),reason);
  assert.deepEqual(read(id),before);
}
await fs.writeFile(file,await load('same'));
const same=await send('preview');
assert.ok(same.restoredOrder&&!same.orderChanges);
assert.deepEqual(read(id),before);
await fs.writeFile(file,incoming);
await assert.rejects(send(),/物体顺序已改变|物体层级/);
const preview=await send('preview');
assert.deepEqual(preview.orderChanges,{2:{object:'Dorsal',kind:'uv'}});
assert.ok(preview.summary.every(r=>r.matched>0&&!r.missed&&!r.removed));
await send(preview.token);
const saved=read(id),updated=unpack(await fs.readFile(saved.source.reviewSource));
assert.deepEqual(updated.doc.nodes,original.doc.nodes);
assert.deepEqual(updated.doc.scenes[0].nodes,original.doc.scenes[0].nodes);
assert.ok(updated.bin.equals(edited.bin));
for(const n of updated.doc.nodes){
  if(n.mesh===undefined)continue;
  const m=byName(edited.doc,n.name);
  assert.deepEqual(updated.doc.meshes[n.mesh],edited.doc.meshes[m.mesh]);
}
assert.deepEqual(saved.paint.objectNames,before.paint.objectNames);
assert.deepEqual(saved.paint.layers,before.paint.layers);
assert.deepEqual(saved.paint.sceneCollections.transformLocks,{[sha(saved)+':2']:7});
const transfer=saved.paint.uvTransfers.at(-1);
const [from,to]=[transfer.from,transfer.to].map(b=>inflateSync(Buffer.from(b,'base64')));
let edits=0;
for(let i=0;i<from.length;i+=8)if(from.readFloatLE(i)!==to.readFloatLE(i))edits++;
assert.equal(edits,1);
const reopened=await reopenTransfer(saved,tmp.path);
assert.ok(sha(reopened)===sha(saved));
travel(id,saved.revision,'undo');
assert.deepEqual(read(id).source,before.source);
assert.deepEqual(read(id).paint.layers,before.paint.layers);
assert.deepEqual(read(id).paint.sceneCollections,before.paint.sceneCollections);
console.log('PASS M-01 hierarchy',updated.doc.nodes.length,'nodes,',Object.keys(rejects).length,'negative cases, UV, locks, masks, reopen and undo');
