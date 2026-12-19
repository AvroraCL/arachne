import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {boundary,encodeMesh,loadPart,triangles,unpack,writer} from '../mesh-glb.mjs';
import {combinePrimitives} from '../mesh-boolean.mjs';

// An open box with a quad shared by two, three or four bevel strips.
async function sheet(split=false){
  const file=unpack(await primitiveGlb('cube')),m=loadPart(file,0),out=writer(file.doc,file.bin);
  const [lid,...rest]=m.faces.values(),ids=new Set(lid.map(c=>c.id));
  const sides=rest.filter(f=>f.some(c=>ids.has(c.id)));
  const groups=split?[[lid],sides]:[[lid,...sides]];
  if(split)file.doc.materials.push({...file.doc.materials[0],name:'侧板'});
  file.doc.meshes[0].primitives=groups.map((faces,material)=>
    encodeMesh({...m,material,faces:new Map(faces.entries())},out));
  return out.finish();
}

function operation(bytes,indices,split=false){
  const m=loadPart(unpack(bytes),0),lid=m.faces.values().next().value;
  const edge=indices.flatMap(i=>[i,(i+1)%4].map(j=>m.renderIds.indexOf(lid[j].id)));
  return {type:'bevel',node:0,primitive:0,edge,mm:80,segments:3,
    ...split&&{targets:[{node:0,primitive:0,edge}]}};
}
function mesh(bytes){
  const f=unpack(bytes),parts=f.doc.meshes[f.doc.nodes[0].mesh].primitives.map((_,i)=>loadPart(f,0,i));
  return parts.length===1?parts[0]:combinePrimitives(parts);
}
function rim(m){
  return boundary([...m.faces.values()]).map(e=>e.map(c=>c.p.toArray()).join('/')).sort();
}
function inspect(m){
  return [...m.faces.values()].map(f=>f.map(c=>[...c.p.toArray(),...c.uv.toArray()]));
}

test('adjacent, opposing and full-loop open bevels share cuts and retain the outer boundary',async()=>{
  const bytes=await sheet(),original=mesh(bytes);
  for(const indices of [[0,1],[0,2],[0,1,2],[0,1,2,3]]){
    const op=operation(bytes,indices);
    const result=await evaluateMesh(bytes,{operation:op}),m=mesh(result.bytes);
    assert.deepEqual(rim(m),rim(original));
    assert.equal(meshHistory(result.bytes).length,1);
    for(const f of m.faces.values())for(const tri of triangles(f)){
      const [a,b,c]=tri.map(i=>f[i].uv);
      assert.ok(Math.abs(b.clone().sub(a).cross(c.clone().sub(a)))>1e-12);
    }
    const reversed=operation(bytes,[...indices].reverse());
    assert.deepEqual(inspect(mesh((await evaluateMesh(bytes,{operation:reversed})).bytes)),inspect(m));
    const changed=await evaluateMesh(result.bytes,{index:0,operation:{...op,segments:5,mm:100}});
    assert.deepEqual(rim(mesh(changed.bytes)),rim(original));
    assert.equal(changed.faceCount-result.faceCount,6*indices.length);
  }
});

test('shared open bevel spans material slots and clamps as one operation',async()=>{
  const bytes=await sheet(true),op=operation(bytes,[0,1],true);
  const result=await evaluateMesh(bytes,{operation:op}),file=unpack(result.bytes);
  assert.deepEqual(rim(mesh(result.bytes)),rim(mesh(bytes)));
  assert.deepEqual([0,1].map(i=>loadPart(file,0,i).material),[0,1]);
  const excessive={...op,mm:5000};
  const preview=await evaluateMesh(bytes,{operation:excessive,preview:true});
  assert.ok(preview.bevelMm>0&&preview.bevelMm<excessive.mm);
  await assert.rejects(evaluateMesh(bytes,{operation:{...excessive,clampOverlap:false}}),/宽度/);
});
