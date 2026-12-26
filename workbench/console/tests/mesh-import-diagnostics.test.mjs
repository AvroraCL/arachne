import test from 'node:test';
import assert from 'node:assert/strict';
import {boundary,loadPart,unpack,writer} from '../mesh-glb.mjs';
import {inspectObject} from '../mesh-inspection.mjs';

function noBinary(part){
  return {doc:{nodes:[{mesh:0}],meshes:[{primitives:[part]}]}};
}

test('mesh edit reports the specific prerequisite before reading accessors',()=>{
  const tri={attributes:{POSITION:0,TEXCOORD_0:1}};
  assert.throws(()=>loadPart(noBinary(tri),1),/有效的网格图元/);
  assert.throws(()=>loadPart(noBinary(tri),0,1),/有效的网格图元/);
  assert.throws(()=>loadPart(noBinary({...tri,mode:1}),0),/普通三角网格/);
  assert.throws(()=>loadPart(noBinary({...tri,targets:[]}),0),/形态键或扩展/);
  assert.throws(()=>loadPart(noBinary({...tri,extensions:{}}),0),/形态键或扩展/);
  assert.throws(()=>loadPart(noBinary({attributes:{POSITION:0}}),0),/TEXCOORD_0.*展开 UV/);
});

function tetra(removeFace=false){
  const doc={asset:{version:'2.0'},buffers:[{byteLength:0}],bufferViews:[],
    accessors:[],nodes:[{mesh:0}],meshes:[{primitives:[]}],materials:[{},{}]};
  const out=writer(doc,Buffer.alloc(0));
  const a=[0,0,0],b=[1,0,0],c=[0,1,0],d=[0,0,1];
  for(const [material,faces] of [[[a,c,b],[a,b,d]],removeFace?[[a,d,c]]:[[a,d,c],[b,c,d]]].entries()){
    const position=out.attribute(faces.flat(2),'VEC3',5126);
    const uv=out.attribute(faces.flatMap(()=>[0,0,1,0,0,1]),'VEC2',5126);
    doc.meshes[0].primitives.push({material,attributes:{POSITION:position,TEXCOORD_0:uv}});
  }
  return out.finish();
}

test('material seams have local boundaries without an object-level opening',()=>{
  const full=tetra(),file=unpack(full),audit=inspectObject(full,0);
  assert.deepEqual([audit.boundary,audit.nonManifold,audit.winding],[0,0,0]);
  for(const slot of [0,1]){
    const faces=loadPart(file,0,slot).faces;
    assert.equal(faces.size,2);
    assert.equal(boundary([...faces.values()]).length,4);
  }
  assert.equal(inspectObject(tetra(true),0).boundary,3);
});

function sharedSlots(parts){
  const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],scene:0,scenes:[{nodes:[0]}],
    nodes:[{mesh:0}],meshes:[{primitives:[]}],materials:[{name:'A'},{name:'B'}]};
  const out=writer(doc,Buffer.alloc(0));
  const attributes={POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0,.5,.5,1],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,1,.5,.5],'VEC2',5126)};
  for(const [material,[indices,groups]] of parts.entries()){
    doc.meshes[0].primitives.push({material,attributes,indices:out.attribute(indices,'SCALAR',5125),
      extras:{arachneFaceGroups:groups}});
  }
  return out.finish();
}

function selectedEdges(bytes,issue){
  const {parts}=inspectObject(bytes,0,issue),edges=[];
  for(const {primitive,selected} of parts)for(let i=0;i<selected.length;i+=2)
    edges.push(primitive+':'+selected.slice(i,i+2).sort().join('-'));
  return edges.sort();
}

test('a real edge coincident with a quad diagonal locates only the editable edge',()=>{
  const model=sharedSlots([[[3,0,1,1,2,3],[0,0]],[[1,3,4],[0]]]);
  const {boundary,nonManifold,winding}=inspectObject(model,0);
  assert.deepEqual([boundary,nonManifold,winding],[7,0,0]);
  assert.deepEqual(selectedEdges(model,'nonManifold'),[]);
  assert.deepEqual(selectedEdges(model,'boundary'),['0:0-1','0:0-3','0:1-2','0:2-3','1:1-3','1:1-4','1:3-4']);
});

test('polygon numbering restarts at each material, including a third face on a shared edge',()=>{
  const fan=sharedSlots([[[0,1,2],[0]],[[1,0,3,0,1,4],[0,1]]]);
  const {boundary,nonManifold,winding}=inspectObject(fan,0);
  assert.deepEqual([boundary,nonManifold,winding],[6,1,0]);
  assert.deepEqual(selectedEdges(fan,'nonManifold'),['0:0-1']);
  const flipped=sharedSlots([[[0,1,2],[0]],[[0,1,3],[0]]]);
  assert.deepEqual(selectedEdges(flipped,'winding'),['0:0-1']);
});
