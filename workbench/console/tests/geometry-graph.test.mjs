import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {Float32BufferAttribute,BufferAttribute,BufferGeometry,DoubleSide,InstancedMesh,Matrix3,Matrix4,MeshBasicMaterial,Raycaster,Vector3} from 'three';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,writer,rows,worldMatrix,loadPart} from '../mesh-glb.mjs';
import {graphPlan,fromChain,makeNode} from '../public/geometry-graph.mjs';

const archive=readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const model='registration/model.glb',source=Buffer.from(unzipSync(archive,{filter:f=>f.name===model})[model]);
const {doc}=unpack(source),node=doc.nodes.findIndex(n=>n.name==='Dorsal'),cutter=doc.nodes.findIndex(n=>n.name==='Cowl');
const op=(graph,shared=false)=>({type:'geometryNodes',node,cutter,graph,shared});
const preview=(graph,geometryViewer)=>evaluateMesh(source,{operation:op(graph),preview:true,previewEncoding:'binary32',gpuInstances:true,geometryViewer});
function attach(g,type,id,params={},wires=[]){
  g.nodes.push({...makeNode(type,id,[0,300]),...params});
  for(const [from,to,input] of wires)g.links.push({from,to,input});
}
function threshold(g,to,input,column=8,value=0){
  attach(g,'value','v',{value});
  attach(g,'attribute','attr',{column});
  attach(g,'math','m',{operation:'greater'},[['attr','m','a'],['v','m','b'],['m',to,input]]);
}
test('typed ports reject cycles, disconnected output and invalid parameters',()=>{
  const g=fromChain();
  g.links[0].from='n1';
  assert.throws(()=>graphPlan(g),/循环/);
  g.links.shift();assert.throws(()=>graphPlan(g),/未连接/);
  attach(g,'value','v',{},[['v','n1','geometry']]);
  assert.throws(()=>graphPlan(g),/类型/);
  g.nodes[1].count=-1;assert.throws(()=>graphPlan(g),/数量/);
});
test('M-01 legacy chains retain placement, including seeded scatter and random variation',async()=>{
  for(const chain of [[{type:'line',count:2,x:5,y:0,z:0},{type:'scatter',count:3,seed:42}],
    [{type:'scatter',count:5,seed:77},{type:'randomize',seed:11,angle:30,scale:.2}],
    [{type:'line',count:3,x:5,y:10,z:120},{type:'ring',count:4,radius:200},{type:'transform',x:30,y:10,z:0,angle:25,scale:1.2}]]){
    const a=await preview(chain),b=await preview(fromChain(chain));
    const old=a.visibleParts[0].packed.matrices,next=b.visibleParts[0].packed.matrices;
    assert.equal(old.length,next.length);
    old.forEach((v,i)=>assert.ok(Math.abs(v-next[i])<1e-6));
  }
});
test('M-01 branch, join, preview-only viewer and shared instance replay',async()=>{
  const g=fromChain([{type:'line',count:3},{type:'join'}]);
  attach(g,'transform','t',{rx:30,ry:45,angle:15,sx:2,sy:3,sz:.4},[['n0','t','geometry'],['t','n2','other']]);
  const mid=await preview(g,'n1'),end=await preview(g);
  assert.equal(mid.visibleParts[0].packed.matrices.length,48);
  assert.equal(end.visibleParts[0].packed.matrices.length,64);
  assert.equal(end.geometryDebug.nodes.find(i=>i.id==='n2').instances,4);
  const save=await evaluateMesh(source,{operation:op(g,true),geometryViewer:'n1'});
  assert.equal(unpack(save.bytes).doc.nodes.length,doc.nodes.length+3);
  assert.equal(save.faceCount,end.faceCount);
  assert.equal(meshHistory(save.bytes)[0].graph.version,2);
  assert.equal((await evaluateMesh(save.bytes,{operation:op(g,true),index:0})).faceCount,end.faceCount);
});
test('M-01 attribute mask, alignment and minimum distance are deterministic',async()=>{
  const g=fromChain([{type:'scatter',count:800,seed:17,minDistance:20,align:true}]);
  threshold(g,'n1','density',5,0);
  const a=await preview(g),b=await preview(g);
  const matrices=a.visibleParts[0].packed.matrices;
  assert.deepEqual(matrices,b.visibleParts[0].packed.matrices);
  assert.ok(matrices.length>16&&matrices.length<800*16);
  assert.equal(a.geometryDebug.nodes[1].domain,'surface');
  const plain=structuredClone(g);plain.nodes[1].align=false;
  assert.notDeepEqual(matrices,(await preview(plain)).visibleParts[0].packed.matrices);
});
test('M-01 instance field, vertex displacement, face extrusion and subdivision',async()=>{
  const g=fromChain([{type:'line',count:2},{type:'transform',sx:2},{type:'offset',mm:.3},{type:'extrude',mm:.4},{type:'subdivide'}]);
  threshold(g,'n2','selection');
  attach(g,'attribute','uv',{column:6},[['uv','n3','factor']]);
  attach(g,'attribute','faceIndex',{column:8});
  attach(g,'value','limit',{value:1});
  attach(g,'math','select',{operation:'less'},[['faceIndex','select','a'],['limit','select','b'],['select','n4','selection']]);
  const p=await preview(g),info=p.geometryDebug.nodes;
  assert.deepEqual(info.slice(2,5).map(n=>n.domain),['instance','vertex','face']);
  assert.deepEqual(info[2].samples.map(r=>r[1]),[0,1]);
  assert.ok(info[4].faces>info[3].faces&&info[5].faces>info[4].faces);
  const save=await evaluateMesh(source,{operation:op(g)});
  assert.equal(save.faceCount,p.faceCount);
});
test('M-01 Boolean uses an independent graph branch as cutter',async()=>{
  const g=fromChain([{type:'boolean'}]);
  attach(g,'transform','t',{x:3,z:3,y:3},[['n0','t','geometry'],['t','n1','tool']]);
  const p=await preview(g);
  assert.notEqual(p.geometryDebug.nodes[0].faces,p.geometryDebug.nodes.at(-1).faces);
  assert.equal((await evaluateMesh(source,{operation:op(g)})).faceCount,p.faceCount);
});

test('M-01 preview disconnected upstream geometry without authorizing a partial save',async()=>{
  const g=fromChain();g.links.pop();
  const p=await preview(g,'n1');
  const {tables}=p.geometryDebug.nodes.at(-1);
  assert.equal(tables[1].samples.length,8);
  assert.equal(tables[2].domain,'face');
  await assert.rejects(()=>evaluateMesh(source,{operation:op(g),geometryViewer:'n1'}),/未连接/);
});

test('M-01 independent topology branches merge without mutating the original cage',async()=>{
  const g=fromChain([{type:'subdivide'},{type:'join'}]);
  g.links.push({from:'n0',to:'n2',input:'other'});
  const a=await preview(g),b=await preview(g,'n0');
  const info=a.geometryDebug.nodes;
  assert.equal(info[2].faces,info[1].faces+info[0].faces);
  assert.equal(info[0].faces,b.faceCount);
  assert.equal(info[2].instances,1);
  const save=await evaluateMesh(source,{operation:op(g)});
  assert.equal(a.faceCount,save.faceCount);
  const again=await evaluateMesh(save.bytes,{operation:op(g),index:0});
  assert.equal(again.faceCount,save.faceCount);
});

test('M-01 cached instance matrices remain independent and match saved reflected objects',async()=>{
  const {doc:scene,bin}=unpack(source),target=scene.nodes[node];
  delete target.matrix;
  target.scale=[-1.5,.75,2];
  const bytes=writer(scene,bin).finish(),world=worldMatrix(scene,node);
  const graph=fromChain([{type:'scatter',count:16,align:true,seed:17},
    {type:'ring',count:3,radius:120},{type:'randomize',angle:27,scale:.15,seed:4}]);
  const session={},operation=op(graph,true);
  const run=()=>evaluateMesh(bytes,{operation,preview:true,previewEncoding:'binary32',gpuInstances:true},null,session);
  const preview=await run(),matrices=preview.visibleParts[0].packed.matrices.slice();
  preview.visibleParts[0].packed.matrices.fill(0);
  const cached=await run();
  assert.ok(cached.geometryDebug.nodes.some(n=>n.cached));
  assert.deepEqual(cached.visibleParts[0].packed.matrices,matrices);
  const saved=unpack((await evaluateMesh(bytes,{operation})).bytes).doc;
  assert.equal(matrices.length,48*16);
  for(let i=0;i<48;i++){
    const expected=world.clone().multiply(world.clone().fromArray(matrices,16*i));
    const result=worldMatrix(saved,i?scene.nodes.length+i-1:node);
    result.elements.forEach((v,j)=>assert.ok(Math.abs(v-expected.elements[j])<=2e-6*Math.max(1,Math.abs(v))));
  }
});

test('reflected multi-material previews preserve instance picks, normals and slot identities',async()=>{
  const input=unpack(await primitiveGlb('cube')),out=writer(input.doc,input.bin);
  const scene=input.doc,mesh=scene.meshes[0],part=mesh.primitives[0];
  scene.nodes[0].scale=[-1.5,.75,2];
  scene.materials.push({name:'Secondary'});
  const indices=rows(input,part.indices,'SCALAR',true);
  mesh.primitives=[0,1].map(material=>({...part,material,
    indices:out.attribute(indices.slice(18*material,18*material+18),'SCALAR',5125),
    extras:{arachneFaceGroups:[0,0,1,1,2,2]}}));
  const bytes=out.finish(),world=worldMatrix(scene,0);
  const operation={type:'geometryNodes',node:0,primitive:0,shared:true,
    graph:fromChain([{type:'line',count:4,x:5000,y:0,z:0}])};
  const {visibleParts}=await evaluateMesh(bytes,{operation,preview:true,previewEncoding:'binary32',gpuInstances:true});
  assert.deepEqual(visibleParts.map(p=>[p.node,p.primitive,p.materialName]),[[0,0,scene.materials[0].name],[0,1,'Secondary']]);
  for(const {packed} of visibleParts){
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new BufferAttribute(packed.positions,3));
    geometry.setAttribute('normal',new BufferAttribute(packed.normals,3));
    geometry.setIndex(new BufferAttribute(packed.indices,1));
    const group=new InstancedMesh(geometry,new MeshBasicMaterial({side:DoubleSide}),4);
    group.instanceMatrix.array.set(packed.matrices);
    group.matrixWorld.copy(world);
    const normal=new Vector3().fromArray(packed.normals,3*packed.indices[0]);
    const center=new Vector3();
    for(const id of packed.indices.subarray(0,3))center.add(new Vector3().fromArray(packed.positions,3*id));
    center.divideScalar(3);
    for(let i=0;i<4;i++){
      const matrix=world.clone().multiply(new Matrix4().fromArray(packed.matrices,16*i));
      const axis=normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(matrix));
      const origin=center.clone().applyMatrix4(matrix).addScaledVector(axis,.25);
      const [hit]=new Raycaster(origin,axis.negate(),0,.5).intersectObject(group);
      assert.equal(hit.instanceId,i);
      assert.ok(hit.face.normal.dot(normal)>.99999);
    }
  }
});

test('M-01 scatter spacing is measured in world millimetres',async()=>{
  const g=fromChain([{type:'scatter',count:320,seed:1,minDistance:35}]);
  const p=await preview(g),packed=p.visibleParts[0].packed.matrices;
  const world=worldMatrix(doc,node);
  const points=[];
  for(let i=0;i<packed.length;i+=16){
    const m=world.clone().multiply(world.clone().fromArray(packed,i));
    const point=m.elements.slice(12,15);
    for(const q of points)assert.ok(Math.hypot(...q.map((x,j)=>point[j]-x))>=.035-1e-6);
    points.push(point);
  }
  assert.ok(points.length>1&&points.length<320);
});

function withPath(type){
  const g=fromChain([{type}]);
  attach(g,'curve','path',{mode:'poly',points:'0,0,0; 0,0,10; 0,0,400'});
  attach(g,'resample','uniform',{count:5},[['path','uniform','curve'],['uniform','n1','curve']]);
  if(type==='curveMesh')attach(g,'profile','section',{shape:'rectangle'},[['section','n1','profile']]);
  return g;
}
test('M-01 path follows equal distances and creates closed rectangular and elliptic sweeps',async()=>{
  const g=withPath('curveArray'),p=await preview(g);
  const {matrices}=p.visibleParts[0].packed;
  assert.equal(matrices.length,80);
  for(let i=1;i<5;i++)assert.ok(Math.abs(matrices[i*16+13]-matrices[13]-i*.1)<1e-6);
  const sweep=withPath('curveMesh');
  for(const shape of ['rectangle','ellipse']){
    sweep.nodes.at(-1).shape=shape;
    if(shape==='ellipse')Object.assign(sweep.nodes[3],makeNode('curve','path',[0,0]));
    const next=await preview(sweep),save=await evaluateMesh(source,{operation:op(sweep)});
    assert.equal(next.faceCount,shape==='rectangle'?18:50);
    assert.equal(save.faceCount,next.faceCount);
    assert.equal((await evaluateMesh(save.bytes,{operation:op(sweep),index:0})).faceCount,next.faceCount);
  }
});
test('M-01 vector components, comparisons, remapping, noise and switching drive instance scale',async()=>{
  const g=fromChain([{type:'line',count:4},{type:'transform'}]);
  attach(g,'vector','a',{source:'position'});
  attach(g,'vector','b',{x:1,z:0});
  attach(g,'vectorMath','dot',{operation:'dot'},[['a','dot','a'],['b','dot','b']]);
  attach(g,'component','x',{},[['dot','x','input']]);
  attach(g,'noise','noise',{frequency:.006,seed:47},[['a','noise','input']]);
  attach(g,'remap','map',{start:2,end:4},[['noise','map','input']]);
  attach(g,'value','one',{value:1});
  attach(g,'math','test',{operation:'greaterEqual'},[['x','test','a'],['one','test','b']]);
  attach(g,'switch','if',{},[['test','if','condition'],['map','if','yes'],['one','if','no'],['if','n2','factor']]);
  const a=(await preview(g)).geometryDebug.nodes[2].samples.map(s=>s[1]);
  assert.equal(a[0],1);assert.ok(a.slice(1).every(v=>v>=2&&v<=4));assert.notEqual(a[1],a[2]);
  assert.deepEqual((await preview(g)).geometryDebug.nodes[2].samples.map(s=>s[1]),a);
});

import {packGroup,unpackGroup,groupParameters} from '../public/geometry-groups.mjs';
test('M-01 grouped parameters survive nesting, JSON reuse and ungrouping',async()=>{
  const g=fromChain([{type:'line',count:2},{type:'transform',angle:15},{type:'ring',count:4}]);
  const first=await preview(g);
  packGroup(g,new Set(['n1','n2']),'inner');
  const outer=packGroup(g,new Set(['inner','n3']),'outer');
  assert.deepEqual((await preview(g)).visibleParts[0].packed.matrices,first.visibleParts[0].packed.matrices);
  outer.published=['inner/n1/count'];
  const asset=JSON.parse(JSON.stringify(g)),group=asset.nodes.find(n=>n.type==='group');
  const [p]=groupParameters(group);p.node[p.key]=3;
  const save=await evaluateMesh(source,{operation:op(asset,true)});
  assert.equal(unpack(save.bytes).doc.nodes.length,doc.nodes.length+11);
  let seq=0;
  unpackGroup(asset,group,()=> 'split'+ ++seq);
  const next=await preview(asset);
  assert.equal(next.visibleParts[0].packed.matrices.length,12*16);
  assert.equal(next.faceCount,save.faceCount);
});

test('M-01 face field splits slots, writes UV and preserves named streams on reopen',async()=>{
  const original=loadPart(unpack(source),node);
  const target=doc.materials.findIndex((m,i)=>m.name&&i!==original.material);
  const g=fromChain([{type:'store'},{type:'material',material:doc.materials[target].name},{type:'uv',plane:'xz',u:.25}]);
  threshold(g,'n1','value',8,5);
  attach(g,'named','read',{},[['read','n2','selection'],['read','n3','v']]);
  const p=await preview(g);
  assert.equal(p.visibleParts.length,2);
  const save=await evaluateMesh(source,{operation:op(g)}),file=unpack(save.bytes);
  const parts=[loadPart(file,node,0),loadPart(file,node,1)];
  assert.deepEqual(parts.map(m=>m.material),[original.material,target]);
  assert.equal(parts[0].faces.size,6);
  assert.equal(parts[1].faces.size,original.faces.size-6);
  for(const [i,m] of parts.entries())for(const face of m.faces.values())for(const c of face){
    assert.equal(c.extra._ARACHNE_776569676874[0],i);
    assert.equal(c.uv.y,i);
  }
  const joined=fromChain([{type:'material',material:doc.materials[target].name},{type:'join'}]);
  joined.links.push({from:'n0',to:'n2',input:'other'});
  assert.equal((await preview(joined)).visibleParts.length,2);
});

test('M-01 live graph reuses upstream cages and invalidates linked fields, rewires and revisions',async()=>{
  const g=fromChain([{type:'offset'},{type:'line',count:6},{type:'material',material:doc.materials[0].name}]);
  threshold(g,'n1','factor',8,5);
  const session={};
  const run=async(bytes=source)=>evaluateMesh(bytes,{operation:op(g),preview:true,previewEncoding:'binary32',gpuInstances:true},null,session);
  const hits=r=>r.geometryDebug.nodes.filter(n=>n.cached).map(n=>n.id);
  const first=await run();
  assert.deepEqual(hits(first),[]);
  assert.equal(first.visibleParts[0].packed.matrices.length,96);
  g.nodes[1].position[0]+=30;g.nodes[2].count=4;
  const changed=await run();
  assert.deepEqual(hits(changed),['n0','n1']);
  assert.deepEqual(changed.visibleParts,(await preview(g)).visibleParts);
  g.nodes.find(n=>n.id==='v').value=12;
  const field=await run();
  assert.deepEqual(hits(field),['n0']);
  assert.deepEqual(field.visibleParts,(await preview(g)).visibleParts);
  g.links.find(l=>l.input==='factor').from='v';
  assert.deepEqual(hits(await run()),['n0']);
  assert.deepEqual(hits(await run(Buffer.from(source))),[]);
  assert.deepEqual((await run()).visibleParts,(await preview(g)).visibleParts);
});

test('M-01 large noise field keeps sample order across parallel chunks and an uneven tail',async()=>{
  const {availableParallelism}=await import('node:os');
  const {geometryGraph}=await import('../public/uv-selection-geometry.mjs');
  const {sampleFields}=await import('../geometry-field-runner.mjs');
  const g=fromChain([{type:'line',count:33013,x:1},{type:'transform'}]);
  attach(g,'vector','pos',{source:'position'});
  attach(g,'noise','noise',{},[['pos','noise','input']]);
  attach(g,'remap','map',{start:1,end:3},[['noise','map','input'],['map','n2','factor']]);
  const request={operation:op(g,true),preview:true,previewEncoding:'binary32',gpuInstances:true};
  const result=await evaluateMesh(source,request);
  if(availableParallelism()>1)assert.equal(result.geometryDebug.nodes[2].parallel,true);
  const matrices=result.visibleParts[0].packed.matrices;
  assert.equal(matrices.length,33013*16);
  const samples=Array.from({length:33013},(_,i)=>[i,0,0,0,0,1,0,0,i]);
  const {fieldCode}=await import('../public/geometry-graph.mjs');
  const field=fieldCode(graphPlan(g),'map');
  const packed=await sampleFields(field,samples,null,{});
  for(let i=0;i<samples.length;i+=8192){
    const expected=geometryGraph({op:'fields',field,samples:samples.slice(i,i+8192)});
    assert.deepEqual(Array.from(packed.slice(i,i+8192)),expected);
  }
  for(const i of [0,8191,8192,16383,16384,33012])assert.ok(Math.abs(matrices[i*16]-packed[i])<1e-5);
});

test('M-01 dense fields preserve sample order and bounded noise error on the native path',async()=>{
  const {sampleFields}=await import('../geometry-field-runner.mjs');
  const rows=Array.from({length:65539},(_,i)=>[(i%203)/23,-(i%29)/17,0,0,0,1,0,0,i]);
  const field=[{type:'vector',source:'position',x:0,y:0,z:0},
    ...Array.from({length:16},(_,i)=>({type:'noise',input:i,frequency:0.75,seed:42+i})),
    {type:'remap',input:16,low:0,high:1,start:1,end:2,clamp:true}];
  const previous=process.env.ARACHNE_GPU_FIELDS;
  try{
    process.env.ARACHNE_GPU_FIELDS='0';
    const reference=await sampleFields(field,rows,null,{});
    process.env.ARACHNE_GPU_FIELDS='1';
    const info={},values=await sampleFields(field,rows,null,info);
    assert.ok(['cpu','gpu'].includes(info.fieldBackend));
    assert.equal(values.length,reference.length);
    for(let i=0;i<values.length;i++)assert.ok(Math.abs(values[i]-reference[i])<1e-5);
  }finally{
    if(previous===undefined)delete process.env.ARACHNE_GPU_FIELDS;
    else process.env.ARACHNE_GPU_FIELDS=previous;
  }
});

test('M-01 interpolate surface normals and UVs from another object and accept a geometry reference',async()=>{
  for(const channel of ['uv','normal']){
    const graph=fromChain([{type:'transfer',channel}]);
    const next=unpack((await evaluateMesh(source,{operation:op(graph)})).bytes);
    const before=loadPart(unpack(source),node,0),after=loadPart(next,node,0);
    const vectors=m=>[...m.faces.values()].flat().map(c=>c[channel==='normal'?'n':'uv'].toArray());
    assert.notDeepEqual(vectors(before),vectors(after));
    assert.ok(vectors(after).flat().every(Number.isFinite));
  }
  const graph=fromChain([{type:'store',domain:'corner'},{type:'transfer',channel:'named'}]);
  attach(graph,'value','v',{value:.75},[['v','n1','value']]);
  graph.links.push({from:'n1',to:'n2',input:'reference'});
  const res=unpack((await evaluateMesh(source,{operation:op(graph)})).bytes);
  const a=res.doc.meshes[res.doc.nodes[node].mesh].primitives[0].attributes;
  assert.ok(Object.keys(a).some(k=>k.startsWith('_ARACHNE_')));
});

test('M-01 Dorsal transfers rest-space skin to Cowl without dropping influences',async()=>{
  const {manageWeights}=await import('../public/skin-weights.mjs');
  const file=unpack(source);
  function surface(id){
    const prim=doc.meshes[doc.nodes[id].mesh].primitives[0];
    const geometry=new BufferGeometry().setAttribute('position',new Float32BufferAttribute(rows(file,prim.attributes.POSITION,'VEC3').flat(),3));
    if(prim.indices!=null)geometry.setIndex(rows(file,prim.indices,'SCALAR').flat());
    return {geometry,matrixWorld:worldMatrix(doc,id)};
  }
  const a=surface(node),b=surface(cutter);
  const bones=[{object:'Dorsal',weight:.4},{object:'Dorsal',weight:.6}];
  const transferred=manageWeights(bones,'Dorsal',[a],{action:'transfer',surface:true,target:'Cowl'},[b]);
  for(let i=0;i<b.geometry.attributes.position.count;i++){
    assert.ok(Math.abs(transferred[0].bindings.Cowl.weights[i]-.4)<1e-6);
    assert.ok(Math.abs(transferred[1].bindings.Cowl.weights[i]-.6)<1e-6);
  }
});

test('M-01 repeat zones replay the same operations, support zero and reject excessive nested work',async()=>{
  const step={type:'transform',x:12},graph=fromChain([step]);
  const zone=packGroup(graph,new Set(['n1']),'loop');
  Object.assign(zone,{zone:'repeat',iterations:4});
  const output=async g=>{
    const file=unpack((await evaluateMesh(source,{operation:op(g)})).bytes);
    // The two modifier histories differ. Compare all emitted vertex streams.
    return Buffer.from(file.bin);
  };
  const repeated=await output(graph);
  assert.ok(repeated.equals(await output(fromChain(Array(4).fill(step)))));
  zone.iterations=0;
  assert.ok((await output(graph)).equals(await output(fromChain([]))));
  zone.iterations=4096;
  const nested=packGroup(graph,new Set(['loop']),'outside');
  Object.assign(nested,{zone:'repeat',iterations:4});
  assert.throws(()=>graphPlan(graph),/8192/);
});
test('M-01 simulation feedback per substep, rewind and named attribute lifecycle',async()=>{
  const graph=fromChain([{type:'store',name:'age',domain:'vertex'}]);
  attach(graph,'named','last',{name:'age'},[['last','sum','a']]);
  attach(graph,'zoneValue','dt',{source:'delta'},[['dt','sum','b']]);
  attach(graph,'math','sum',{operation:'add'},[['sum','n1','value']]);
  const zone=packGroup(graph,new Set(['n1']),'sim');
  Object.assign(zone,{zone:'simulation',start:1,frame:4,fps:24,substeps:2});
  const sample=async()=>{
    const result=await evaluateMesh(source,{operation:op(JSON.parse(JSON.stringify(graph)))});
    const part=loadPart(unpack(result.bytes),node,0);
    return [...part.faces.values()][0][0].extra;
  };
  const first=await sample();
  assert.ok(Math.abs(first._ARACHNE_616765[0]-.125)<1e-6);
  zone.frame=2;
  assert.ok(Math.abs((await sample())._ARACHNE_616765[0]-1/24)<1e-6);
  zone.frame=4;
  assert.deepEqual(await sample(),first);
  const after=(type,id,params)=>{
    const wire=graph.links.find(l=>l.to==='n2');
    attach(graph,type,id,params,[[wire.from,id,'geometry']]);wire.from=id;
  };
  after('renameAttribute','rename',{name:'age',destination:'t'});
  assert.ok((await sample())._ARACHNE_74);
  after('removeAttribute','remove',{name:'t'});
  assert.equal((await sample())?._ARACHNE_74,undefined);
});
test('M-01 simulation previews only reuse forward steps with identical settings',async()=>{
  const graph=fromChain([{type:'transform',x:1}]),session={};
  const zone=packGroup(graph,new Set(['n1']),'sim');
  Object.assign(zone,{zone:'simulation',frame:5,start:1,substeps:2,fps:24});
  const run=cache=>evaluateMesh(source,{operation:op(graph),preview:true,previewEncoding:'binary32',gpuInstances:true},null,cache);
  const debug=r=>r.geometryDebug.nodes.find(n=>n.id==='sim');
  await run(session);
  zone.frame=6;
  const next=await run(session);
  assert.equal(debug(next).resumed,8);
  assert.deepEqual(next.visibleParts,(await run({})).visibleParts);
  zone.frame=2;
  assert.equal(debug(await run(session)).resumed,undefined);
  zone.frame=7;zone.fps=30;
  assert.equal(debug(await run(session)).resumed,undefined);
});
