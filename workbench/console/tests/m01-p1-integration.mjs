// Use a local M-01 copy, no edits to the source project or its GLB.
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {unpack,writer,rows,loadPart} from '../mesh-glb.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {motionSources,retargetClip} from '../public/motion-retarget.mjs';
import {applyPose} from '../public/animation-edit.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import * as T from 'three';

await using tmp=await createTestRun('m01-p1-');
const id=process.argv[2]??'de204ee8-87b3-455e-a1f0-06c269d09156';
assert.match(id,/^[a-zA-Z0-9_-]+$/);
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read}=await import('../store.mjs');
const {paintToolsExecutable}=await import('../paint-tools.mjs');
const {importModelProject}=await import('../model-registration.mjs');
const {openDocumentPhoto,imageExportInput,meshMapOperation,runPaintCommands}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
await fs.cp('data/projects/'+id,path.join(tmp.path,'projects',id),{recursive:true});
const original=read(id),material=original.source.material;
const bytes=await fs.readFile(original.source.reviewSource);
const file=unpack(bytes),layout=readUVLayout(file,material).layout;
const node=layout[0].node;
const shell={type:'solidify',node,mm:0.5,rim:true,direction:'in'};
const a=await evaluateMesh(bytes,{operation:shell});
const b=await evaluateMesh(a.bytes,{operation:{...shell,mm:1},index:0});
assert.equal(meshHistory(b.bytes).length,1);
assert.equal(loadPart(unpack(b.bytes),node).faces.size,2*loadPart(file,node).faces.size);
console.log('M-01 solidify',layout[0].name);
const copy=await evaluateMesh(bytes,{operation:{type:'uvCopy',material,set:1}});
const target=readUVLayout(unpack(copy.bytes),material,1).layout;
const [u,v]=target[0].vertices[0];
const move=await evaluateMesh(copy.bytes,{operation:{type:'uvEdit',set:1,material,
  changes:[{node,primitive:target[0].primitive,points:[[0,u+.00001,v]]}]}});
assert.deepEqual(readUVLayout(unpack(move.bytes),material).layout,layout);
const pins=[0,1,2,3];
const result=await evaluateMesh(move.bytes,{operation:{type:'uvRelax',set:1,material,pins,selected:[]}});
const relax=readUVLayout(unpack(result.bytes),material,1).layout;
const prev=readUVLayout(unpack(move.bytes),material,1).layout;
for(const i of pins)assert.deepEqual(relax[0].vertices[i],prev[0].vertices[i]);
assert.notDeepEqual(relax,prev);
assert.deepEqual(readUVLayout(unpack(result.bytes),material).layout,layout);
console.log('M-01 UV sets and pins',layout.length);
const dual=unpack(result.bytes),model=writer(dual.doc,dual.bin);
const surface=dual.doc.materials.find(m=>m.name===material);
async function texture(background){
  const data=await sharp({create:{width:8,height:8,channels:3,background}}).png().toBuffer();
  const source=(dual.doc.images??=[]).push({bufferView:model.append(data),mimeType:'image/png'})-1;
  return (dual.doc.textures??=[]).push({source})-1;
}
(surface.pbrMetallicRoughness??={}).baseColorTexture={index:await texture('#ffaa55')};
surface.occlusionTexture={index:await texture('#888888'),texCoord:1};
const input=path.join(tmp.path,'dual.glb'),cfg=path.join(tmp.path,'export.json'),exported=path.join(tmp.path,'dual-out.glb');
await fs.writeFile(input,model.finish());
const created=await importModelProject(input,await fs.mkdtemp(tmp.path+'/dual-'),'glb',{name:'dual',preserveTextures:true});
const imported=read(created.id),srcFile=imported.source.reviewSource;
const hash=createHash('sha256').update(await fs.readFile(srcFile)).digest('hex');
await fs.writeFile(cfg,JSON.stringify({model:{file:srcFile,sha256:hash,uvSha256:''},revision:imported.revision,
  out:exported,textureSize:512,assetFiles:{assetRoot:tmp.path,assets:{}}}));
execFileSync(paintToolsExecutable(),['model-glb',cfg]);
const roundtrip=unpack(await fs.readFile(exported)),mat=roundtrip.doc.materials.find(m=>m.name===material);
assert.equal(mat.occlusionTexture.texCoord,1);
assert.equal(mat.pbrMetallicRoughness.baseColorTexture.texCoord??0,0);
assert.deepEqual(readUVLayout(roundtrip,material,1).layout,relax);
assert.deepEqual(readUVLayout(roundtrip,material).layout,layout);
console.log('M-01 imported/exported GLB with separate base and AO UVs');
const high=path.join(tmp.path,'high.glb'),cage=path.join(tmp.path,'cage.glb');
const hi=unpack(bytes);
for(const n of hi.doc.nodes)if(n.name)n.name+='_high';
await fs.writeFile(high,writer(hi.doc,hi.bin).finish());
const cover=unpack(bytes),out=writer(cover.doc,cover.bin);
for(const m of cover.doc.meshes)for(const {attributes:t} of m.primitives){
  const normals=rows(cover,t.NORMAL,'VEC3');
  t.POSITION=out.attribute(rows(cover,t.POSITION,'VEC3').flatMap((p,i)=>p.map((v,j)=>v+.002*normals[i][j])),'VEC3',5126);
}
await fs.writeFile(cage,out.finish());
const baked=await meshMapOperation(original,{revision:original.revision,resolution:512,front:.005,rear:.005,createLayer:false},
  'mesh-normal',AbortSignal.timeout(120000),high,{pairNames:true,cage});
assert.ok(baked.coverage.hits>0);assert.equal(baked.coverage.hits,baked.coverage.valid);console.log('M-01 named baking with cage',baked.coverage);
// M-01 has no humanoid rig. Map a temporary pair of differently named and
// oriented source joints to the actual front shoulder objects on the copy.
const source=new T.Group(),walk=new T.AnimationClip('Walk',1,[]);
const clip={start:1,end:25,fps:24,bones:[],tracks:[]},mapping=new Map();
for(const [i,side] of ['LF','RF'].entries()){
  const part=layout.find(p=>p.name===side+'_Shoulder');
  const joint=new T.Bone(),child=new T.Bone();
  joint.name='Strut'+i;source.add(joint);joint.add(child);child.position.x=1;
  const s=i===0?.5:-.5,c=Math.sqrt(.75);
  walk.tracks.push(new T.QuaternionKeyframeTrack(joint.name+'.quaternion',[0,.25,.5,.75,1],
    [0,0,0,1,s,0,0,c,0,0,0,1,-s,0,0,c,0,0,0,1]));
  clip.bones.push({id:side,name:'Arm '+side,object:part.name,head:[0,0,0],tail:[0,1,0],weight:1});
  mapping.set(side,joint.name);
}
const {added,patch}=retargetClip(clip,1,motionSources(walk,source),1,1,mapping);
const preview=applyPose(clip,7,{joints:Object.fromEntries(added.map(t=>[t.target,{fk:t.keys[6].values}]))});
assert.equal(clip.tracks.length,0);
const angles=(c,frame)=>sampleAnimation(c,frame).filter(p=>p.kind==='bone').map(p=>Math.round(p.values[4]));
assert.deepEqual(angles(preview,7),[60,-60]);
console.log('M-01 temporary shoulder rig preview',angles(preview,7));
const documentId='precision',gradient={kind:'linear',start:[0,0],end:[1,0],colors:['#000000','#ffffff'],alpha:[1,1]};
const operations=[{action:'create',patch:{width:8192,height:8192,bitDepth:16,colorSpace:'linear'}},
  {action:'addLayer',kind:'gradient',layerId:'ramp',patch:{gradient}},
  {action:'addLayer',kind:'pixel',layerId:'ink',index:1},
  {action:'stroke',layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.25,.25,.75,.75],color:'#ff0000',opacity:1,erase:false}}];
await runPaintCommands(read(id),{revision:baked.revision,operations:[{op:'animation',clip:{...clip,...patch}},...operations.map(op=>({...op,op:'image',documentId}))]});
const reopened=read(id);
assert.deepEqual(angles(reopened.paint.animation,7),[60,-60]);
assert.deepEqual(angles(reopened.paint.animation,19),[-60,60]);
assert.equal(reopened.paint.imageDocuments[documentId].layers.length,2);
const config=await imageExportInput(reopened,{documentId,revision:reopened.revision},{});
const outputFile=path.join(tmp.path,'gradient.png');
try{await livePaint(config,{outputFile,signal:AbortSignal.timeout(180000)});}finally{stopLivePaint();}
const image=sharp(outputFile),meta=await image.metadata();
assert.deepEqual([meta.width,meta.height,meta.depth],[8192,8192,'ushort']);
const strip=await image.clone().extract({top:0,left:0,width:8192,height:1}).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
const samples=new Uint16Array(strip.buffer,strip.byteOffset,strip.length/2).filter((_,i)=>i%4===0);
assert.equal(new Set(samples).size,8192);
const center=await image.clone().extract({top:4096,left:4096,width:1,height:1}).raw().toBuffer();
assert.deepEqual([...center],[255,0,0,255]);
console.log('M-01 gradient and paint',meta.width,meta.height,meta.depth,new Set(samples).size);
const thin=image.clone().extract({top:0,left:0,width:8192,height:8}).toColourspace('rgb16');
const png=await thin.png().toBuffer();
const opened=await openDocumentPhoto(reopened,{revision:reopened.revision,name:'gradient.png',data:png.toString('base64'),
  inputFormat:'png',openWorkingSpace:'linear'});
const again=read(id);
assert.equal(again.paint.imageDocuments[opened.documentId].bitDepth,16);
const next=await imageExportInput(again,{documentId:opened.documentId,revision:again.revision},{});
const second=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(next)});
const line=await sharp(second).extract({top:0,left:0,width:8192,height:1}).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
assert.ok(line.equals(strip),'16-bit samples changed on PNG input');
console.log('M-01 16-bit PNG reimport matched every sample');
