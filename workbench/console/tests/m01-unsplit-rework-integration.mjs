import {transferReport} from '../public/model-transfer-report.mjs';
// Reverse a local planar subdivision in a copy of M-01. Keep all editable
// paint (including the lettering mask) and the old UV for every corner.
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {inflateSync} from 'node:zlib';
import {Vector3} from 'three';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

await using tmp=await createTestRun('m01-unsplit-');
const {id}=await openM01Fixture(tmp.path);
const {read,travel,commit}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const original=read(id);
const input=path.join(tmp.path,'edit.glb');
const bytes=await fs.readFile(original.source.reviewSource);
const material=original.source.material;

function edit(kind){
  const file=unpack(bytes),out=writer(file.doc,file.bin);
  const parts=file.doc.meshes.flatMap(m=>m.primitives).filter(p=>file.doc.materials[p.material].name===material);
  if(kind==='areas'){
    // The upper housing has hundreds of triangles. It must not crowd
    // another object's problems out of the fixed-size report.
    for(const p of parts.slice(0,2)){
      const a=p.attributes,indices=rows(file,p.indices,'SCALAR',true);
      a.POSITION=out.attribute(rows(file,a.POSITION,'VEC3').flatMap(([x,y,z])=>[x+2,y,z]),'VEC3',5126);
      p.indices=out.attribute(indices.map((_,i)=>indices[i%3===2?i-2:i+1]),'SCALAR',5125);
    }
    return out.finish();
  }
  if(kind==='restore'){
    for(const {attributes:a} of parts){
      a.TEXCOORD_0=out.attribute(rows(file,a.TEXCOORD_0,'VEC2').flatMap(([u,v])=>[1-u,v]),'VEC2',5126);
    }
    return out.finish();
  }
  const [p]=parts,a=p.attributes,indices=rows(file,p.indices,'SCALAR',true);
  const points=rows(file,a.POSITION,'VEC3').map(p=>new Vector3(...p));
  let face=0,size=0;
  for(let i=0;i<indices.length;i+=3){
    const [u,v,w]=indices.slice(i,i+3).map(j=>points[j].clone());
    const area=v.sub(u).cross(w.sub(u)).lengthSq();
    if(area>size){size=area;face=i;}
  }
  const corners=indices.slice(face,face+3),[x,y,z]=corners,c=points.length;
  for(const [key,accessor] of Object.entries(a)){
    const {type}=file.doc.accessors[accessor],values=rows(file,accessor,type);
    if(kind==='overlay'||kind==='raise'){
      const extra=corners.flatMap(i=>values[i].map((v,k)=>{
        if(kind==='raise')return key==='POSITION'&&k===1?v+1e-7:v;
        // A tiny second skin with its own UV island, clear of the
        // centroid but inside one corner of the old triangle.
        // Stay inside the original atlas gutter: the test concerns
        // an overlapping 3D skin, not conflicting UV destinations.
        if(key==='TEXCOORD_0')return 0.0002+0.001*v;
        return values[x][k]+(v-values[x][k])*0.125;
      }));
      a[key]=out.attribute([...values.flat(),...extra],type,5126);
      continue;
    }
    const center=values[x].map((_,k)=>corners.reduce((s,i)=>s+values[i][k],0)/3);
    if(key==='NORMAL')new Vector3(...center).normalize().toArray(center);
    if(key==='TEXCOORD_0'&&kind==='distort')center[0]=center[0]<.5?center[0]+.01:center[0]-.01;
    a[key]=out.attribute([...values.flat(),...center],type,5126);
  }
  if(kind==='overlay')indices.push(c,c+1,c+2);
  else if(kind==='raise')indices.splice(face,3,c,c+1,c+2);
  else if(kind==='quad'){
    // Restore a whole quad after a DCC replaced the diagonal with an
    // off-center four-triangle fan. The old faces straddle the new edge.
    assert.deepEqual(indices.slice(face+3,face+5),[z,y]);
    const d=indices[face+5];
    indices.splice(face,6,x,y,c,y,d,c,d,z,c,z,x,c);
  }else indices.splice(face,3,x,y,c,y,z,c,z,x,c);
  p.indices=out.attribute(indices,'SCALAR',5125);
  return out.finish();
}
async function send(d,mode){
  return updateProjectGlb(d,d.revision,input,await fs.mkdtemp(tmp.path+'/glb-'),undefined,undefined,mode);
}
function checkIssue(result,kind){
  assert.equal(result.missed,1);
  assert.deepEqual(result.examples,[[2,0,224]]);
  assert.equal(result.checks[0].object,unpack(bytes).doc.nodes[2].name);
  const description=transferReport([result],{[result.checks[0].object]:'陶瓷上盖'});
  assert.match(description,/陶瓷上盖（物体 #2），图元 #0，三角面 #224/);
  assert.match(description,{raise:/悬空/,distort:/原 UV 映射不一致/,overlay:/旧面重叠/}[kind]);
}
async function check(kind){
  await fs.writeFile(input,edit(kind));
  const current=read(id);
  const split=await send(current,'preview');
  if(kind==='areas'){
    const {missed,examples,checks}=split.summary.find(s=>s.material===material);
    console.log(kind,missed,examples);
    assert.equal(examples.length,8);
    assert.ok(missed>8);
    assert.notEqual(examples[1][0],examples[0][0]);
    const {nodes}=unpack(bytes).doc;
    examples.forEach(([node],i)=>assert.equal(checks[i].object,nodes[node].name));
    assert.equal(read(id).revision,current.revision);
    return;
  }
  if(kind==='raise'){
    const result=split.summary.find(s=>s.material===material);
    console.log(kind,result);
    checkIssue(result,kind);
    assert.equal(result.removed,1);
    assert.equal(read(id).revision,current.revision);
    const tiled=commit(id,current.revision,d=>{
      d.paint.textureLayout={[material]:{size:1024,tiles:[{number:1001,color:'#ffffff'},{number:1002,color:'#808080'}]}};
      return d;
    },'检查 UDIM 未匹配面');
    await assert.rejects(send(tiled,'preview'),/UDIM 面无法唯一匹配，未更新.*图元 #0，三角面 #224.*悬空/);
    assert.equal(read(id).revision,tiled.revision);
    travel(id,tiled.revision,'undo');
    return;
  }
  assert.ok(split.summary.every(s=>!s.missed&&!s.removed));
  await send(current,split.token);
  const before=read(id);
  await fs.writeFile(input,edit('restore'));
  const {summary,token}=await send(before,'preview');
  const result=summary.find(s=>s.material===material);
  console.log(kind,result);
  assert.equal(read(id).revision,before.revision);
  if(kind==='overlay'&&process.argv.includes('--browser')){
    const {verifyTransferDialog}=await import('./model-transfer-browser.mjs');
    const renamed=unpack(bytes);
    renamed.doc.materials.find(m=>m.name===material).name='Porcelain v2';
    await verifyTransferDialog(tmp.path,id,await fs.readFile(input),edit('areas'),writer(renamed.doc,renamed.bin).finish());
  }
  if(kind==='distort'||kind==='overlay'){
    checkIssue(result,kind);
    assert.equal(result.removed,kind==='overlay'?2:3);
    travel(id,before.revision,'undo');
    return;
  }
  assert.equal(Object.hasOwn(result,'checks'),false);
  assert.equal(result.missed,0);
  assert.equal(result.removed,0);
  await send(before,token);
  const saved=read(id);
  assert.deepEqual(saved.paint.layers,before.paint.layers);
  const layout=saved.paint.uvTransfers.findLast(x=>x.material===material);
  assert.ok(layout.layers.some(l=>l.mask&&l.id===before.paint.layers.find(x=>x.name.includes('M-01')).id));
  const from=inflateSync(Buffer.from(layout.from,'base64')),to=inflateSync(Buffer.from(layout.to,'base64'));
  assert.equal(from.length,result.matched*24);
  for(let i=0;i<from.length;i+=8){
    assert.ok(Math.abs(from.readFloatLE(i)+to.readFloatLE(i)-1)<1e-6);
    assert.equal(from.readFloatLE(i+4),to.readFloatLE(i+4));
  }
  travel(id,saved.revision,'undo');
  assert.equal(read(id).source.reviewSource,before.source.reviewSource);
  travel(id,read(id).revision,'undo');
}
await check('areas');
await check('overlay');
await check('raise');
await check('split');
await check('quad');
await check('distort');
