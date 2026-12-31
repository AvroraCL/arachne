import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Box3,BufferAttribute,BufferGeometry,Float16BufferAttribute,Float32BufferAttribute,InterleavedBuffer,InterleavedBufferAttribute,Matrix4,Mesh,PerspectiveCamera,Vector3,Quaternion,Euler,Object3D} from 'three';
import {numericModelDelta,modelOrientation} from '../public/paint-modeling.mjs';
import {Raycaster,OrthographicCamera,Vector2} from 'three';
import {snapHit} from '../public/model-snap-target.mjs';
import {buildModelConnectivity,primitiveTopology,linkedEditGroups} from '../public/paint-model-topology.mjs';
import {bindMoveKernel,prepareMoveKernel} from '../public/image-move-kernel.mjs';
import {captureModelVertexPositions,createModelEditSelection,extendModelVertexBounds,fitModelBoundsGeometry,openModelAliases,openModelConnectivity,queryNearestModelElement,visitModelEditElements,weldModelPositions} from '../public/uv-selection-geometry.mjs';
import {createViewportBounds,disposeIndexedModelOverlay,indexedModelOverlay,rebuildModelGeometry,updateModelWorldBounds} from '../public/model-edit-steps.mjs';
import {depthRangeForBounds} from '../public/viewport-depth.mjs';

test.before(async()=>{
  const originalFetch=globalThis.fetch;
  try{
    const wasm=await readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
    globalThis.fetch=async()=>new Response(wasm,{headers:{'Content-Type':'application/wasm'}});
    await prepareMoveKernel();
  }finally{
    globalThis.fetch=originalFetch;
  }
});

const pivot=new Vector3(2,4,-3);
const verify=(actual,expected)=>assert.ok(actual.distanceTo(expected)<1e-9,actual.toArray().join(','));

test('numeric Blender world translation maps the three axes into the viewport',()=>{
  const matrix=numericModelDelta('translate',[1,2,3],pivot);
  verify(pivot.clone().applyMatrix4(matrix),pivot.clone().add(new Vector3(1,3,-2)));
});

test('numeric Blender world rotation and scale preserve the selected pivot',()=>{
  const offset=pivot.clone().add(new Vector3(1,2,-3));
  const rotation=numericModelDelta('rotate',[0,0,90],pivot);
  verify(pivot.clone().applyMatrix4(rotation),pivot);
  verify(pivot.clone().add(new Vector3(1,0,0)).applyMatrix4(rotation),pivot.clone().add(new Vector3(0,0,-1)));
  const scale=numericModelDelta('scale',[2,3,4],pivot);
  verify(pivot.clone().applyMatrix4(scale),pivot);
  verify(offset.applyMatrix4(scale),pivot.clone().add(new Vector3(2,8,-9)));
});

test('numeric modeling rejects non-finite, singular and out-of-range inputs',()=>{
  for(const [tool,values] of [['scale',[1,0,1]],['translate',[Infinity,0,0]],['rotate',[0,0,36001]]]){
    assert.throws(()=>numericModelDelta(tool,values,pivot),/变换数值/);
  }
});

test('local frame follows the active object including its parent, while global keeps Blender world axes',()=>{
  const parent=new Object3D(),object=new Object3D();parent.add(object);
  const conversion=new Quaternion().setFromAxisAngle(new Vector3(1,0,0),-Math.PI/2);
  const yaw=new Quaternion().setFromAxisAngle(new Vector3(0,0,1),Math.PI/2);
  parent.quaternion.copy(conversion).multiply(yaw).multiply(conversion.clone().invert());
  object.scale.set(2,3,4);object.position.set(9,8,7);
  const local=modelOrientation(object,'local'),global=modelOrientation(object,'global');
  verify(new Vector3(1,0,0).applyQuaternion(local),new Vector3(0,0,-1));
  verify(new Vector3(0,1,0).applyQuaternion(local),new Vector3(-1,0,0));
  verify(new Vector3(0,0,1).applyQuaternion(local),new Vector3(0,1,0));
  verify(new Vector3(1,0,0).applyQuaternion(global),new Vector3(1,0,0));
  assert.ok(Math.abs(local.length()-1)<1e-12);
});

test('local numeric move, rotate and scale use the same rotated basis and preserve their pivot',()=>{
  const object=new Object3D();object.rotation.y=Math.PI/2;
  const frame=modelOrientation(object,'local'),x=new Vector3(1,0,0).applyQuaternion(frame),y=new Vector3(0,1,0).applyQuaternion(frame),z=new Vector3(0,0,1).applyQuaternion(frame);
  verify(pivot.clone().applyMatrix4(numericModelDelta('translate',[2,0,0],pivot,frame)),pivot.clone().addScaledVector(x,2));
  verify(pivot.clone().add(y).applyMatrix4(numericModelDelta('rotate',[90,0,0],pivot,frame)),pivot.clone().add(z));
  verify(pivot.clone().add(x).add(y).applyMatrix4(numericModelDelta('scale',[2,1,1],pivot,frame)),pivot.clone().addScaledVector(x,2).add(y));
  for(const tool of ['rotate','scale'])verify(pivot.clone().applyMatrix4(numericModelDelta(tool,tool==='rotate'?[20,30,40]:[2,3,4],pivot,frame)),pivot);
  const other=new Object3D();other.quaternion.setFromEuler(new Euler(.3,.6,.7));
  assert.ok(modelOrientation(other,'local').angleTo(frame)>.1);
  assert.ok(modelOrientation(null,'local').angleTo(modelOrientation(object,'global'))<1e-8);
});


test('original quads select both triangles while their diagonal stays out of the edge set',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,1,1,0,0,1,0],3));
  geometry.setIndex([0,1,2,0,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[5,6,7,8],polygons:[21,21]});
  const face=topology.faces.get(21);
  assert.deepEqual([...face.triangles],[0,1,2,0,2,3]);
  assert.deepEqual([...face.edges],[0,1,1,2,2,3,3,0]);
  assert.deepEqual([...topology.edgeIndices],[0,1,1,2,2,3,3,0]);
});

test('bulk edit selection follows hit order, authored polygons and connected components', () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(21), 3));
  geometry.setIndex([0,1,2,0,2,3,4,5,6]);
  const topology = primitiveTopology(geometry, {vertices: [0,1,2,3,4,5,6], polygons: [12,12,8]});
  const connectivity = openModelConnectivity([{mesh:0,count:7,source:topology.vertices,indices:geometry.index.array}]);
  assert.equal(connectivity.select([{mesh:0,indices:[2]}]),true);
  const group = {connectivity};
  function collect(kind, filter, source = topology){
    const elements = [];
    visitModelEditElements(geometry, source, kind, filter, (vertices, id) => elements.push([id, ...vertices]));
    return elements;
  }
  assert.deepEqual(collect('vertex', {hits: [0,1,0,1,0,0,0]}), [[undefined,1],[undefined,3]]);
  try{
    assert.deepEqual(collect('face', group), [[12,0,1,2,0,2,3]]);
    assert.deepEqual(collect('edge', group), [[undefined,0,1],[undefined,1,2],[undefined,2,3],[undefined,3,0]]);
  }finally{connectivity.dispose();}
  assert.deepEqual(collect('face', {hits: [0,1]}, topology), [[8,4,5,6]]);
  assert.deepEqual(collect('edge', {hits: [0,0,0,0,0,1,0,0,0]}, null), [[undefined,3,0]]);
  assert.deepEqual(collect('face', {hits: [0,1,0]}, null), [[1,0,2,3]]);
  geometry.setIndex(null);
  assert.deepEqual(collect('edge', {hits: [0,0,1,0,0,0]}, null), [[undefined,2,0]]);
});

test('authored face batches preserve IDs and keep visitor rows stable across topology changes',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(new Float32Array(21),3));
  geometry.setIndex([0,1,2,0,2,3,4,5,6]);
  const topology=primitiveTopology(geometry,{vertices:[7,6,5,4,3,2,1],polygons:[19,19,4]});
  const selected=createModelEditSelection((...row)=>row);
  try{
    selected.apply(geometry,topology,'face',{hits:[0,1]},'add',3,9,topology.vertices);
    selected.apply(geometry,topology,'face',{},'extend',3,9);
    assert.deepEqual([...selected.packed()],[3,2,4,0,3,2,19,0]);
    const visited=[];
    visitModelEditElements(geometry,topology,'face',{},(indices,id)=>{
      visited.push([id,...indices]);
      topology.faces.clear();
    });
    assert.deepEqual(visited,[[19,0,1,2,0,2,3],[4,4,5,6]]);
  }finally{selected.dispose();}
});

test('marquee batches deduplicate material aliases and finalize partial hits before another action',()=>{
  const g=new BufferGeometry();
  g.setAttribute('position',new Float32BufferAttribute(new Float32Array(12),3));
  const selection=createModelEditSelection((...item)=>item);
  const sources=[[2,4,6,8],[6,2,9,1]];
  const apply=(mesh,action,hits)=>selection.apply(g,null,'vertex',{hits},action,mesh,10,sources[mesh]);
  try{
    apply(0,'add',[1,1,1,0]);
    selection.batchBox('toggle',()=>{
      apply(0,'toggle',[1,0,1,0]);
      apply(1,'toggle',[1,1,1,1]);
    });
    assert.deepEqual([...selection.values()],[[0,0,1,0],[1,0,2,0],[1,0,3,0]]);
    assert.throws(()=>selection.batchBox('intersect',()=>{
      apply(1,'intersect',[0,0,1,0]);
      throw Error('interrupted');
    }),/interrupted/);
    assert.equal(selection.size,3);
    assert.throws(()=>selection.batchBox('subtract',()=>{
      apply(1,'subtract',[0,0,1,0]);
      throw Error('interrupted');
    }),/interrupted/);
    assert.deepEqual([...selection.values()],[[0,0,1,0],[1,0,3,0]]);
    selection.batchBox('toggle',()=>apply(1,'toggle',[0,0,1,1]));
    assert.deepEqual([...selection.values()],[[0,0,1,0],[1,0,2,0]]);
  }finally{selection.dispose();}
});

test('edit keys follow owner changes without resolving vertex arrays',()=>{
  const selection=createModelEditSelection(()=>assert.fail('key queries must stay lazy'));
  const select=mesh=>selection.addRows(mesh,mesh,'vertex',[0],{vertices:[12]});
  try{
    select(3);
    const first=selection.key();
    assert.equal(selection.key(),first);
    select(4);
    assert.notEqual(selection.key(),first);
    selection.retain([4]);
    assert.equal(selection.size,1);
    assert.notEqual(selection.key(),first);
    selection.clear();
    assert.equal(selection.key(),'0');
    select(3);
    assert.equal(selection.key(),first);
  }finally{selection.dispose();}
});

test('owner snapshots retain order and restore sequential toggles across material aliases',()=>{
  const selection=createModelEditSelection((...item)=>item);
  const owners=[7,9,7,12];
  const topology={vertices:[20,21,22,23]};
  try{
    selection.addRows(0,7,'edge',[3,1,2,1],topology);
    selection.addRows(1,9,'vertex',[1,0],topology);
    selection.addRows(2,7,'edge',[1,0],topology);
    const groups=selection.packedByOwner(owners);
    assert.equal(groups.has(12),false);
    assert.deepEqual([...groups.get(7)],[0,1,3,1,0,1,2,1,2,1,1,0]);
    assert.deepEqual([...groups.get(9)],[1,0,1,0,1,0,0,0]);
    assert.notEqual(groups.get(7).buffer,groups.get(9).buffer);
    selection.clear();
    selection.addRows(1,9,'vertex',groups.get(9),topology,null,{restore:true});
    selection.addRows(0,7,'edge',groups.get(7).subarray(0,8),topology,null,{restore:true});
    selection.addRows(2,7,'edge',[2,1,1,3,2,1,0,3,2,1,3,1],topology,null,{restore:true});
    assert.deepEqual([...selection.values()],[[1,0,1,0],[1,0,0,0],[0,1,2,1],[2,1,0,3],[2,1,3,1]]);
    assert.throws(()=>selection.addRows(0,7,'edge',[1,0],topology,null,{restore:true}));
    assert.deepEqual(selection.last(),[2,1,3,1]);
  }finally{selection.dispose();}
});

test('active picks stay lazy across mixed face, edge and vertex runs',()=>{
  const meshes=[{},{}],calls=[];
  const selection=createModelEditSelection((mesh,kind,a,b)=>{
    calls.push(kind);
    const indices=kind===0?[a]:kind===1?[a,b]:kind===2?[0,1,2,0,2,3]:[a,a+1,a+2];
    return {mesh:meshes[mesh],indices};
  },null,row=>row.length===1?'vertex':row.length===2?'edge':'face',meshes);
  try{
    selection.addRows(0,1,'edge',[1,2,2,3]);
    selection.pick(0,1,2,7,0,null,null,null,null,7);
    selection.pick(0,1,3,8,0,null,null,null,null,8);
    selection.addRows(1,2,'vertex',[5,3]);
    const active=selection.last();
    assert.deepEqual(active,{mesh:meshes[1],indices:[3]});
    assert.equal(selection.last(),active);
    assert.deepEqual(calls,[0]);
    assert.deepEqual(selection.runs().map(({kind,indices})=>[kind,...indices]),[
      ['edge',1,2,2,3],['face',0,1,2,0,2,3,8,9,10],['vertex',5,3]
    ]);
    assert.deepEqual(calls,[0,2,3]);
    assert.equal([...selection.values()].at(-1),active);
    selection.retain([0]);
    assert.deepEqual(selection.last().indices,[8,9,10]);
    selection.clear();
    assert.equal(selection.last(),undefined);
  }finally{selection.dispose();}
});

test('compact mesh runs read vertex and edge records without expanding every pick',()=>{
  const meshes=[{},{}];
  let resolved=0;
  const selection=createModelEditSelection((mesh,kind,a,b)=>{
    resolved++;
    return {mesh:meshes[mesh],indices:kind===0?[a]:kind===1?[a,b]:[a,a+1,a+2]};
  },runs=>runs.map(({mesh,indices})=>({mesh:meshes.indexOf(mesh),vertices:Array.from(indices)})),
    row=>row.length===1?'vertex':row.length===2?'edge':'face',meshes);
  try{
    selection.addRows(0,9,'edge',[2,1,3,4]);
    selection.addRows(1,9,'vertex',[7,3]);
    const runs=selection.runs();
    assert.deepEqual(runs.map(({mesh,kind,indices})=>[meshes.indexOf(mesh),kind,...indices]),[
      [0,'edge',2,1,3,4],[1,'vertex',7,3]
    ]);
    assert.deepEqual(selection.targets(),[{mesh:0,vertices:[2,1,3,4]},{mesh:1,vertices:[7,3]}]);
    assert.equal(resolved,0);
    const packed=selection.packed();
    selection.clear();
    selection.addRows(0,9,'face',[12]);
    assert.deepEqual([...selection.runs()[0].indices],[12,13,14]);
    assert.equal(resolved,1);
    assert.deepEqual([...packed.subarray(0,4)],[0,1,2,1]);
    assert.deepEqual([...runs[0].indices],[2,1,3,4]);
  }finally{selection.dispose();}
});

test('overlay runs share ordered rows with transform targets until the selection changes',()=>{
  let passed;
  const selection=createModelEditSelection((mesh,kind,a,b)=>({
    mesh,indices:kind===0?[a]:kind===1?[a,b]:Uint32Array.of(a,a+1,a+2)
  }),runs=>{passed=runs;return [];},indices=>indices.length);
  try{
    selection.addRows(0,9,'vertex',[1,2]);
    selection.addRows(0,9,'edge',[1,3,4,2]);
    selection.addRows(0,9,'face',[3,8]);
    selection.addRows(1,9,'face',[1]);
    selection.addRows(0,9,'face',[12]);
    const runs=selection.runs();
    assert.deepEqual(runs.map(({mesh,kind,indices})=>[mesh,kind,...indices]),[
      [0,1,1,2],[0,2,1,3,4,2],[0,3,3,4,5,8,9,10],[1,3,1,2,3],[0,3,12,13,14]
    ]);
    selection.targets();
    assert.equal(runs,passed);
    selection.retain([1]);
    assert.notEqual(selection.runs(),runs);
    assert.deepEqual([...selection.runs()[0].indices],[1,2,3]);
  }finally{selection.dispose();}
});

test('edit targets belong to one selection snapshot, including seam and model changes',()=>{
  let calls=0;
  const selection=createModelEditSelection((mesh,_kind,a)=>({mesh,a}),items=>{
    calls++;
    return items.map(({mesh,a})=>({mesh,vertices:[a]}));
  });
  const add=(mesh,index)=>selection.addRows(mesh,9,'vertex',[index],{vertices:[41,41]});
  try{
    add(3,0);
    const before=selection.targets(),key=selection.key();
    before[0].vertices.push(5);
    before[0].mesh=2;
    assert.deepEqual(selection.targets(),[{mesh:3,vertices:[0]}]);
    assert.equal(calls,1);
    add(5,1);
    assert.equal(selection.key(),key);
    assert.deepEqual(selection.targets(),[{mesh:5,vertices:[1]}]);
    selection.clear();
    assert.deepEqual(selection.targets(),[]);
    add(3,0);
    assert.deepEqual(selection.targets(),[{mesh:3,vertices:[0]}]);
    selection.dispose();
    add(3,1);
    assert.deepEqual(selection.targets(),[{mesh:3,vertices:[1]}]);
    assert.equal(calls,5);
  }finally{selection.dispose();}
});

test('edit selection keeps authored aliases, local weld scopes and ordered representatives',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  const sources=[[41,42,-1],[42,41,-1]],welds=[0,1,0],owner=90;
  const topologies=sources.map(vertices=>primitiveTopology(geometry,{vertices,polygons:[17]}));
  const selection=createModelEditSelection((...item)=>item);
  const items=()=>[...selection.values()];
  function apply(mesh,kind,action,filter={},topology=null){
    selection.apply(geometry,topology,kind,filter,action,mesh,owner,sources[mesh],welds);
  }
  try{
    const edge={hits:[1,0,0]};
    apply(0,'edge','add',edge);
    const key=selection.key();
    apply(1,'edge','extend',edge);
    assert.deepEqual(items(),[[0,1,0,1]]);
    apply(1,'edge','add',edge);
    assert.deepEqual(items(),[[1,1,0,1]]);
    assert.equal(selection.key(),key);
    apply(0,'edge','subtract',edge);
    assert.equal(selection.size,0);

    // A seam can report the same authored edge from both primitives.
    for(const mesh of [0,1])apply(mesh,'edge','toggle',edge);
    selection.finishBox('toggle');
    assert.equal(selection.size,1);
    apply(1,'edge','intersect',edge);
    selection.finishBox('intersect');
    assert.equal(selection.size,1);
    selection.finishBox('intersect');
    assert.equal(selection.size,0);

    selection.pick(0,owner,0,0,0,41);
    selection.pick(0,owner,0,2,0,-1,0);
    selection.pick(1,owner,0,2,0,-1,0);
    assert.deepEqual(items(),[[0,0,0,0],[0,0,2,0],[1,0,2,0]]);
    selection.invert();
    apply(0,'vertex','invert');
    apply(1,'vertex','invert');
    selection.finishInvert();
    assert.deepEqual(items(),[[0,0,1,0]]);

    selection.clear();
    apply(0,'face','add',{},topologies[0]);
    apply(1,'face','add',{},topologies[1]);
    assert.deepEqual(items(),[[0,2,17,0],[1,2,17,0]]);
    selection.retain([1]);
    assert.deepEqual(items(),[[1,2,17,0]]);
    selection.pick(1,owner,2,17,0,undefined,undefined,undefined,undefined,17);
    assert.equal(selection.size,0);
  }finally{selection.dispose();}
});

test('Rust polygon topology keeps first face order and the last local representative at shared boundaries',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(new Float32Array(18),3));
  geometry.setIndex([0,1,2,4,3,5,4,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[10,11,12,13,10,14],polygons:[7,3,7]});
  assert.deepEqual([...topology.faces.keys()],[7,3]);
  assert.deepEqual([...topology.faces.get(7).triangles],[0,1,2,4,2,3]);
  assert.deepEqual([...topology.faces.get(7).vertices],[4,1,2,3]);
  assert.deepEqual([...topology.faces.get(7).edges],[0,1,1,2,2,3,3,4]);
  assert.deepEqual([...topology.faceOffsets],[0,4,7]);
  assert.deepEqual([...topology.faceCorners],[4,1,2,3,4,3,5]);
  assert.deepEqual([...topology.faceSpans],[2,4,3,7]);
  assert.deepEqual([...topology.faceTriangles],[0,1,2,4,2,3,4,3,5]);
  assert.deepEqual([...topology.faceBoundaries],[0,1,1,2,2,3,3,4,4,3,3,5,5,4]);
  assert.deepEqual([...topology.edgeIndices],[0,1,1,2,2,3,4,3,3,5,5,4]);
  geometry.setIndex(null);
  const unindexed=primitiveTopology(geometry,{vertices:[-1,1,2,3,3,4],polygons:[4,2]});
  assert.deepEqual([...unindexed.faces.get(2).triangles],[3,4,5]);
  assert.deepEqual([...topology.faces.get(7).edges],[0,1,1,2,2,3,3,4]);
});

test('Rust transform targets extend seams and missing local aliases without merging authored IDs',()=>{
  const aliases=openModelAliases([
    {mesh:4,count:4,source:[5,6,9,-1],weld:new Uint32Array([0,1,0,0])},
    {mesh:9,count:0},
    {mesh:8,count:3,source:[5,7,5]},
    {mesh:11,count:3,weld:new Uint32Array([0,1,0])},
  ]);
  try{
    assert.deepEqual(aliases.targets([{mesh:8,indices:[2,0]},{mesh:4,indices:[2]}]),
      [{mesh:4,vertices:[0,2]},{mesh:8,vertices:[0,2]}]);
    assert.deepEqual(aliases.targets([{mesh:4,indices:[3]}]),[{mesh:4,vertices:[0,2,3]}]);
    assert.deepEqual(aliases.targets([{mesh:11,indices:[2,1]},{mesh:4,indices:[3,0]}]),
      [{mesh:11,vertices:[0,2,1]},{mesh:4,vertices:[0,2,3]},{mesh:8,vertices:[0,2]}]);
    assert.deepEqual(aliases.targets([{mesh:4,indices:[4]},{mesh:9,indices:[0]},
      {mesh:90,indices:[0]},{mesh:8,indices:new Uint32Array([1,1])}]),
      [{mesh:8,vertices:[1]}]);
  }finally{aliases.dispose();}
});

test('legacy vertex welds preserve exact coordinates and first representatives',()=>{
  const rows=new Float32Array([
    7,0,0,0, 7,1,0,0, 7,-0,0,0, 7,1,0,0, 7,1,0,1e-7, 7,0,0,0,
  ]);
  const position=new InterleavedBufferAttribute(new InterleavedBuffer(rows,4),3,1);
  assert.deepEqual([...weldModelPositions(position)],[0,1,0,1,4,0]);
});

test('indexed selection preserves order, duplicates and the mesh-owned normalized attribute',()=>{
  const rows=new Int16Array([7,22000,-12000,1000, 7,14000,500,15500, 7,6000,21000,-13000]);
  const position=new InterleavedBufferAttribute(new InterleavedBuffer(rows,4),3,1,true);
  const indices=new Uint32Array([2,0,2,1]);
  const mesh=new Mesh(new BufferGeometry().setAttribute('position',position));
  mesh.geometry.computeBoundingSphere();
  const overlay=indexedModelOverlay(mesh,indices);
  assert.equal(overlay.attributes.position,position);
  assert.equal(overlay.boundingSphere,mesh.geometry.boundingSphere);
  assert.deepEqual(Array.from(overlay.index.array),[2,0,2,1]);
  let disposed=false;
  overlay.addEventListener('dispose',()=>{
    disposed=true;
    assert.equal(overlay.attributes.position,undefined);
    assert.equal(mesh.geometry.attributes.position,position);
  });
  disposeIndexedModelOverlay(overlay);
  assert.equal(disposed,true);
});

test('Rust vertex capture preserves typed values, index order and output offsets across batches',()=>{
  const count=4099,stride=5;
  for(const [Type,normalized] of [[Float32Array,false],[Float64Array,false],[Int16Array,true],[Uint32Array,true]]){
    const values=Type.from({length:count*stride},(_,i)=>i%19===0?-32768:(i-32767)/3);
    const position=new InterleavedBufferAttribute(new InterleavedBuffer(values,stride),3,1,normalized);
    const indices=Uint32Array.from({length:count+1},(_,i)=>i<count?count-i-1:1);
    const output=new Float64Array(2+indices.length*3).fill(-1),expected=output.slice();
    for(const [i,index] of indices.entries())
      expected.set([position.getX(index),position.getY(index),position.getZ(index)],2+i*3);
    assert.deepEqual(captureModelVertexPositions(position,[0,count-1]),new Float64Array([
      position.getX(0),position.getY(0),position.getZ(0),
      position.getX(count-1),position.getY(count-1),position.getZ(count-1)
    ]));
    position.getX=position.getY=position.getZ=()=>assert.fail('dense capture should be read in Rust');
    assert.equal(captureModelVertexPositions(position,indices,output,2),output);
    assert.deepEqual(output,expected);
  }
});

test('Rust linked selection joins source aliases across primitives and keeps local welds separate',()=>{
  const indexed=new Uint16Array([0,1,2,3,4,5]);
  const parts=[
    {count:7,source:[1,2,3,4,5,6,19],indices:indexed},
    {count:3,source:[3,7,8]},
    {count:6,source:[-1,50,-1,-1,51,-1],welds:[0,1,2,0,4,5],indices:indexed},
    {count:3,welds:[0,1,0]},
    {count:3,source:[7,72,7],indices:new Uint16Array(0)},
  ];
  const meshes=parts.map(({count,indices},mesh)=>{
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(new Float32Array(count*3),3));
    if(indices)geometry.setIndex(new BufferAttribute(indices,1));
    return {geometry,userData:{modelingMesh:mesh}};
  });
  const metadata=mesh=>parts[mesh.userData.modelingMesh];
  const connectivity=buildModelConnectivity(meshes,mesh=>({vertices:metadata(mesh).source}),mesh=>metadata(mesh).welds);
  const selection=createModelEditSelection((mesh,_kind,index)=>[mesh,index]);
  const apply=action=>{
    for(const {geometry,userData:{modelingMesh:mesh}} of meshes){
      const {source,welds}=parts[mesh];
      selection.apply(geometry,null,'vertex',{connectivity},action,mesh,90,source,welds);
    }
  };
  const components=[
    [[[0,0],[0,1],[0,2],[1,0],[1,1],[1,2],[4,0],[4,2]],5],
    [[[0,3],[0,4],[0,5]],3],[[[0,6]],1],
    [[[2,0],[2,1],[2,2],[2,3],[2,4],[2,5]],5],[[[3,0],[3,1],[3,2]],2],[[[4,1]],1]
  ];
  try{
    for(const [expected,representatives] of components){
      const [mesh,index]=expected[0];
      assert.equal(connectivity.select([{mesh,indices:[index,index]}]),true);
      const connected=[];
      for(const {geometry,userData:{modelingMesh:mesh}} of meshes)
        visitModelEditElements(geometry,null,'vertex',{connectivity,mesh},([index])=>connected.push([mesh,index]));
      assert.deepEqual(connected,expected);
      apply('extend');
      assert.equal(selection.size,representatives);
      apply('subtract');
      assert.equal(selection.size,0);
    }
    const compact=createModelEditSelection(()=>assert.fail('edge seeds should stay compact'),null,()=> 'edge',meshes);
    try{
      compact.addRows(0,90,'edge',[0,1,1,2,2,0,3,4],{vertices:parts[0].source});
      const group=linkedEditGroups(meshes,compact.vertexRuns(),()=>90).get(90);
      assert.equal(group.seeds.length,1);
      assert.equal(connectivity.select(group.seeds),true);
      apply('extend');
      assert.equal(selection.size,8);
      apply('subtract');
      assert.equal(selection.size,0);
    }finally{compact.dispose();}
    assert.equal(connectivity.select([{mesh:8,indices:[0]},{mesh:0,indices:[7]}]),false);
  }finally{selection.dispose();connectivity.dispose();}
  assert.equal(openModelConnectivity([{mesh:0,count:3,source:[1,2,3],indices:new Uint16Array([0,1,3])}]),null);
});

test('Rust model marquee preserves clipping, authored polygons and their boundary edges',async()=>{
  const wasm=await readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
  const {instance}=await WebAssembly.instantiate(wasm);
  const {marquee}=bindMoveKernel(instance.exports);
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,1,-1,0,0,1,0,0,0,2],3));
  geometry.setIndex([0,1,2]);
  const matrix=new Matrix4();
  const middle=[-.1,-.1,.1,.1];
  const lasso={path:[-1,-1,1,-1,1,0],bounds:[-1,-1,1,0]};
  assert.deepEqual([...marquee(geometry,null,'face',matrix,lasso)],[0]);
  const circle={path:[0,0],bounds:middle,rx:.1,ry:.1};
  assert.equal(marquee(geometry,null,'object',matrix,circle),true);
  assert.deepEqual([...marquee(geometry,null,'edge',matrix,circle)],[0,0,0]);
  const sweep={path:[-.8,0,.8,0],bounds:[-.9,-.1,.9,.1],rx:.1,ry:.1};
  assert.deepEqual([...marquee(geometry,null,'edge',matrix,sweep)],[0,1,1]);
  assert.deepEqual([...marquee(geometry,null,'vertex',matrix,middle)],[0,0,0,0]);
  assert.deepEqual([...marquee(geometry,null,'edge',matrix,middle)],[0,0,0]);
  assert.deepEqual([...marquee(geometry,null,'edge',matrix,[-.1,-1,.1,-.95])],[1,0,0]);
  assert.deepEqual([...marquee(geometry,null,'face',matrix,[-.2,-.5,.2,-.2])],[1]);
  assert.equal(marquee(geometry,null,'object',matrix,middle),true);
  assert.equal(marquee(geometry,null,'object',matrix,[.8,.8,.95,.95]),false);
  geometry.setIndex(null);
  assert.equal(marquee(geometry,null,'object',matrix,middle),true);

  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
  geometry.setIndex([0,1,2,0,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[5,6,7,8],polygons:[19,19]});
  assert.deepEqual([...marquee(geometry,topology,'face',matrix,middle)],[1]);
  assert.deepEqual([...marquee(geometry,null,'face',matrix,middle)],[0,0]);
  assert.deepEqual([...marquee(geometry,topology,'edge',matrix,middle)],[0,0,0,0]);
  assert.deepEqual([...marquee(geometry,null,'edge',matrix,middle)],[0,0,1,1,0,0]);

  const interleaved=new InterleavedBuffer(new Int16Array([9,0,0,0, 9,0,0,32767, 9,32767,0,0]),4);
  const quantized=new InterleavedBufferAttribute(interleaved,3,1,true);
  quantized.getX=quantized.getY=quantized.getZ=()=>assert.fail('quantized marquee must read the original buffer in Rust');
  geometry.setAttribute('position',quantized);
  geometry.setIndex(null);
  assert.deepEqual([...marquee(geometry,null,'vertex',new Matrix4().makeScale(1,1,2),middle)],[1,0,0]);
  const half=new Float16BufferAttribute(new Uint16Array(9),3);
  half.setXYZ(1,0,0,1);
  half.setXYZ(2,1,0,0);
  geometry.setAttribute('position',half);
  assert.deepEqual([...marquee(geometry,null,'vertex',new Matrix4().makeScale(1,1,2),middle)],[1,0,0]);
});

test('geometry snap skips moving vertices and polygon diagonals and picks the actual segment',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
  geometry.setIndex([0,1,2,0,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[0,1,2,3],polygons:[0,0]});
  const camera=new OrthographicCamera(-2,2,2,-2,.1,10),mesh=new Mesh(geometry),ray=new Raycaster();
  camera.position.set(0,0,5);camera.updateMatrixWorld();
  function get(kind,x,y,blocked){
    ray.setFromCamera(new Vector2(x/250-1,1-y/250),camera);
    const hit=ray.intersectObject(mesh)[0];
    return snapHit(kind,hit,topology,blocked,ray.ray,camera,{x,y},500,500)?.toArray()??null;
  }
  assert.deepEqual(get('vertex',373,127),[1,1,0]);
  assert.equal(get('vertex',373,127,new Set([2])),null);
  assert.equal(get('edge',250,250),null);
  assert.equal(get('midpoint',310,128,new Set([2])),null);
  assert.deepEqual(get('midpoint',310,128),[0,1,0]);
  assert.deepEqual(get('edge',312.5,128),[.5,1,0]);
  assert.deepEqual(get('face',312.5,250),[.5,0,0]);
});

test('model element picking keeps authored edge order and the 16 pixel hit radius',()=>{
  const position=new Float32BufferAttribute([-.5,-.5,0,.5,-.5,0,.5,.5,0],3);
  const matrix=new Matrix4(),camera={matrixWorldInverse:matrix,projectionMatrix:matrix};
  const pick=(indices,edge,x,y)=>queryNearestModelElement(position,Uint32Array.from(indices),edge,
    matrix,camera,{x,y},1000,800);
  assert.deepEqual(pick([0,1,2],false,266,600),[0]);
  assert.deepEqual(pick([0,1,2],false,267,600),[]);
  assert.deepEqual(pick([0,1,1,2],true,500,598),[0,1]);
  assert.deepEqual(pick([1,2,0,1],true,750,600),[1,2]);
});

test('Rust edited normals preserve indexed weighting, flat triangles and quantized storage',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,.72,0,0,0,1.2,0,0,0,.55],3));
  geometry.setIndex([0,1,2,0,3,1]);
  const compare=actual=>{
    const reference=actual.clone();
    reference.computeVertexNormals();
    rebuildModelGeometry(actual,{bounds:false,normals:true});
    assert.deepEqual(actual.attributes.normal.array,reference.attributes.normal.array);
  };
  compare(geometry);
  compare(geometry.toNonIndexed());
  geometry.setAttribute('normal',new BufferAttribute(new Int16Array(12),3,true));
  compare(geometry);
});

test('Rust mesh bounds agree with Three.js for absolute and relative morphs',()=>{
  const geometry=new BufferGeometry();
  const positions=new InterleavedBuffer(new Int16Array([9,-32768,0,0,9,0,32767,0,9,0,0,16384]),4);
  const position=new InterleavedBufferAttribute(positions,3,1,true);
  geometry.setAttribute('position',position);
  geometry.morphAttributes.position=[
    new Float32BufferAttribute([.125,-.25,.125,.25,0,0,0,0,.375],3),
    new Float32BufferAttribute([-.25,0,0,0,.5,0,0,0,-.125],3)
  ];
  position.getX=position.getY=position.getZ=()=>assert.fail('interleaved position bounds should be read in Rust');
  for(const relative of [false,true]){
    geometry.morphTargetsRelative=relative;
    const reference=geometry.clone();
    reference.computeBoundingBox();reference.computeBoundingSphere();
    rebuildModelGeometry(geometry);
    assert.deepEqual(geometry.boundingBox,reference.boundingBox);
    assert.deepEqual(geometry.boundingSphere,reference.boundingSphere);
  }
  const empty=new BufferGeometry();
  empty.setAttribute('position',new Float32BufferAttribute([],3));
  rebuildModelGeometry(empty);
  assert.equal(empty.boundingBox.isEmpty(),true);
  assert.equal(empty.boundingSphere.radius,0);
  const large=new BufferGeometry(),points=new Float32Array(4097*3);
  points.set([-.5,4,3]);points.set([1,-3,.25],4096*3);
  large.setAttribute('position',new Float32BufferAttribute(points,3));
  const largeReference=large.clone();
  largeReference.computeBoundingBox();largeReference.computeBoundingSphere();
  rebuildModelGeometry(large);
  assert.deepEqual(large.boundingBox,largeReference.boundingBox);
  assert.deepEqual(large.boundingSphere,largeReference.boundingSphere);
});

test('world mesh bounds batch preserves part order, mirrored transforms and selected vertex focus',()=>{
  const scene=new Object3D(),part=new Mesh(new BufferGeometry()),remote=new Mesh(new BufferGeometry());
  part.geometry.setAttribute('position',new Float32BufferAttribute([-1,.5,2,3,-2,1,1,4,-3],3));
  remote.geometry.setAttribute('position',new Float32BufferAttribute([1,1,1,2,2,2,3,1,2],3));
  part.scale.set(-3,2,.5);part.position.set(2,5,-2);part.rotation.set(.4,-.7,.2);
  remote.position.set(15,-2,4);
  scene.add(part,new Mesh(new BufferGeometry()),remote);scene.updateMatrixWorld(true);
  const expected=scene.children.filter(mesh=>mesh.geometry.attributes.position).map(mesh=>{
    mesh.geometry.computeBoundingBox();
    return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
  });
  const total=new Box3(),parts=updateModelWorldBounds(scene.children,total,new Float64Array());
  assert.deepEqual(total,expected[0].clone().union(expected[1]));
  assert.deepEqual(Array.from(parts),expected.flatMap(box=>[...box.min.toArray(),...box.max.toArray()]));
  assert.equal(updateModelWorldBounds(scene.children,total,parts),parts);

  const selected=new Box3(),attribute=part.geometry.attributes.position;
  const expectedVertices=[0,2].map(i=>new Vector3().fromBufferAttribute(attribute,i).applyMatrix4(part.matrixWorld));
  extendModelVertexBounds(selected,attribute,[0,2],part.matrixWorld);
  assert.deepEqual(selected,new Box3().setFromPoints(expectedVertices));
});

test('viewport bounds refresh only changed descendants and keep clipping identical to a full rebuild',()=>{
  const root=new Object3D(),stage=new Object3D(),branch=new Object3D();
  const mesh=()=>new Mesh(new BufferGeometry().setAttribute('position',new Float32BufferAttribute([0,0,0,1,1,1],3)));
  const hinge=mesh(),cover=mesh(),remote=mesh();
  root.add(stage,remote,new Mesh(new BufferGeometry()));
  stage.add(hinge,branch);branch.add(cover);
  hinge.position.set(0,0,3);
  cover.position.set(2,0,4);
  remote.position.set(-3,-1,-3);
  const total=new Box3(),expected=new Box3(),viewport=createViewportBounds(root,total);
  try{
    function compare(changed){
      viewport.update(changed);
      root.updateWorldMatrix(true,true);
      const parts=updateModelWorldBounds([hinge,cover,remote],expected,new Float64Array());
      assert.deepEqual(total,expected);
      const eye=new Vector3(.5,1.2,-6),forward=new Vector3(.1,-.1,1);
      for(const orthographic of [false,true])assert.deepEqual(viewport.depth(eye,forward,orthographic,.7),
        depthRangeForBounds(expected,eye,forward,orthographic,parts,.7));
    }
    compare();
    stage.position.set(-1,-2,-2);
    stage.scale.set(-1,.6,1.5);
    compare([stage,branch]);
    cover.geometry.setAttribute('position',new Float32BufferAttribute([-3,-2,0,1,1,2],3));
    rebuildModelGeometry(cover.geometry);
    compare([cover]);
    stage.position.set(0,0,0);stage.scale.set(1,1,1);
    compare([stage]);
  }finally{viewport.dispose();}
});

test('Rust camera fitting keeps every world box corner inside wide and narrow viewports',()=>{
  const box=new Box3(new Vector3(-5,2,-1),new Vector3(7,5,3));
  const up=new Vector3(0,1,0),direction=new Vector3(.9,.65,1);
  for(const width of [1200,360]){
    const height=640,fov=38,camera=new PerspectiveCamera(fov,width/height,.001,1000);
    const frame=fitModelBoundsGeometry(box,direction,up,width,height,fov);
    assert.deepEqual(Array.from(frame.subarray(0,3)),[1,3.5,1]);
    camera.position.fromArray(frame,3);camera.lookAt(new Vector3().fromArray(frame));camera.updateMatrixWorld(true);
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const corner=new Vector3(x,y,z).project(camera);
      assert.ok(Math.abs(corner.x)<1&&Math.abs(corner.y)<1&&Math.abs(corner.z)<1);
    }
  }
  assert.equal(fitModelBoundsGeometry(new Box3(),direction,up,1200,640,38),null);
});

test('selection modes, growth and loops follow shared polygon edges across material and UV splits',()=>{
  const parts=[];
  // A strip of four quads in different primitives. Every material has its
  // own indices but consecutive polygons share an authored edge.
  for(let mesh=0;mesh<4;mesh++){
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,1,1,0,0,1,0],3));
    geometry.setIndex([0,1,2,0,2,3]);
    const vertices=[mesh,mesh+1,mesh+11,mesh+10],polygons=[12+mesh,12+mesh];
    parts.push({mesh,topology:primitiveTopology(geometry,{vertices,polygons})});
  }
  const selection=createModelEditSelection((...item)=>item);
  function change(kind,action,count){
    assert.ok(selection.neighborhood(parts,7,kind,action));
    assert.equal(selection.size,count,kind+' → '+action);
  }
  try{
    selection.pick(1,7,0,0,0,1);
    assert.ok(selection.neighborhood(parts,7,'vertex','face',true));
    assert.equal(selection.size,2,'Ctrl selects both faces incident to the seam vertex');
    assert.ok(selection.neighborhood(parts,7,'face','edge',true));
    assert.equal(selection.size,6,'Ctrl drops frontier shared with unselected face');
    selection.clear();
    change('edge','boundary',10);
    selection.clear();
    selection.pick(1,7,2,13,0,null,null,null,null,13);
    change('face','grow',3);
    change('face','shrink',2);
    change('face','edge',7);
    change('edge','vertex',6);
    // A late invalid material must not publish the already converted faces.
    const before=selection.packed(),key=selection.key();
    const invalid=parts.map(({mesh,topology})=>mesh!==3?{mesh,topology}
      :{mesh,topology:{...topology,vertices:[3,4,14,-1]}});
    assert.equal(selection.neighborhood(invalid,7,'vertex','face'),false);
    assert.equal(selection.key(),key);
    assert.deepEqual(selection.packed(),before);
    change('vertex','face',2);
    change('face','vertex',6);
    change('vertex','edge',7);
    change('edge','face',2);
    assert.deepEqual([...selection.values()].map(r=>r[0]),[0,1]);
    selection.clear();
    selection.pick(0,7,1,0,1,0,null,1);
    change('edge','loop',4);
    change('edge','grow',9);
    change('edge','shrink',4);
    change('edge','face',0);
    selection.pick(2,7,1,0,3,2,null,12);
    change('edge','ring',5);
    change('edge','vertex',10);
    change('vertex','face',4);
    selection.clear();
    selection.pick(1,7,0,0,0,1);
    change('vertex','grow',4);
    change('vertex','shrink',1);
    change('vertex','edge',0);

    const click=(kind,action,a,b,toggle=false)=>selection.neighborhood(parts,7,kind,action,false,{a,b,toggle});
    assert.ok(click('edge','ring',2,12));
    assert.equal(selection.size,5);
    assert.ok(click('edge','ring',12,2,true));
    assert.equal(selection.size,0);
    selection.pick(8,42,1,0,1,2,null,12);
    assert.ok(click('edge','ring',2,12,true));
    assert.equal(selection.size,6,'a second owner with identical authored IDs is independent');
    assert.ok(click('edge','ring',1,11,true));
    assert.deepEqual([...selection.values()],[[8,1,0,1]]);
    assert.equal(click('edge','ring',0,14),false);
    assert.deepEqual([...selection.values()],[[8,1,0,1]],'bad seeds cannot clear other objects');
    assert.ok(click('vertex','loop',0,1));assert.equal(selection.size,5);
    assert.ok(click('vertex','loop',3,2,true));assert.equal(selection.size,0);
    assert.ok(click('face','loop',2,12));assert.equal(selection.size,4);
    assert.ok(click('face','loop',2,12,true));assert.equal(selection.size,0);
  }finally{selection.dispose();}
});

test('linked selection partitions seeds by editable object while joining all its material primitives',()=>{
  const [a,b,c,unselected]=[0,0,1,2].map((owner,mesh)=>({owner,userData:{modelingMesh:mesh}}));
  const seeds=[a,c,unselected].map(mesh=>({mesh,indices:[1,2,3]}));
  const groups=linkedEditGroups([a,b,c],seeds,mesh=>mesh.owner);
  assert.deepEqual([...groups],[
    [0,{meshes:[a,b],seeds:[{mesh:0,indices:[1,2,3]}]}],
    [1,{meshes:[c],seeds:[{mesh:2,indices:[1,2,3]}]}]
  ]);
  assert.equal(linkedEditGroups([a,b,c],seeds.slice(0,1),mesh=>mesh.owner).size,1);
});
