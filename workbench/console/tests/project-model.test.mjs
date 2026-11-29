import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Group,Mesh,BufferGeometry,Float32BufferAttribute,InterleavedBuffer,InterleavedBufferAttribute,Matrix4,Vector3,Box3,Color,Path,Shape,Raycaster} from 'three';
import {applyModelState} from '../public/paint-model-state.mjs';
import {nativeModelSteps,validateModelState,modelFingerprint} from '../project-model.mjs';
import {primitiveTopology} from '../public/paint-model-topology.mjs';
import {smoothSelectedVertices} from '../public/mesh-smoothing.mjs';
import {prepareMoveKernel} from '../public/image-move-kernel.mjs';
import {captureVertexPositions,transformVertexPositions} from '../public/model-edit-steps.mjs';

import {profileScene} from '../public/profile-model.mjs';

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

const matrix=new Matrix4().makeTranslation(2,3,4).toArray();
test('material geometry replays object then vertex commands without accumulating on polling',()=>{
  const root=new Group(),node=new Group(),geometry=new BufferGeometry();
  node.userData.modelingObject=7;
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  const mesh=new Mesh(geometry);node.add(mesh);root.add(node);
  const state={steps:[{targets:[{id:7}],matrix},{targets:[{mesh:0,vertices:[1]}],matrix}]};
  for(let i=0;i<3;i++){
    applyModelState(root,state);
    assert.deepEqual(new Vector3().fromBufferAttribute(geometry.attributes.position,1).applyMatrix4(mesh.matrixWorld).toArray(),[5,6,8]);
  }
  applyModelState(root,null);
  assert.deepEqual(new Vector3().fromBufferAttribute(geometry.attributes.position,1).applyMatrix4(mesh.matrixWorld).toArray(),[1,0,0]);
});
test('server resolves material-split vertices to one native edit and refuses missing topology',()=>{
  const glb={nodes:[{name:'wing',mesh:0}],scenes:[{nodes:[0]}],meshes:[{primitives:[
    {attributes:{POSITION:0}},{attributes:{POSITION:1}}]}],accessors:[{count:3},{count:3}]};
  const steps=[{matrix,targets:[{mesh:0,vertices:[1]},{mesh:1,vertices:[0]}]}];
  const topology={primitives:{'0:0':{vertices:[0,4,5]},'0:1':{vertices:[4,6,7]}}};
  assert.deepEqual(nativeModelSteps(glb,steps,topology)[0].targets,[{object:'wing',vertices:[4]}]);
  assert.throws(()=>nativeModelSteps(glb,steps),/绑定/);
  assert.throws(()=>nativeModelSteps(glb,[{matrix,targets:[{id:2}]}]),/绑定/);
});
test('project geometry fingerprint invalidates on changes and rejects singular transforms',()=>{
  const state={version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),
    steps:[{matrix,targets:[{id:0}]}],nativeSteps:[{matrix:[...matrix],targets:[{object:'wing'}]}]};
  validateModelState(state);
  const old=modelFingerprint({modeling:state});
  const next=structuredClone(state);next.steps[0].matrix[12]++;
  assert.notEqual(modelFingerprint({modeling:next}),old);
  assert.throws(()=>validateModelState(next),/绑定/);
  const singular=structuredClone(state);singular.steps[0].matrix[0]=0;singular.nativeSteps[0].matrix[0]=0;
  assert.throws(()=>validateModelState(singular),/绑定/);
});


test('ambiguous or repeated viewport targets cannot diverge from native geometry',()=>{
  const state={version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),
    steps:[{matrix,targets:[{id:0}]}],nativeSteps:[{matrix:[...matrix],targets:[{object:'wing'}]}]};
  for(const targets of [[{id:0},{id:0}],[{id:0,mesh:0,vertices:[1]}],[{mesh:0,vertices:[1,1]}]]){
    const invalid=structuredClone(state);invalid.steps[0].targets=targets;
    assert.throws(()=>validateModelState(invalid),/绑定/);
  }
});


test('object transforms preserve authored shading normals and undo restores them after vertex edits',()=>{
  const root=new Group(),geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  geometry.setAttribute('normal',new Float32BufferAttribute([1,0,0,1,0,0,1,0,0],3));
  const mesh=new Mesh(geometry);mesh.userData.modelingObject=0;root.add(mesh);
  const authored=Array.from(geometry.attributes.normal.array);
  applyModelState(root,{steps:[{matrix,targets:[{id:0}]}]});
  assert.deepEqual(Array.from(geometry.attributes.normal.array),authored);
  applyModelState(root,{steps:[{matrix,targets:[{mesh:0,vertices:[0]}]}]});
  assert.notDeepEqual(Array.from(geometry.attributes.normal.array),authored);
  applyModelState(root,null);
  assert.deepEqual(Array.from(geometry.attributes.normal.array),authored);
});

test('smoothing follows authored polygon boundaries and preserves open edges and locked axes',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,2,0,0,2,2,0,0,2,0],3));
  geometry.setIndex([0,1,2,0,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[0,1,2,3],polygons:[0,0]});
  const options={factor:.5,iterations:1,axes:[true,false,false]};
  const primitives=[{geometry,topology}],selected=new Set([0]);
  assert.equal(smoothSelectedVertices(primitives,selected,{...options,keepBoundary:true}).size,0);
  assert.deepEqual(smoothSelectedVertices(primitives,selected,options).get(0).toArray(),[.5,0,0]);
  assert.deepEqual(smoothSelectedVertices(primitives,selected,{...options,iterations:2}).get(0).toArray(),[.75,0,0]);
  assert.throws(()=>smoothSelectedVertices(primitives,new Set([0,1,2,3]),{...options,factor:1,axes:[true,true,true]}),/折叠/);

  const points=[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[.6,.8,.02]];
  const panel=(ids,polygons)=>{
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(ids.flatMap(id=>points[id]),3));
    geometry.setIndex([0,1,2,0,2,3]);
    return {geometry,topology:primitiveTopology(geometry,{vertices:ids,polygons})};
  };
  const strip=[panel([4,0,1,2],[1,2]),panel([4,2,3,0],[3,4])];
  const joint=smoothSelectedVertices(strip,new Set([4,0]),{
    ...options,iterations:2,axes:[true,false,true],keepBoundary:true,
  });
  assert.deepEqual([...joint.keys()],[4]);
  assert.deepEqual(joint.get(4).toArray(),[Math.fround(.75+Math.fround(.6)/4),Math.fround(.8),
    Math.fround(Math.fround(.02)/4)]);
});

test('Rust vertex batches preserve captured positions, exact preview bounds and normalized attributes',()=>{
  const regular=()=>new Float32BufferAttribute([0.2,0.5,-0.11,0.11,0.2,0.3,0.6,0.1,0.4,0.7,0.2,0.3],3);
  const normalized=()=>new InterleavedBufferAttribute(
    new InterleavedBuffer(new Int16Array([7,2400,512,-331,7,1941,313,872,7,5120,730,342,7,90,130,210]),4),3,1,true);
  const vertices=[3,0,2];
  for(const create of [regular,normalized]){
    const target=create(),reference=create(),captured=captureVertexPositions(target,vertices);
    const origin=new Box3(new Vector3(-.001,-.002,-.003),new Vector3(.004,.003,.002));
    for(const matrix of [
      new Matrix4().makeTranslation(.13,-.04,.078),
      new Matrix4().makeRotationY(.47).scale(new Vector3(-.22,1.31,.75)),
      new Matrix4().set(.2,.1,.3,.13, -.5,-.4,.1,.024, .5,.3,.7,-.09, .04,.02,.1,1.12),
      new Matrix4(),
    ]){
      const expectedBounds=origin.clone(),actualBounds=origin.clone();
      for(let i=0;i<vertices.length;i++){
        const point=new Vector3().fromArray(captured,i*3).applyMatrix4(matrix);
        expectedBounds.expandByPoint(point);
        reference.setXYZ(vertices[i],point.x,point.y,point.z);
      }
      transformVertexPositions(target,vertices,captured,matrix,actualBounds);
      assert.deepEqual(actualBounds,expectedBounds);
      assert.deepEqual(target.array,reference.array);
    }
  }
});

test('native smoothing positions cannot separate UV seam aliases and replay from the saved baseline',()=>{
  const glb={nodes:[{name:'wing',mesh:0}],scenes:[{nodes:[0]}],meshes:[{primitives:[
    {attributes:{POSITION:0}},{attributes:{POSITION:1}}]}],accessors:[{count:3},{count:3}]};
  const topology={primitives:{'0:0':{vertices:[0,4,5]},'0:1':{vertices:[4,6,7]}}};
  const step={type:'vertexPositions',targets:[{mesh:0,vertices:[1],positions:[.5,1,2]},
    {mesh:1,vertices:[0],positions:[.5,1,2]}]};
  const state={version:2,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),steps:[step],
    nativeSteps:nativeModelSteps(glb,[step],topology)};
  assert.deepEqual(state.nativeSteps[0].targets,[{object:'wing',vertices:[4],positions:[.5,1,2]}]);
  assert.equal(validateModelState(state),state);
  assert.throws(()=>validateModelState({...state,version:1}),/绑定/);
  const missing=structuredClone(step);missing.targets.pop();
  assert.throws(()=>nativeModelSteps(glb,[missing],topology),/绑定/);
  const mismatched=structuredClone(step);mismatched.targets[1].positions[0]=.25;
  assert.throws(()=>nativeModelSteps(glb,[mismatched],topology),/接缝/);
  const root=new Group();
  for(let i=0;i<2;i++){
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
    root.add(new Mesh(geometry));
  }
  for(let i=0;i<2;i++){
    applyModelState(root,state);
    assert.deepEqual(new Vector3().fromBufferAttribute(root.children[0].geometry.attributes.position,1).toArray(),[.5,1,2]);
    assert.deepEqual(new Vector3().fromBufferAttribute(root.children[1].geometry.attributes.position,0).toArray(),[.5,1,2]);
  }
  applyModelState(root,null);
  assert.deepEqual(new Vector3().fromBufferAttribute(root.children[0].geometry.attributes.position,1).toArray(),[1,0,0]);
});

test('extruded plates keep a true hole, distinct UV islands and a selectable local pivot',()=>{
  function square(Type,x,y,half){
    const shape=new Type();
    shape.moveTo(x-half,y-half);shape.lineTo(x+half,y-half);
    shape.lineTo(x+half,y+half);shape.lineTo(x-half,y+half);shape.closePath();
    return shape;
  }
  const plate=square(Shape,0,0,10);plate.holes.push(square(Path,0,0,3));
  const post=square(Shape,14,0,2);
  const finish={color:new Color('#f16c32'),metalness:.25,roughness:.35,bevel:0,depth:2,base:0};
  const model=profileScene([{...finish,name:'Plate',shapes:[plate]},{...finish,name:'Post',shapes:[post],base:3}]);
  model.updateMatrixWorld(true);
  const [mesh,riser]=model.children;
  const top=new Box3().setFromObject(mesh).max.y;
  assert.ok(new Box3().setFromObject(riser).min.y>top);
  assert.equal(mesh.material.roughness,.35);
  const hit=(x,from,dy)=>new Raycaster(new Vector3(mesh.position.x+x,from,mesh.position.z),
    new Vector3(0,dy,0)).intersectObject(mesh)[0];
  assert.equal(hit(0,3,-1),undefined);
  const front=hit(1,3,-1),back=hit(1,-3,1);
  assert.ok(front.uv.x<.70&&back.uv.x>=.70);
  assert.ok(Math.abs(mesh.geometry.boundingBox.getCenter(new Vector3()).length())<1e-6);
  for(const part of model.children){
    const uv=part.geometry.attributes.uv;
    assert.ok(uv.array.every(v=>v>0&&v<1));
  }
  assert.throws(()=>profileScene([{...finish,shapes:[post],bevel:1}]),/倒角/);
});

test('a curved profile shares shading normals across the UV cuts while the cap stays flat',()=>{
  const disc=new Shape();
  disc.absarc(0,0,10,0,Math.PI*2,false);
  const [part]=profileScene([{name:'Round cap',color:new Color('white'),base:0,depth:4,
    bevel:0,metalness:.75,roughness:.25,shapes:[disc]}]).children;
  const {position,normal}=part.geometry.attributes;
  const sideNormals=new Map();
  let seams=0,flat=0;
  for(let i=0;i<position.count;i++){
    const n=new Vector3().fromBufferAttribute(normal,i);
    if(Math.abs(n.y)>.9){assert.equal(Math.abs(n.y),1);flat++;continue;}
    const key=new Vector3().fromBufferAttribute(position,i).toArray().map(v=>v.toFixed(5)).join(',');
    if(sideNormals.has(key)){assert.ok(n.distanceTo(sideNormals.get(key))<1e-5);seams++;}
    sideNormals.set(key,n);
  }
  assert.ok(flat>0&&seams>3);
});

test('a pitched round housing has a curved face, outward normals and a continuous meridian',()=>{
  const outline=new Shape();
  outline.absellipse(0,0,6,3,0,Math.PI*2,false,0);
  const finish={name:'Lens',color:new Color('#304552'),base:12,depth:2,metalness:.4,roughness:.18,bevel:0,form:'dome',pitch:90};
  const model=profileScene([{...finish,shapes:[outline]}]);
  model.updateMatrixWorld(true);
  const [lens]=model.children;
  function frontAt(x){
    return new Raycaster(new Vector3(x,.037,3),new Vector3(0,0,-1)).intersectObject(lens)[0];
  }
  const centre=frontAt(.04),rim=frontAt(1.6);
  assert.ok(centre.point.z>rim.point.z+.1);
  assert.ok(centre.normal.z>.98&&rim.normal.x>.12);
  const {position,normal,uv}=lens.geometry.attributes;
  const seam=new Map();
  let pairs=0;
  for(let i=0;i<position.count;i++){
    if(Math.abs(uv.getX(i)-.01)>1e-5&&Math.abs(uv.getX(i)-.99)>1e-5)continue;
    const point=new Vector3().fromBufferAttribute(position,i).toArray().map(v=>v.toFixed(5)).join(',');
    const direction=new Vector3().fromBufferAttribute(normal,i);
    if(seam.has(point)){assert.ok(direction.distanceTo(seam.get(point))<1e-5);pairs++;}
    seam.set(point,direction);
  }
  assert.ok(pairs>=20);
  outline.holes.push(new Path());
  assert.throws(()=>profileScene([{...finish,shapes:[outline]}]),/无孔/);
});
