import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {BufferGeometry,Float32BufferAttribute,Group,Mesh} from 'three';
import {unpack,rows,worldMatrix} from '../mesh-glb.mjs';
import {snapshot,sampleFrame,exportCache} from '../public/physics-lab.mjs';
import {collider,solve} from '../public/physics-worker.mjs';

const root=new Group();
const archive=readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const key='registration/model.glb',file=unpack(Buffer.from(unzipSync(archive,{filter:f=>f.name===key})[key]));
for(const [i,node] of file.doc.nodes.entries()){
  for(const part of file.doc.meshes[node.mesh]?.primitives??[]){
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(rows(file,part.attributes.POSITION,'VEC3').flat(),3));
    if(part.indices!=null)geometry.setIndex(rows(file,part.indices,'SCALAR',true));
    const mesh=new Mesh(geometry);
    mesh.applyMatrix4(worldMatrix(file.doc,i));root.add(mesh);
  }
}
const model=snapshot({root,visible:()=>true});
const api=(await WebAssembly.instantiate(readFileSync(new URL('../public/physics.wasm',import.meta.url)))).instance.exports;
collider(api,model.mesh);
const settings={n:24,frames:120,seed:1,fps:24,gravity:9.81,wind:.1};
test('M-01 collision surface, deterministic motion, scrubbing and MDD export',()=>{
  assert.ok(model.mesh.length>500000);
  for(const kind of [0,1,2]){
    const options={...settings,kind};
    const points=solve(api,options,model.height);
    assert.ok(points.every(Number.isFinite));
    assert.deepEqual(points,solve(api,options,model.height));
    const start=sampleFrame(points,options,0),end=sampleFrame(points,options,119);
    assert.notDeepEqual(start,end);
    if(kind===0)assert.deepEqual(start.slice(0,3),end.slice(0,3));
    const files=unzipSync(exportCache(points,options,model));
    const mdd=Buffer.from(files['simulation.mdd']);
    assert.equal(mdd.readUInt32BE(0),120);assert.equal(mdd.readUInt32BE(4),576);
    assert.equal(mdd.length,8+480+points.byteLength);
    assert.equal(mdd.readFloatBE(mdd.length-4),Math.fround(end.at(-1)*model.span+model.origin.z));
    assert.equal(Buffer.from(files['simulation.obj']).toString().match(/^v /gm).length,576);
    // The sampler must actually use the robot's triangles.
    collider(api,new Float32Array(9));
    assert.notDeepEqual(points,solve(api,options,model.height));
    collider(api,model.mesh);
  }
  assert.throws(()=>solve(api,{...settings,kind:0,n:65},model.height));
});

test('M-01 时间轴保留关键帧，三类模拟复用几何，支持回拖和子帧',async()=>{
  const {simulationClip,playback}=await import('../public/physics-lab.mjs');
  const old={fps:48,start:10,end:14,tracks:[{kind:'camera'}]};
  for(const kind of [0,1,2]){
    const recipe={...settings,kind};
    const clip=simulationClip(old,recipe);
    assert.equal(clip.end,248);assert.equal(clip.tracks,old.tracks);
    assert.equal(old.simulation,undefined);
    assert.equal(simulationClip(clip,null).simulation,undefined);
    const points=solve(api,recipe,model.height),anim=playback(points,clip.simulation,model);
    const geo=anim.mesh.geometry,pos=geo.attributes.position;
    assert.ok(geo.index.count>0);
    anim.seek(0);
    const first=pos.array.slice();
    anim.seek(.5);
    assert.notDeepEqual(pos.array,first);
    const version=pos.version;
    anim.seek(.5);assert.equal(pos.version,version);
    anim.seek(0);assert.deepEqual(pos.array,first);
    anim.seek(.5/settings.fps);
    if(kind!==1)assert.equal(pos.array[1],Math.fround((points[1]+points[1+pos.array.length])/2));
    assert.ok(pos.array.every(Number.isFinite));
    anim.dispose();
  }
});
