import test from 'node:test';
import assert from 'node:assert/strict';
import {writer,unpack,loadPart} from '../mesh-glb.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {evaluateMesh} from '../hard-surface.mjs';

function fixture(points,slots){
  const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],nodes:[{mesh:0}],materials:slots.map((_,i)=>({name:'slot'+i})),meshes:[],scenes:[{nodes:[0]}],scene:0};
  const w=writer(doc,Buffer.alloc(0));
  const attributes={POSITION:w.attribute(points.flat(),'VEC3',5126),
    NORMAL:w.attribute(points.flatMap(()=>[0,0,1]),'VEC3',5126),
    TEXCOORD_0:w.attribute(points.flatMap(([x,y])=>[x/10,y/10]),'VEC2',5126)};
  doc.meshes.push({primitives:slots.map((indices,material)=>({attributes,material,indices:w.attribute(indices,'SCALAR',5125)}))});
  return w.finish();
}
const edit=(bytes,op,extra)=>evaluateMesh(bytes,{operation:{node:0,primitive:0,...op},...extra});
test('diagnostics locate original rows, cleanup leaves other materials and reversed faces intact',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[2,0,0]],[[0,1,2,1,2,0,0,0,1,2,1,0],[0,1,2]]);
  assert.deepEqual(inspectObject(b,0,'degenerate').parts,[{primitive:0,selected:[2]}]);
  assert.deepEqual(inspectObject(b,0,'isolated').parts.map(p=>p.selected),[[3],[3]]);
  const r=await edit(b,{type:'cleanTopology'});
  const report=inspectObject(r.bytes,0);
  assert.equal(report.triangles,3);
  assert.equal(report.degenerate+report.isolated,0);
  assert.equal(loadPart(unpack(r.bytes),0,1).faces.size,1);
});
