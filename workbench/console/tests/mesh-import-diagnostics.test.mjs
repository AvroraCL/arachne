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
