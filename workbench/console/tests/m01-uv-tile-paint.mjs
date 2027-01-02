// M-01. Bake independent, editable material channels on 1012 rather than
// relying on a flat-color swatch, which cannot expose a mapping error.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack} from '../mesh-glb.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {referenceTile} from './uv-tile-reference.mjs';

await using tmp=await createTestRun('m01-tile-transfer-');
const initial=await openM01Fixture(tmp.path);
const {id,source:{material}}=initial;
const {read,projectDir,commit,travel,forkProject}=await import('../store.mjs');
const {editProjectMesh,stopMeshWorker}=await import('../mesh-edit.mjs');
const {atlasTiles}=await import('../public/uv-atlas-tiles.mjs');
const {tileTransferPlan}=await import('../uv-tile-transfer.mjs');
const {uvTopology}=await import('../public/uv-topology.mjs');
const dir=path.join(projectDir(id),'assets'),size=512,tile=1012;
const load=async doc=>readUVLayout(unpack(await fs.readFile(doc.source.reviewSource)),material).layout;
const hash=data=>createHash('sha256').update(data).digest('hex');
const corners=p=>p.corners.map(i=>p.vertices[i]);
const bindings=t=>[t.asset,t.maps.roughness.asset,t.layers[0].source,t.layers[0].asset,t.layers[0].mask];
const file=(doc,id)=>path.join(projectDir(doc.id),'assets',doc.paint.assets[id].file);
const slot=doc=>doc.paint.textureLayout[material].tiles.find(t=>t.number===tile);
const pattern=async n=>{
  const data=Buffer.alloc(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=4*(y*size+x);
    data[i]=x>>1;data[i+1]=y>>1;data[i+2]=n;data[i+3]=255;
    // Thin 1px strokes and a hard mask. Repeated nearest-neighbor pulls
    // from the previous bake instead of the original disturb both patterns.
    if(n===4){
      const row=['11101110100','00101010100','11101010100','10001010100','11101110100'][y%7];
      data[i+3]=row?.[x%13]==='1'?255:0;
    }
    if(n===5){data[i]=((x^y)&1)*255;data[i+1]=x%5<2?255:0;}
  }
  const bytes=await sharp(data,{raw:{width:size,height:size,channels:4}}).png().toBuffer();
  const id=hash(bytes),file='paint-'+id+'.png';
  await fs.writeFile(path.join(dir,file),bytes,{flag:'wx'});
  return {id,file,name:'Tile '+n,sha256:id,width:size,height:size};
};
const direct=async(origin,target,id,margin,page=tile)=>{
  const [expected]=await referenceTile({directory:tmp.path,root:dir,origin,target,
    assets:[id],tile:page,side:size,margin});
  return expected.file;
};
const colors=async doc=>await sharp(file(doc,slot(doc).asset)).ensureAlpha().raw().toBuffer();
function error(old,now,source,target,page=tile){
  const delta=[-(page-1001)%10,Math.floor((page-1001)/10)];
  const orig=corners(old[0]),next=corners(now[0]);
  function sample(coords,index,pixels){
    const at=axis=>Math.floor(size*((coords[index][axis]+coords[index+1][axis]+coords[index+2][axis])/3+delta[axis]));
    const i=(at(1)*size+at(0))*4;
    return [pixels[i],pixels[i+1]];
  }
  let worst=0,count=0;
  for(let i=0;i<orig.length;i+=3){
    const [a,b,c]=next.slice(i,i+3);
    if(Math.abs((a[0]-c[0])*(b[1]-c[1])-(a[1]-c[1])*(b[0]-c[0]))*size**2<10)continue;
    const x=sample(orig,i,source),y=sample(next,i,target);
    worst=Math.max(worst,...x.map((v,k)=>Math.abs(v-y[k])));
    count++;
  }
  assert.ok(count>=12);
  return {count,worst};
}
try{
  const [p]=await load(initial);
  const entries=await Promise.all([1,2,3,4,5].map(pattern));
  const [asset,roughness,source,ink,mask]=entries.map(e=>e.id);
  const page={size,asset,maps:{roughness:{asset:roughness},metallic:{color:'#878787'}},
    layers:[{source,channel:'color',mode:'paint',opacity:82,visible:true,asset:ink,mask}]};
  // Keep Paint applies to free edits on UV 1 as well as to automatic packs.
  // Scale all six islands on the first M-01 part within their existing space.
  commit(id,initial.revision,d=>{
    for(const e of entries)d.paint.assets[e.id]=e;
    d.paint.textureLayout??={};
    d.paint.textureLayout[material]={size,tiles:[{...page,number:1001}]};
    return d;
  },'Manual tile test');
  const start=read(id),original=await load(start),coordinates=corners(original[0]);
  const center=points=>points.reduce(([u,v],[x,y])=>[u+x/points.length,v+y/points.length],[0,0]);
  const pivot=center(coordinates),startPixels=await sharp(file(start,asset)).ensureAlpha().raw().toBuffer();
  const edit=(doc,points)=>editProjectMesh(doc,{revision:doc.revision,operation:{
    type:'uvEdit',material,keepPaint:true,changes:[{node:p.node,primitive:p.primitive,points}]}
  });
  const move=(origin,target,scale)=>p.vertices.map(([u,v],i)=>[i,
    target[0]+(u-origin[0])*scale,target[1]+(v-origin[1])*scale]);
  const clash=move(center(coordinates.slice(0,3)),center(corners(original[1]).slice(0,3)),.1);
  await assert.rejects(edit(start,clash),/会覆盖未移动面/);
  const withNormals=structuredClone(start);
  withNormals.paint.textureLayout[material].tiles[0].maps.normal={asset:roughness};
  await assert.rejects(edit(withNormals,move(pivot,[.5,.5],-.4)),/法线贴图方向/);
  assert.deepEqual(read(id),start);
  await edit(start,move(pivot,pivot,.65));
  const scaled=read(id),scaledLayout=await load(scaled);
  const mapped=scaled.paint.textureLayout[material].tiles[0];
  const current=await sharp(file(scaled,mapped.asset)).ensureAlpha().raw().toBuffer();
  const drift=error(original,scaledLayout,startPixels,current,1001);
  console.log('M-01 1001 manual scale',drift);
  assert.ok(drift.worst<=2&&error(original,scaledLayout,startPixels,startPixels,1001).worst>20);
  for(const [i,key] of bindings(mapped).entries())assert.notEqual(key,entries[i].id);
  assert.deepEqual(scaledLayout.slice(1),original.slice(1));
  // Resize two separate components, save, then repack the full sheet.
  // Even when the second selection grows, the initial 1px strokes and mask
  // must come straight from their authored textures rather than the downscale.
  {
    const branch=await forkProject(id,scaled,'M-01 repack',{copyPaintAssets:true});
    const second=original[1],pivot2=center(corners(second));
    const points=second.vertices.map(([u,v],i)=>[i,pivot2[0]+(u-pivot2[0])*.78,pivot2[1]+(v-pivot2[1])*.78]);
    await editProjectMesh(branch,{revision:branch.revision,operation:{type:'uvEdit',material,
      keepPaint:true,changes:[{node:second.node,primitive:second.primitive,points}]}});
    const ready=await reopenTransfer(read(branch.id),tmp.path,{keepOpen:true});
    const secondPage=ready.paint.textureLayout[material].tiles[0];
    const still=await sharp(file(ready,secondPage.asset)).ensureAlpha().raw().toBuffer();
    assert.deepEqual(error(original,await load(ready),startPixels,still,1001),drift);
    const union=ready.paint.uvTransfers.find(r=>r.tileMaterial===material).sheet;
    assert.deepEqual(union.assets.toSorted(),entries.map(e=>e.id).toSorted());

    // A manual reset is distinct from Undo. Restore component 2 and then 1
    // without repacking. The authored bytes must still be recoverable.
    const back=await forkProject(ready.id,ready,'M-01 UV reset',{copyPaintAssets:true});
    const reset=async(doc,part)=>{
      const points=part.vertices.map(([u,v],i)=>[i,u,v]);
      await editProjectMesh(doc,{revision:doc.revision,operation:{type:'uvEdit',material,
        keepPaint:true,changes:[{node:part.node,primitive:part.primitive,points}]}});
      return read(doc.id);
    };
    const undoSecond=await reset(back,second);
    assert.deepEqual(bindings(undoSecond.paint.textureLayout[material].tiles[0]),bindings(mapped));
    const both=await reset(undoSecond,original[0]);
    const recovered=bindings(both.paint.textureLayout[material].tiles[0]);
    console.log('M-01 recovered originals',recovered.filter((v,i)=>v===entries[i].id).length);
    assert.deepEqual(recovered,entries.map(e=>e.id));
    const operation={type:'uvAtlas',method:'pack',material,margin:4,compact:true,rotate:true,
      selection:scaledLayout.map(p=>[...new Set(p.islands)]),tile:1001,
      size:[size,size],transferTile:true,keepPaint:true};
    const damaged=structuredClone(ready);
    damaged.paint.uvTransfers.find(r=>r.tileMaterial===material).sheet.checksum='0'.repeat(64);
    const plan=tileTransferPlan(damaged,operation);
    assert.match(plan.warning,/瓦片原图记录不完整/);
    assert.ok(plan.groups[0].origin&&!plan.groups[0].origin.sheet);
    await editProjectMesh(ready,{operation,revision:ready.revision});
    const packed=read(ready.id),layout=await load(packed);
    const ids=bindings(packed.paint.textureLayout[material].tiles[0]);
    const mismatches=[];
    for(const i of [3,4]){
      const expected=await sharp(await direct(original,layout,entries[i].id,4,1001)).raw().toBuffer();
      const actual=await sharp(file(packed,ids[i])).raw().toBuffer();
      assert.equal(actual.length,expected.length);
      let diff=0;
      for(let k=0;k<expected.length;k++)if(expected[k]!==actual[k])diff++;
      mismatches.push(diff);
    }
    console.log('M-01 resize then pack, differing stroke and mask bytes',mismatches);
    assert.deepEqual(mismatches,[0,0]);
    travel(ready.id,packed.revision,'undo');
    assert.deepEqual(read(ready.id).paint,ready.paint);
  }
  // The second part moves to offset zero in its independent material.
  // Its old local corner IDs must still locate the five original images.
  async function restoreDetached(part,source){
    const branch=await forkProject(id,source,'M-01 independent maps',{copyPaintAssets:true});
    const {node,primitive,vertices}=part;
    const change=(doc,material,points)=>editProjectMesh(doc,{revision:doc.revision,operation:{
      type:'uvEdit',material,keepPaint:true,changes:[{node,primitive,points}]
    }});
    if(source===start){
      const [x,y]=center(corners(part));
      await change(branch,material,vertices.map(([u,v],i)=>[i,x+(u-x)*.65,y+(v-y)*.65]));
    }
    const reduced=read(branch.id);
    const detached=await editProjectMesh(reduced,{revision:reduced.revision,operation:{
      type:'assignMaterial',node,nodes:[node],source:material,mode:'copy'
    }});
    const name=detached.meshSelection.material,copy=read(branch.id);
    const sourceRow=copy.paint.uvTransfers.find(row=>row.tileMaterial===material);
    const copyRow=copy.paint.uvTransfers.find(row=>row.tileMaterial===name);
    assert.deepEqual(copyRow.assets,sourceRow.assets);
    assert.notEqual(copyRow.checksum,sourceRow.checksum);
    const reset=await change(copy,name,vertices.map(([u,v],i)=>[i,u,v]));
    assert.ok(!reset.tileWarning);
    const restored=read(branch.id);
    assert.deepEqual(bindings(restored.paint.textureLayout[name].tiles[0]),entries.map(e=>e.id));
    assert.deepEqual(restored.paint.textureLayout[material],reduced.paint.textureLayout[material]);
    assert.deepEqual(restored.paint.uvTransfers.find(row=>row.tileMaterial===material),sourceRow);
    travel(branch.id,restored.revision,'undo');
    assert.deepEqual(read(branch.id).paint,copy.paint);
  }
  await restoreDetached(p,scaled);
  await restoreDetached(original[1],start);
  console.log('PASS M-01 detached materials restore all five original tile maps byte-for-byte');
  travel(id,scaled.revision,'undo');
  assert.deepEqual(read(id).paint,start.paint);
  const relax={type:'uvRelax',material,selected:[],pins:[],keepPaint:true};
  await editProjectMesh(read(id),{revision:read(id).revision,operation:relax});
  const relaxed=read(id);
  assert.notEqual(relaxed.paint.textureLayout[material].tiles[0].asset,asset);
  assert.ok(relaxed.paint.uvTransfers.some(t=>t.material===material));
  assert.ok(relaxed.paint.uvTransfers.some(t=>t.tileMaterial===material&&t.tile===1001));
  travel(id,relaxed.revision,'undo');
  assert.deepEqual(read(id).paint,start.paint);
  travel(id,read(id).revision,'undo');
  assert.deepEqual(read(id).paint,initial.paint);
  const changes=[{node:p.node,primitive:p.primitive,points:p.vertices.map(([u,v],i)=>[i,u+1,v-1])}];
  await editProjectMesh(read(id),{operation:{type:'uvEdit',material,changes,udim:true},revision:read(id).revision});
  commit(id,read(id).revision,d=>{
    for(const e of entries)d.paint.assets[e.id]=e;
    d.paint.textureLayout??={};
    d.paint.textureLayout[material]={size:4096,tiles:[{number:1002,size,asset},
      {...page,number:tile}]};
    return d;
  },'M-01 tile test');
  let before=read(id);
  const old=await load(before),pixels=await colors(before);
  const local={type:'uvEdit',material,tile,size:[size,size],transferTile:true,keepPaint:false,udim:true};
  const points=old[0].vertices.map(([u,v],i)=>[i,1+(u-1)*.65+.175,(v+.5)*.65-.5]);
  const manual=(args={})=>editProjectMesh(before,{revision:before.revision,operation:{
    ...local,changes:[{node:p.node,primitive:p.primitive,points}],...args}});
  await assert.rejects(manual({keepPaint:undefined}),/共享涂装/);
  await assert.rejects(manual({size:[1024,1024]}),/瓦片尺寸/);
  await assert.rejects(manual({changes:[{node:p.node,primitive:p.primitive,points:[[0,.9,-.3]]}]}),/必须位于瓦片/);
  await assert.rejects(manual({type:'uvRelax',selected:[old[0].vertices.length]}),/请只松弛瓦片/);
  assert.deepEqual(read(id),before);
  // A cross-page move is one revision. The source artwork remains usable
  // for other islands. Existing destination pixels must survive outside it.
  const cross={destinationTile:1013,changes:[{node:p.node,primitive:p.primitive,
    points:old[0].vertices.map(([u,v],i)=>[i,u+1,v])}]};
  await assert.rejects(manual(cross),/目标瓦片/);
  for(const occupied of [false,true]){
    commit(id,before.revision,d=>{
      const existing=occupied?{...page,asset:mask}:{size};
      d.paint.textureLayout[material].tiles.push({...existing,number:1013});
      return d;
    },'Cross-page layout');
    before=read(id);
    await manual(cross);
    const after=read(id),dest=after.paint.textureLayout[material].tiles.find(t=>t.number===1013);
    const next=await load(after);
    for(const v of next[0].vertices)v[0]-=1;
    const target=await sharp(file(after,dest.asset)).ensureAlpha().raw().toBuffer();
    const diff=error(old,next,pixels,target);
    assert.equal(diff.worst,0);
    assert.deepEqual(slot(after),slot(before));
    for(const [k,image] of bindings(dest).entries()){
      if(!k&&occupied)continue;
      const data=async id=>sharp(file(after,id)).raw().toBuffer();
      assert.ok((await data(image)).equals(await data(bindings(page)[k])));
    }
    if(occupied)assert.deepEqual(target.subarray(0,4),(await sharp(file(after,mask)).raw().toBuffer()).subarray(0,4));
    console.log('M-01 1012 -> 1013',occupied?'merge':'blank',diff);
    travel(id,after.revision,'undo');
    assert.deepEqual(read(id).paint,before.paint);
    travel(id,read(id).revision,'undo');
    before=read(id);
  }
  await manual();
  const moved=read(id),layout=await load(moved);
  const offCenter=error(old,layout,pixels,await colors(moved));
  console.log('M-01 1012 manual scale',offCenter);
  assert.ok(offCenter.worst<=2&&error(old,layout,pixels,pixels).worst>20);
  assert.deepEqual(layout.slice(1),old.slice(1));
  assert.deepEqual(moved.paint.textureLayout[material].tiles[0],before.paint.textureLayout[material].tiles[0]);
  assert.ok(!moved.paint.uvTransfers.some(t=>t.material===material));
  assert.ok(moved.paint.uvTransfers.some(t=>t.tileMaterial===material&&t.tile===tile));
  travel(id,moved.revision,'undo');
  assert.deepEqual(read(id).paint,before.paint);
  before=read(id);
  const selection=atlasTiles(uvTopology(old))().select(tile);
  const op={type:'uvAtlas',method:'pack',material,margin:8,compact:true,rotate:true,selection,tile,size:[size,size]};
  const run=(doc,args)=>editProjectMesh(doc,{operation:{...op,...args},revision:doc.revision});
  await run(before,{keepPaint:false});
  const wrong=read(id),without=error(old,await load(wrong),pixels,await colors(wrong));
  assert.ok(without.worst>50);
  console.log('M-01 UV-only pixel drift',without);
  travel(id,wrong.revision,'undo');
  const consent={transferTile:true,keepPaint:false};
  const normals=structuredClone(read(id));
  slot(normals).maps.normal={asset:roughness};
  await assert.rejects(run(normals,consent),/切线方向/);
  await assert.rejects(run(read(id),{...consent,size:[1024,1024]}),/瓦片尺寸/);
  await assert.rejects(run(read(id),{...consent,flatten:true}),/原瓦片/);
  const damage=file(before,mask);
  const intact=await fs.readFile(damage);
  await fs.writeFile(damage,Buffer.from('corrupt'));
  const unchanged=read(id);
  await assert.rejects(run(unchanged,consent),/瓦片贴图已改变/);
  assert.deepEqual(read(id),unchanged);
  await fs.writeFile(damage,intact);
  await run(read(id),consent);
  const saved=read(id),updated=await load(saved);
  const transfer=error(old,updated,pixels,await colors(saved));
  console.log('M-01 remapped pixel drift',transfer);
  assert.ok(transfer.worst<=2);
  assert.equal(saved.revision,wrong.revision+2);
  assert.deepEqual(saved.paint.textureLayout[material].tiles[0],before.paint.textureLayout[material].tiles[0]);
  assert.deepEqual(slot(saved).maps.metallic,slot(before).maps.metallic);
  assert.deepEqual(saved.paint.layers,before.paint.layers);
  const history=doc=>doc.paint.uvTransfers?.filter(x=>x.tileMaterial===material&&x.tile===tile);
  assert.deepEqual(saved.paint.uvTransfers.filter(x=>x.tileMaterial!==material),before.paint.uvTransfers??[]);
  assert.equal(history(saved).length,1);
  for(const [i,entry] of bindings(slot(saved)).entries()){
    assert.notEqual(entry,entries[i].id);
    assert.equal(hash(await fs.readFile(file(saved,entry))),entry);
    assert.equal(hash(await fs.readFile(file(saved,entries[i].id))),entries[i].id);
    const out=await sharp(file(saved,entry)).ensureAlpha().raw().toBuffer();
    if(i<4)assert.equal(error(old,updated,pixels,out).worst,transfer.worst);
  }
  travel(id,saved.revision,'undo');
  const undone=read(id);
  assert.deepEqual(await load(undone),old);
  assert.deepEqual(undone.paint.textureLayout,before.paint.textureLayout);
  assert.deepEqual(undone.paint.assets,before.paint.assets);
  assert.deepEqual(undone.paint.uvTransfers,before.paint.uvTransfers);
  travel(id,undone.revision,'redo');
  const redone=read(id);
  assert.deepEqual(await load(redone),updated);
  assert.deepEqual(redone.paint.textureLayout,saved.paint.textureLayout);
  assert.deepEqual(redone.paint.assets,saved.paint.assets);
  assert.deepEqual(redone.paint.uvTransfers,saved.paint.uvTransfers);
  // Tile 1001 can override the shared material with an independent map.
  // Both transfer routes must survive the same mesh transaction.
  commit(id,redone.revision,d=>{
    d.paint.textureLayout[material].tiles.unshift({number:1001,size,asset});
    return d;
  },'Base tile test');
  const base=read(id);
  await run(base,{tile:1001,selection:atlasTiles(uvTopology(updated))().select(1001),transferTile:true});
  const primary=read(id);
  assert.ok(primary.paint.uvTransfers.some(t=>t.material===material));
  assert.notEqual(primary.paint.textureLayout[material].tiles[0].asset,asset);
  assert.deepEqual(slot(primary),slot(base));
  travel(id,primary.revision,'undo');
  assert.deepEqual(read(id).paint.textureLayout,base.paint.textureLayout);
  assert.deepEqual(await load(read(id)),updated);
  travel(id,read(id).revision,'undo');
  assert.deepEqual(read(id).paint,redone.paint);
  const {textureCacheStats}=await import('../paint-live.mjs');
  await textureCacheStats(true);
  const {paintInput}=await import('../paint.mjs');
  assert.ok(!paintInput(read(id)).paint.uvTransfers?.some(x=>x.tileMaterial));
  for(const margin of [41,3,51,9,32,8]){
    await run(read(id),{...consent,margin});
    const doc=read(id),now=await load(doc);
    assert.equal(history(doc).length,1);
    assert.equal(history(doc)[0].from,history(saved)[0].from);
    for(const [k,original] of [['asset',ink],['mask',mask]]){
      const expected=await direct(old,now,original,margin);
      assert.equal(slot(doc).layers[0][k],hash(await fs.readFile(expected)),k+' at margin '+margin);
    }
  }
  const latest=read(id);
  const broken=structuredClone(latest);
  history(broken)[0].from='corrupted';
  const warning=await editProjectMesh(broken,{operation:{...op,...consent,margin:14},preview:true,revision:broken.revision});
  assert.match(warning.tileWarning,/当前版本重新取样/);
  const backupMask=file(latest,mask);
  await fs.writeFile(backupMask,'corrupted');
  await assert.rejects(run(latest,{...consent,margin:16}),/瓦片贴图已改变/);
  assert.deepEqual(read(id),latest);
  await fs.writeFile(backupMask,intact);
  // Replace a mask with an authored edit on the latest layout.
  const changed=await pattern(6);
  commit(id,latest.revision,d=>{
    d.paint.assets[changed.id]=changed;
    slot(d).layers[0].mask=changed.id;
    return d;
  },'Edited mask');
  const painted=read(id);
  await run(painted,{...consent,margin:11});
  const next=read(id);
  const expected=await direct(await load(painted),await load(next),changed.id,11);
  assert.equal(slot(next).layers[0].mask,hash(await fs.readFile(expected)));
  assert.equal(history(next).length,2);
  assert.ok(history(next).some(group=>group.assets.includes(changed.id)));
  for(const [k,original] of [['asset',ink],['source',source]]){
    const expected=await direct(old,await load(next),original,11);
    assert.equal(slot(next).layers[0][k],hash(await fs.readFile(expected)),k+' after painting a different mask');
  }
  const mixed=await reopenTransfer(next,tmp.path);
  assert.deepEqual(await load(mixed),await load(next));
  assert.deepEqual(await colors(mixed),await colors(next));
  for(const key of bindings(slot(mixed)))assert.equal(hash(await fs.readFile(file(mixed,key))),key);
  await run(mixed,{...consent,margin:33});
  const final=read(mixed.id);
  assert.equal(history(final).length,2);
  for(const [k,original,layout] of [['asset',ink,old],['mask',changed.id,await load(painted)]]){
    const expected=await direct(layout,await load(final),original,33);
    assert.equal(slot(final).layers[0][k],hash(await fs.readFile(expected)),k+' after editing another map and reopening');
  }
  travel(id,next.revision,'undo');
  assert.deepEqual(read(id).paint,painted.paint);
  console.log('PASS M-01 7 repacks = direct stroke/mask bytes, after reopen and cache clear, edit reset and damage refusal');
  console.log('PASS M-01 shared and independent maps, originals, damage refusal, undo, redo, archive and reopen');
}finally{stopMeshWorker();}
