import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {unpack,writer} from '../mesh-glb.mjs';
await using tmp=await createTestRun('m01links-');
const id=process.argv[2]??'de204ee8-87b3-455e-a1f0-06c269d09156';
assert.match(id,/^[a-zA-Z0-9_-]+$/);
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
await fs.cp('data/projects/'+id,path.join(tmp.path,'projects',id),{recursive:true});
const d=read(id);
const {projectLinks}=await import('../project-links.mjs');
const {savePaintCopy,runPaintCommands}=await import('../paint.mjs');
let target=await savePaintCopy(d,{revision:d.revision,name:'测试'});
const link=async request=>{
 const start=performance.now();
 const next=await projectLinks(target,{revision:target.revision,source:id,sourceRevision:read(id).revision,...request});
 console.log(request.action,request.kind,performance.now()-start,next.paint?.assetLinks?.length);
 target=read(next.id);
};
await link({action:'link',kind:'collection',key:'head'});
const mesh=()=>unpack(requireFile).doc;
let requireFile=await fs.readFile(target.source.reviewSource);

assert.ok(mesh().nodes.length>80);
const length=requireFile.length;
const ref=target.paint.assetLinks[0];
for(let i=0;i<3;i++)await link({action:'refresh',id:ref.id});
requireFile=await fs.readFile(target.source.reviewSource);
assert.equal(length,requireFile.length);
await link({action:'link',kind:'material',key:'Signal',target:'Alloy'});
const mat=target.paint.assetLinks.at(-1);
const src=unpack(await fs.readFile(d.source.reviewSource));
const last=src.doc.nodes.find(n=>n.name==='Marker_R');
last.translation[0]=.22;
const dir=await fs.mkdtemp(path.join(tmp.path,'test-'));
const file=path.join(dir,'edit.glb');
await fs.writeFile(file,writer(src.doc,src.bin).finish());
await updateProjectGlb(read(id),d.revision,file,dir);
await link({action:'refresh',id:ref.id});
requireFile=await fs.readFile(target.source.reviewSource);
assert.ok(Math.abs(mesh().nodes.at(-1).matrix[12]-.22)<.0001);

const update=async(doc,value)=>runPaintCommands(doc,{revision:doc.revision,operations:[{op:'textureSet',name:'Signal',edit:{op:'base',patch:{roughness:value}}}]});
for(let i=0;i<5;i++){
 await update(read(id),.23+i*.1);
 await link({action:'refresh',id:mat.id});
 assert.equal(target.paint.textureSets.Alloy.base.roughness,read(id).paint.textureSets.Signal.base.roughness);
}
await assert.rejects(projectLinks(target,{action:'refresh',id:mat.id,sourceRevision:0,revision:target.revision}),/修订/);
await link({action:'detach',id:mat.id});
travel(target.id,target.revision,'undo');
target=read(target.id);
assert.equal(target.paint.assetLinks.length,2);
await link({action:'link',kind:'model'});
