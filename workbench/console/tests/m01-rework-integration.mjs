import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
await using tmp=await createTestRun('m01p0-');
const id=process.argv[2]??'de204ee8-87b3-455e-a1f0-06c269d09156';
assert.match(id,/^[a-zA-Z0-9_-]+$/);
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
await fs.cp('data/projects/'+id,path.join(tmp.path,'projects',id),{recursive:true});
const d=read(id);
const bytes=await fs.readFile(d.source.reviewSource);
const file=unpack(bytes),out=writer(file.doc,file.bin);
console.log(d.name,d.revision);
const op={type:'array',node:0,primitive:0,axis:'X',mm:3000,count:2};
const a=await evaluateMesh(bytes,{operation:op});
const b=await evaluateMesh(a.bytes,{operation:{type:'extrude',node:0,primitive:0,mm:0.1,triangles:[0]}});
const c=await evaluateMesh(b.bytes,{operation:{...op,count:3},index:0});
assert.equal(meshHistory(c.bytes)[1].mm,0.1);console.log('array replay ok');
for(const m of file.doc.meshes)for(const p of m.primitives){
 if(file.doc.materials[p.material].name!==d.source.material)continue;
 const a=p.attributes;
 a.TEXCOORD_0=out.attribute(rows(file,a.TEXCOORD_0,'VEC2').flatMap(([u,v])=>[1-u,v]),'VEC2',5126);
}
const input=path.join(tmp.path,'flip.glb');
await fs.writeFile(input,out.finish());
async function send(mode){
 const scratch=await fs.mkdtemp(tmp.path+'/glb-');
 return updateProjectGlb(d,d.revision,input,scratch,undefined,undefined,mode);
}
await assert.rejects(send(),/UV/);
const {summary,token}=await send('preview');
assert.ok(summary.every(row=>row.matched>0&&!row.missed));assert.equal(read(id).revision,d.revision);
await send(token);
const saved=read(id);
assert.deepEqual(saved.paint.layers,d.paint.layers);
assert.ok(saved.paint.uvTransfers.some(x=>x.material===d.source.material&&x.from!==x.to));
console.log('saved transfer:',saved.paint.uvTransfers.length,saved.revision);
travel(id,saved.revision,'undo');
assert.equal(read(id).source.reviewSource,d.source.reviewSource);console.log('undo ok');
