// A GLB update uses Rust deflate, a subsequent editor move uses node:zlib.
// Restoring the same UVs must restore every original material byte as well.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {inflateSync,deflateSync} from 'node:zlib';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';

await using tmp=await createTestRun('m01-uv-roundtrip-');
const original=await openM01Fixture(tmp.path);
const {read,travel,commit}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {preparePaintGeometry}=await import('../project-model.mjs');
const {livePaintInput,verifyPaint,editPaint}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
const file=unpack(await fs.readFile(original.source.reviewSource));
const {material}=original.source,{layout}=readUVLayout(file,material);
const input=path.join(tmp.path,'reduced.glb'),out=writer(file.doc,file.bin);
for(const {primitives} of file.doc.meshes)for(const p of primitives){
  if(file.doc.materials[p.material].name!==material)continue;
  const attrs=p.attributes;
  attrs.TEXCOORD_0=out.attribute(rows(file,attrs.TEXCOORD_0,'VEC2')
    .flatMap(([u,v])=>[u*.6,v*.6]),'VEC2',5126);
}
await fs.writeFile(input,out.finish());
const send=async mode=>updateProjectGlb(original,original.revision,input,
  await fs.mkdtemp(path.join(tmp.path,'update-')),undefined,undefined,mode);
const render=async doc=>{
  const {source,surfaceSources}=await preparePaintGeometry(doc);
  return livePaint({...livePaintInput(doc,{revision:doc.revision,resolution:512,format:'pbr8'}),source,surfaceSources});
};
try{
  const before=await render(original);
  const reduced=await send((await send('preview')).token);
  assert.equal(reduced.paint.uvTransfers.filter(change=>change.material===material).length,1);
  if(process.argv.includes('--8k'))await verifyGutter(reduced);
  const changes=layout.map(({node,primitive,vertices})=>({
    node,primitive,points:vertices.map(([u,v],i)=>[i,u,v])
  }));
  await editProjectMesh(reduced,{revision:reduced.revision,operation:{type:'uvEdit',material,keepPaint:true,changes}});
  const restored=read(original.id);
  await verifyPaint(restored);
  assert.deepEqual(restored.paint.uvTransfers,original.paint.uvTransfers);
  assert.deepEqual(restored.paint.layers,original.paint.layers);
  assert.ok((await render(restored)).equals(before));
  // Recreate older stored records, including compressor differences.
  // The renderer should honor them without rewriting the saved history.
  const old=reduced.paint.uvTransfers.find(r=>r.material===material);
  const pack=bytes=>deflateSync(inflateSync(Buffer.from(bytes,'base64'))).toString('base64');
  const reverted={...old,from:pack(old.to),to:pack(old.from)};
  const legacy=structuredClone(restored);
  legacy.paint.uvTransfers=[old,reverted];
  const t=performance.now(),frame=await render(legacy);
  const ms=Math.round(performance.now()-t);
  let diff=0,max=0;
  assert.equal(frame.length,before.length);
  for(let i=0;i<frame.length;i++)if(frame[i]!==before[i]){
    diff++;max=Math.max(max,Math.abs(frame[i]-before[i]));
  }
  console.log('M-01 legacy UV round trip',{ms,diff,max});
  assert.equal(diff,0);
  assert.equal(legacy.paint.uvTransfers.length,2);
  legacy.paint.uvTransfers=[{...old,to:old.from}];
  assert.ok((await render(legacy)).equals(before));
  // A saved A → B → C chain can use different writers for B.
  const middle=inflateSync(Buffer.from(old.from,'base64'));
  for(let i=0;i<middle.length;i+=4)middle.writeFloatLE(middle.readFloatLE(i)*.35,i);
  const codec=level=>deflateSync(middle,{level}).toString('base64');
  const chain=structuredClone(reduced);
  chain.paint.uvTransfers=[{...old,to:codec(1)},{...structuredClone(old),from:codec(9)}];
  assert.notEqual(chain.paint.uvTransfers[0].to,chain.paint.uvTransfers[1].from);
  const expected=await render(reduced),actual=await render(chain);
  let changed=0;
  assert.equal(actual.length,expected.length);
  for(let i=0;i<actual.length;i++)if(actual[i]!==expected[i])changed++;
  console.log('M-01 legacy chained UV remap',{changed});
  assert.equal(changed,0);
  // The decals added halfway through the rework belong to B, not A.
  const edited=structuredClone(chain);
  edited.paint.uvTransfers[0].layers.find(l=>l.mask).mask=null;
  const sameCodec=structuredClone(edited);
  sameCodec.paint.uvTransfers[1].from=sameCodec.paint.uvTransfers[0].to;
  const editedFrame=await render(edited);
  assert.ok(!editedFrame.equals(expected));
  assert.ok(editedFrame.equals(await render(sameCodec)));
  travel(restored.id,restored.revision,'undo');
  assert.deepEqual(read(original.id).paint,reduced.paint);
  console.log('PASS M-01 GLB → local UV edit: exact round trip, undo, '+before.length+' PBR preview bytes unchanged');
  const imported=asLegacy(read(original.id));
  await editProjectMesh(imported,{revision:imported.revision,operation:{type:'uvEdit',material,keepPaint:true,changes}});
  const resumed=read(original.id);
  assert.deepEqual(resumed.paint.uvTransfers,original.paint.uvTransfers);
  assert.ok((await render(resumed)).equals(before));
  travel(original.id,resumed.revision,'undo');
  assert.deepEqual(read(original.id).paint,imported.paint);
  travel(original.id,read(original.id).revision,'undo');
  await verifyMapOrigins(read(original.id));
}finally{stopMeshWorker();stopLivePaint();}

function asLegacy(doc){
  return commit(doc.id,doc.revision,d=>{
    for(const change of d.paint.uvTransfers)for(const layer of change.layers)delete layer.map_sources;
    return d;
  },'旧版 UV 记录');
}

// One fill, two maps. Metallic was applied before the GLB update and
// roughness after it. Both deliberately reference the same PNG.
async function verifyMapOrigins(reduced){
  const id=reduced.paint.layers[0].id,asset=original.paint.layers.find(l=>l.mask).mask;
  const attach=(doc,maps)=>editPaint(doc,{revision:doc.revision,operations:[
    {op:'update',id,patch:{maps}}
  ]});
  const fresh=attach(reduced,{roughness:asset});
  const withoutMapping=doc=>{
    const d=structuredClone(doc);
    for(const change of d.paint.uvTransfers)change.layers=change.layers.filter(l=>l.id!==id);
    return d;
  };
  assert.ok((await render(fresh)).equals(await render(withoutMapping(fresh))));
  travel(fresh.id,fresh.revision,'undo');
  travel(fresh.id,read(fresh.id).revision,'undo');
  const start=read(fresh.id);
  assert.deepEqual(start.paint,original.paint);
  const image=(action,fields)=>({op:'image',action,documentId:'design',...fields});
  const board=editPaint(start,{revision:start.revision,operations:[
    image('create',{patch:{name:'编号',width:4096,height:4096}}),
    image('addLayer',{layerId:'stripe',kind:'shape',patch:{name:'色标',shape:{
      kind:'rectangle',width:1300,height:720,fill:'#ff5500',stroke:null,strokeWidth:0,cornerRadius:0
    }}}),
    image('bind',{newLayerId:'ink',channel:'color'})
  ]});
  const previous=attach(board,{metallic:asset});
  const update=async mode=>updateProjectGlb(previous,previous.revision,input,
    await fs.mkdtemp(path.join(tmp.path,'remap-')),undefined,undefined,mode);
  const migrated=await update((await update('preview')).token);
  const mixed=attach(migrated,{metallic:asset,roughness:asset});
  const allOld=structuredClone(mixed);
  for(const change of allOld.paint.uvTransfers)for(const layer of change.layers)delete layer.map_sources;
  const oldFrame=await render(allOld);
  const newFrame=await render(withoutMapping(mixed));
  const actual=await render(mixed);
  // Form the reference from two independent single-layout renders.
  const expected=Buffer.from(newFrame);
  let metal=0,rough=0;
  for(let i=0;i<actual.length;i+=15){
    metal+=oldFrame[i+3]!==newFrame[i+3];
    rough+=oldFrame[i+4]!==newFrame[i+4];
    expected[i+3]=oldFrame[i+3];
  }
  assert.ok(metal>0&&rough>0);
  assert.ok(actual.equals(expected));
  assert.ok((await render(await reopenTransfer(mixed,tmp.path))).equals(expected));
  travel(mixed.id,mixed.revision,'undo');
  assert.deepEqual(read(mixed.id).paint,migrated.paint);
  travel(mixed.id,read(mixed.id).revision,'redo');
  assert.ok((await render(read(mixed.id))).equals(expected));
  const current=read(mixed.id);
  const independent=editPaint(current,{revision:current.revision,operations:[
    image('forkBinding',{slot:material,materialLayerId:'ink',channel:'color',newDocumentId:'copy'})
  ]});
  assert.ok((await render(independent)).equals(expected));
  travel(current.id,independent.revision,'undo');
  assert.deepEqual(read(current.id).paint,current.paint);
  travel(current.id,read(current.id).revision,'undo');
  const previousFile=asLegacy(read(current.id));
  const rebound=attach(previousFile,{metallic:asset,roughness:asset});
  assert.ok((await render(rebound)).equals(expected));
  travel(current.id,rebound.revision,'undo');
  assert.deepEqual(read(current.id).paint,previousFile.paint);
  console.log('PASS M-01 map origins, independent drawing, legacy records, archive, undo and redo',{metal,rough});
}

// Opt in with --8k. Exercise the full production encoder, not inspection
// samples, which intentionally exclude the final island padding pass.
async function verifyGutter(doc){
  const {execFileSync}=await import('node:child_process');
  const {paintToolsExecutable}=await import('../paint-tools.mjs');
  const {source,surfaceSources}=await preparePaintGeometry(doc);
  const scoped=structuredClone(doc),paint=scoped.paint;
  const surface=paint.layers[0],dust=paint.layers.findLast(l=>l.mask);
  const metallic=paint.layers.find(l=>l.mask).mask;
  // Increase contrast at the layer edge so a missing gutter is obvious.
  dust.channels.color=true;
  dust.values.color='#ff0000';
  dust.opacity=1;
  paint.layers=[surface,dust];
  const exportColor=()=>{
    const input={...livePaintInput(scoped,{revision:scoped.revision,format:'pbr8',resolution:4096}),
      source,surfaceSources,registration:scoped.source,modeling:scoped.modeling,channel:'color'};
    const png=execFileSync(paintToolsExecutable(),['texture-export'],{
      input:JSON.stringify(input),maxBuffer:256<<20,windowsHide:true
    });
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[8192,8192]);
    return png;
  };
  const maskOnly=exportColor();
  surface.maps={metallic};
  const change=paint.uvTransfers.find(row=>row.material===scoped.source.material);
  change.layers.find(l=>l.id===surface.id).map_sources={metallic};
  assert.ok(maskOnly.equals(exportColor()),'Metallic map changed color texture padding');
  console.log('PASS M-01 8K color PNG gutters independent of metallic map');
}
