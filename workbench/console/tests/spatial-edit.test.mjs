import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const folder=new URL('../../../examples/plugins/spatial-edit/',import.meta.url);
const read=name=>fs.readFile(new URL(name,folder),'utf8');
const html=await read('panel.html');
const core=html.split('<script id="geometry">')[1].split('</script>')[0];
const script=html.split('<script>')[1].split('</script>')[0];
const {prepare,readMesh,select,makeBox,transform,surface,hitAt,proofOf,limits}=vm.runInNewContext(
  core+'\n({prepare,readMesh,select,makeBox,transform,surface,hitAt,proofOf,limits})');
const world=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const zero=[0,0,0],basis=[[1,0,0],[0,1,0],[0,0,1]];
const anchor={center:zero,basis};
const box=(size=[4000,4000,4000],offset=zero,tilt=zero)=>makeBox(anchor,{size,offset,tilt});
const shape={positions:[zero,[1,0,0],[0,1,0]],triangles:[[0,1,2]],world};
const edit={space:'world',turn:zero,scale:[1,1,1],shift:zero,lift:0};
const close=(actual,expected)=>expected.forEach((x,i)=>assert.ok(Math.abs(actual[i]-x)<1e-6,actual+' vs '+expected));
const snapshot={revision:5,project:'fixture'};
const target={node:0,primitive:1};
const receipt={...snapshot,inputRevision:5,command:'spatial-edit.page',preview:true,committed:false};

test('single isolated AEP 1 panel with only list, page and move',async()=>{
  const m=JSON.parse(await read('manifest.json'));
  assert.equal(m.api,1);
  assert.deepEqual(m.permissions,['panel','model.read','mesh.read','mesh.write']);
  assert.deepEqual(m.commands.map(c=>c.kind),['model.list','mesh.page','mesh.move']);
  assert.doesNotMatch(html,/\bfetch\(|\bparent\.|\btop\.document|<script[^>]+src=/);
  new vm.Script(script);
});

test('picking uses nearest intersection and builds a right-handed frame on a slope',()=>{
  const points=[...shape.positions,[0,0,1],[1,0,2],[0,1,1]];
  for(const triangles of [[[0,1,2],[3,4,5]],[[3,4,5],[0,1,2]]]){
    const hit=hitAt(points,triangles,.2,.3);
    assert.equal(hit.t[0],3);
    const a=surface({points},hit);
    close(a.center,[.2,.3,1.2]);
    close(a.basis[2],[-Math.SQRT1_2,0,Math.SQRT1_2]);
    close(a.basis[0],[Math.SQRT1_2,0,Math.SQRT1_2]);
    assert.equal(hitAt(points,triangles,2,1),null);
  }
  const b=box([2000,100,500],[1000,0,0],[0,0,90]);
  assert.ok(b.inside([1,.8,0])&&!b.inside([.8,0,0]));
});

test('pin all seam copies when any incident face crosses the boundary',()=>{
  const pair={...shape,positions:[...shape.positions,zero,[-1,0,0],[0,-3,0]],triangles:[[0,1,2],[3,4,5]]};
  for(const groups of [null,[0,1,2,0,4,5]]){
    const mesh=prepare({...pair,groups});
    const {selected,pinned}=select(mesh,box());
    assert.deepEqual([...selected],[1,2]);
    assert.equal(pinned,3);
    const all=box([8000,8000,8000]);
    const plan=transform(mesh,anchor,all,select(mesh,all).selected,{...edit,lift:50});
    assert.equal(plan.faces,2);
    close(plan.next[0],plan.next[3]);
    assert.equal(select(mesh,box([10,10,10])).selected.size,0);
  }
  assert.throws(()=>prepare({...pair,groups:[1,1,2,1,3,4]}),/seam/);
  assert.throws(()=>prepare({...pair,groups:[0,1,2,0,4,99]}),/seam/);
});

test('world and local XYZ transforms use the snapshot and the inverse linear map',()=>{
  // Local X becomes world +Y * 2, local Y becomes world -X * 3.
  const mesh=prepare({...shape,world:[0,2,0,0,-3,0,0,0,0,0,4,0,7,8,9,1]});
  const a={...anchor,center:[7,8,9]};
  const b=makeBox(a,{size:[20000,20000,20000],offset:zero,tilt:zero});
  const apply=params=>transform(mesh,a,b,select(mesh,b).selected,{...edit,...params});
  close(apply({shift:[300,0,0],lift:400}).moves[0][1],[0,-.1,.1]);
  close(apply({shift:[300,0,0],space:'local'}).next[0],[7,8.6,9]);
  close(apply({turn:[0,0,90],scale:[1,2,1]}).next[1],[3,8,9]);
  close(apply({turn:[0,0,90],scale:[2,1,1],space:'local'}).next[1],[1,8,9]);
  close(mesh.points[1],[7,10,9]);
  assert.equal(apply({}).moves.length,0);
  assert.throws(()=>prepare({...shape,world:world.map(()=>0)}),/invalid/);
  assert.throws(()=>prepare({...shape,world:world.with(0,0)}),/singular/);
});

test('fixed box edits check exactly the affected faces and agree with a full scan',()=>{
  const mesh=prepare({world,positions:[...shape.positions,[6,0,0],[7,0,0],[6,1,0]],
    triangles:[[0,1,2],[3,4,5]]});
  const b=box(),{selected,incident}=select(mesh,b);
  assert.equal(incident.length,1);
  for(const change of [{lift:25},{shift:[90,10,0]},{scale:[.9,1,1]},{turn:[0,0,15]},{}]){
    const params={...edit,...change};
    assert.deepEqual(transform(mesh,anchor,b,selected,params,incident),transform(mesh,anchor,b,selected,params));
  }
  assert.throws(()=>transform(mesh,anchor,b,selected,{...edit,lift:2500},incident),/outside/);
});

test('reject outgoing or collapsed triangles and oversized writes without chunking',()=>{
  const mesh=prepare(shape),b=box();
  const run=(params,selected=select(mesh,b).selected)=>transform(mesh,anchor,b,selected,{...edit,...params});
  assert.throws(()=>run({shift:[1001,0,0]}),/outside/);
  assert.throws(()=>run({shift:[-1000,0,0]},new Set([1])),/degenerate/);
  assert.throws(()=>run({scale:[1,0,1]}),/parameters/);
  const positions=Array.from({length:limits.moves+2},(_,i)=>shape.positions[i%3]);
  const triangles=Array.from({length:positions.length/3},(_,i)=>[3*i,3*i+1,3*i+2]);
  const big=prepare({positions,triangles,world});
  assert.throws(()=>transform(big,anchor,b,select(big,b).selected,{...edit,lift:10}),/writeLimit/);
});

test('paged reads validate global indices, independent lengths, budgets and snapshot identity',async()=>{
  const pages=[0,2].map(offset=>({...receipt,data:{...target,world,budget:2,offset,next:offset?null:2,
    positions:shape.positions.slice(offset,offset+2),uv:[[0,0],[1,0],[0,1]].slice(offset,offset+2),
    normals:null,groups:null,triangles:shape.triangles.slice(offset),triangleCount:1,vertexCount:3}}));
  const read=(replies=pages)=>readMesh(async(cmd,args,preview,revision)=>{
    assert.equal(cmd,'page');assert.equal(preview,true);assert.equal(revision,5);
    return replies[args.offset/2];
  },target,snapshot);
  assert.equal((await read()).points.length,3);
  for(const patch of [{revision:6},{project:'elsewhere'}])await assert.rejects(read([pages[0],{...pages[1],...patch}]),/stale/);
  for(const patch of [{next:0},{next:3},{triangles:[[0,2,3]]},{vertexCount:limits.vertices+1},{groups:[1]}])
    await assert.rejects(read([{...pages[0],data:{...pages[0].data,...patch}},pages[1]]));
  await assert.rejects(read([pages[0],{...pages[1],data:{...pages[1].data,world:world.with(12,1)}}]),/stale/);
});

test('preview must bind token, revision, exact moves, face count and a single primitive',()=>{
  const args={...target,moves:[[0,[1,2,3]]]};
  const change={operation:{type:'vertexPatch',...args},faceCount:1,affected:[target]};
  const r={...receipt,command:'spatial-edit.move',changes:[change],previewToken:'test'};
  const proof=(patch={},expected=args)=>proofOf({...r,...patch},snapshot,expected,1);
  assert.equal(proof().args,args);
  for(const patch of [{previewToken:''},{inputRevision:4},{committed:true},{project:'new'}])
    assert.throws(()=>proof(patch),/stale/);
  assert.throws(()=>proof({},{...args,moves:[[0,[1,2,4]]]}),/stale/);
  for(const patch of [{faceCount:2},{affected:[target,{node:2,primitive:0}]}])
    assert.throws(()=>proof({changes:[{...change,...patch}]}),/scope/);
});
