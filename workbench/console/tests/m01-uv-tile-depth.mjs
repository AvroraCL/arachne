// A shared brush, mask and distinct low-byte height gradients on two pages.
// Repacking either page must move all four bindings together and leave the
// neighbor untouched. Verify every texel after undo/redo and archive restore.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {referenceTile} from './uv-tile-reference.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack} from '../mesh-glb.mjs';
import {readUVLayout,uvCorrespondence} from '../mesh-uv.mjs';
import {atlasTiles} from '../public/uv-atlas-tiles.mjs';
import {uvTopology} from '../public/uv-topology.mjs';

await using tmp=await createTestRun('m01-depth-transfer-');
const initial=await openM01Fixture(tmp.path);
const {id,source:{material}}=initial;
const {read,projectDir,commit,travel}=await import('../store.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {preparePaintGeometry}=await import('../project-model.mjs');
const {livePaintInput}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
const render=async doc=>{
  const {source,surfaceSources}=await preparePaintGeometry(doc);
  return livePaint({...livePaintInput(doc,{revision:doc.revision,resolution:512,format:'pbr8'}),source,surfaceSources});
};
const side=512,count=side*side;
const load=async doc=>readUVLayout(unpack(await fs.readFile(doc.source.reviewSource)),material).layout;
const page=(doc,n)=>doc.paint.textureLayout[material].tiles.find(t=>t.number===n);
const bindings=({layers:[l],maps})=>[l.source,l.asset,l.mask,maps.height.asset];
const entries=new Map();
const digest=data=>createHash('sha256').update(data).digest('hex');
async function image(name,data,png={}){
  const wide=data instanceof Uint16Array;
  const bytes=await sharp(data,{raw:{width:side,height:side,channels:4}})
    .toColourspace(wide?'rgb16':'srgb').png(png).toBuffer();
  const key=digest(bytes),file='paint-'+key+'.png';
  if(!entries.has(key)){
    await fs.writeFile(path.join(projectDir(id),'assets',file),bytes,{flag:'wx'});
    entries.set(key,{id:key,name,file,sha256:key,width:side,height:side});
  }
  return key;
}
const mix=(value,ink,cover,weight)=>Math.round(value+(ink*257-value)*cover*weight*47/(255*100));
async function makePage(number){
  const source=new Uint16Array(count*4),combined=new Uint16Array(count*4);
  const wide=number===1012;
  const stroke=Buffer.alloc(count*4),mask=wide?new Uint16Array(count*4):Buffer.alloc(count*4);
  for(let i=0;i<count;i++){
    const v=(i*71+number*213)&65535,r=(i*3+19)&255,a=i%7?255:0,m=(i*13+1)&255;
    source.set([v,0x2301,0x4988,i%9?65535:0],4*i);
    stroke.set([r,r,r,a],4*i);
    const red=wide?(i*821+1)&65535:m>127?255:0,alpha=wide?(i*117+31)&65535:255;
    mask.set([red,red,red,alpha],4*i);
    const h=mix(v,r,a,wide?red*alpha/65535**2:red/255);
    combined.set([h,h,h,65535],4*i);
  }
  return {number,size:side,maps:{height:{asset:await image('Height '+number,combined)}},layers:[{
    channel:'height',source:await image('Base '+number,source),asset:await image('Ink',stroke),
    mask:await image('Mask',mask,wide?{}:{palette:true,colours:2,dither:0}),mode:'paint',opacity:47,visible:true
  }]};
}
async function verify(doc,n){
  const {layers:[layer],maps}=page(doc,n);
  const pixels=async(key,wide,depth=wide?16:8)=>{
    const bytes=await fs.readFile(path.join(projectDir(doc.id),'assets',doc.paint.assets[key].file));
    assert.equal(digest(bytes),key);assert.equal(bytes[24],depth);
    return sharp(bytes).ensureAlpha().toColourspace(wide?'rgb16':'srgb').raw({depth:wide?'ushort':'uchar'}).toBuffer();
  };
  const [base,ink,mask,out]=await Promise.all([pixels(layer.source,true),pixels(layer.asset,false),
    pixels(layer.mask,n===1012,n===1012?16:1),pixels(maps.height.asset,true)]);
  let diff=0,low=0;
  for(let i=0;i<count;i++){
    const weight=n===1012?mask.readUInt16LE(i*8)*mask.readUInt16LE(i*8+6)/65535**2:mask[i*4]/255;
    const expected=mix(base.readUInt16LE(i*8),ink[i*4],ink[i*4+3],weight);
    const actual=out.readUInt16LE(i*8);
    if(expected!==actual)diff++;
    if(actual%257)low++;
  }
  console.log('M-01',n,{diff,low,count});
  assert.equal(diff,0);assert.ok(low>count*.95);
}
async function repack(doc,tile,margin){
  const mesh=uvTopology(await load(doc));
  const selection=atlasTiles(mesh)().select(tile);
  const op={type:'uvAtlas',method:'pack',material,margin,compact:true,rotate:true,selection,tile,
    size:[side,side],transferTile:true,keepPaint:tile===1001};
  await editProjectMesh(doc,{operation:op,revision:doc.revision});
  const next=read(doc.id),other=tile===1001?1012:1001;
  assert.deepEqual(page(next,other),page(doc,other));
  bindings(page(next,tile)).forEach((key,i)=>assert.notEqual(key,bindings(page(doc,tile))[i]));
  await verify(next,tile);
  return next;
}
try{
  const [part]=await load(initial);
  const changes=[{node:part.node,primitive:part.primitive,points:part.vertices.map(([u,v],i)=>[i,u+1,v-1])}];
  await editProjectMesh(initial,{operation:{type:'uvEdit',material,changes,udim:true},revision:initial.revision});
  const tiles=[await makePage(1001),await makePage(1012)];
  commit(id,read(id).revision,doc=>{
    for(const asset of entries.values())doc.paint.assets[asset.id]=asset;
    doc.paint.textureLayout??={};
    doc.paint.textureLayout[material]={size:1024,tiles};
    return doc;
  },'16-bit brush transfer');
  const before=read(id);
  // Scale primary parts, repack the secondary page, then restore the primary
  // coordinates exactly. No shared image may be clipped on the way back.
  const part1001=(await load(before)).slice(1);
  const manual=async(doc,shrink)=>{
    const changes=part1001.map(({node,primitive,vertices})=>({node,primitive,
      points:vertices.map(([u,v],i)=>[i,(u-.5)*shrink+.5,(v-.5)*shrink+.5])}));
    const operation={type:'uvEdit',material,changes,keepPaint:true};
    await editProjectMesh(doc,{operation,revision:doc.revision});
    return read(doc.id);
  };
  const original=await render(before);
  const smaller=await manual(before,.79);
  const moved=await repack(smaller,1012,8);
  const restored=await manual(moved,1);
  assert.deepEqual((await load(restored)).slice(1),(await load(before)).slice(1));
  assert.deepEqual(page(restored,1001),page(before,1001));
  assert.deepEqual(page(restored,1012),page(moved,1012));
  const result=await render(restored);
  assert.equal(result.length,original.length);
  let mismatch=0;
  for(let i=0;i<result.length;i++)if(result[i]!==original[i])mismatch++;
  console.log('M-01 restored primary', {mismatch,total:result.length});
  assert.equal(mismatch,0);
  for(let i=0;i<3;i++)travel(id,read(id).revision,'undo');
  // Move one component before the first full 1001 pack. No intermediate
  // downscaled image may become the source for the full-sheet projection.
  const {node,primitive,vertices}=part1001[0];
  const [cx,cy]=vertices.reduce(([x,y],[u,v])=>[x+u/vertices.length,y+v/vertices.length],[0,0]);
  const local={node,primitive,points:vertices.map(([u,v],i)=>[i,cx+.65*(u-cx),cy+.65*(v-cy)])};
  const doc=read(id);
  await editProjectMesh(doc,{operation:{type:'uvEdit',material,changes:[local],keepPaint:true},revision:doc.revision});
  await verify(read(id),1001);
  const adjacent=await repack(read(id),1012,6);
  const first=await repack(adjacent,1001,4);
  const second=await repack(first,1012,8);
  travel(id,second.revision,'undo');
  assert.deepEqual(read(id).paint,first.paint);assert.deepEqual(await load(read(id)),await load(first));
  travel(id,read(id).revision,'redo');
  const redone=read(id);
  assert.deepEqual(redone.paint,second.paint);assert.deepEqual(await load(redone),await load(second));
  const opened=await reopenTransfer(redone,tmp.path);
  await verify(opened,1001);await verify(opened,1012);
  const third=await repack(opened,1001,3);
  const last=await repack(third,1012,9);
  console.log('M-01 origins',last.paint.uvTransfers.map(t=>[t.material||t.tile,t.assets?.length]));
  for(const n of [1001,1012]){
    const origins=last.paint.uvTransfers.filter(t=>t.tile===n).flatMap(t=>t.assets);
    for(const asset of bindings(page(before,n)))
      assert.ok(origins.includes(asset),'missing original '+n+' '+asset.slice(0,8));
  }
  const shared=doc=>doc.paint.uvTransfers.filter(t=>t.material===material);
  assert.equal(shared(last).length,1);
  // Compare with a direct projection from the original geometry. The
  // secondary page never contributes a texel to the shared 1001 stack.
  const old=await load(before),now=await load(last);
  // The first component is on 1012. Freeze the other page in each direct
  // projection and compare every PNG, including packed mask and low bytes.
  for(const [tile,margin] of [[1001,3],[1012,9]]){
    const target=now.map((part,i)=>(i===0)===(tile===1012)?part:old[i]);
    const once=await referenceTile({directory:tmp.path,root:path.join(projectDir(id),'assets'),
      origin:old,target,assets:bindings(page(before,tile)),tile,side,margin});
    assert.deepEqual(bindings(page(last,tile)),once.map(r=>r.id),'direct PNGs on '+tile);
  }
  const direct=uvCorrespondence(old.map((part,k)=>({
    offsets:part.corners.map((v,j)=>[j,...part.vertices[v],...now[k].vertices[now[k].corners[j]]])
  })));
  const projected=structuredClone(last);
  Object.assign(shared(projected)[0],direct);
  const expected=await render(projected);
  // Old archives have one extra disconnected boundary caused by 1012.
  const legacy=structuredClone(last);
  legacy.paint.uvTransfers=legacy.paint.uvTransfers.filter(t=>t.material!==material);
  legacy.paint.uvTransfers.push(shared(first)[0],{...shared(third)[0],from:shared(second)[0].to});
  assert.notEqual(shared(first)[0].to,shared(second)[0].to);
  for(const [label,doc] of [['new',last],['legacy',legacy]]){
    const actual=await render(doc);
    assert.equal(actual.length,expected.length);
    let mismatch=0;
    for(let i=0;i<actual.length;i++)if(actual[i]!==expected[i])mismatch++;
    console.log('M-01 shared layers vs a single direct sample',label,{mismatch,total:actual.length});
    assert.equal(mismatch,0);
  }
  console.log('PASS M-01 16-bit 1001/1012 height, mask, paint, neighbor, undo, redo, archive and repeated packs');
}finally{stopMeshWorker();stopLivePaint();}
