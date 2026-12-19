import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,rows} from '../mesh-glb.mjs';

const archive=readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const model='registration/model.glb';
const source=Buffer.from(unzipSync(archive,{filter:f=>f.name===model})[model]);
const node=unpack(source).doc.nodes.findIndex(n=>n.name==='Dorsal');
const edit=(bytes,count,stroke)=>evaluateMesh(bytes,{operation:{type:'multires',node,count,...stroke}}).then(r=>r.bytes);
function points(bytes){
  const file=unpack(bytes),{doc}=file;
  return rows(file,doc.meshes[doc.nodes[node].mesh].primitives[0].attributes.POSITION,'VEC3');
}
test('M-01 分级雕刻在切级和重开后保留高频位移，粗层笔触传到细层',async()=>{
  const high=await edit(source,2),p=points(high)[0];
  const detail=await edit(high,2,{vertices:[0],positions:[p[0]+.0005,p[1],p[2]]});
  const low=await edit(detail,0);
  assert.equal(loadPart(unpack(low),node).faces.size,loadPart(unpack(source),node).faces.size);
  assert.deepEqual(points(await edit(low,2)),points(detail));
  assert.notDeepEqual(points(high),points(detail));
  const q=points(low)[0];
  const base=await edit(low,0,{vertices:[0],positions:[q[0],q[1]+.001,q[2]]});
  const reopened=await edit(base,2);
  assert.notDeepEqual(points(reopened),points(detail));
  const steps=meshHistory(reopened);
  assert.equal(steps.length,1);
  assert.deepEqual(steps[0].levels.map(l=>l.length),[1,0,1,0]);
  await assert.rejects(edit(base,1,{vertices:[0],positions:q}),/级别/);
});
