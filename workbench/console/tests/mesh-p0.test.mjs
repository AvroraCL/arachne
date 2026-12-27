import test from 'node:test';
import assert from 'node:assert/strict';
import {writer,unpack,loadPart,triangles} from '../mesh-glb.mjs';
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
  assert.equal(inspectObject(b,0).isolated,1);
  assert.deepEqual(inspectObject(b,0,'isolated').parts.map(p=>p.selected),[[3],[3]]);
  const r=await edit(b,{type:'cleanTopology'});
  const report=inspectObject(r.bytes,0);
  assert.equal(report.triangles,3);
  assert.equal(report.degenerate+report.isolated,0);
  assert.equal(loadPart(unpack(r.bytes),0,1).faces.size,1);
});

import {decodeMesh} from '../public/mesh-wire.mjs';
import {sendMeshPreview} from '../mesh-wire.mjs';
test('binary preview preserves indexed GLB seams, normals, selection and triangle order',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,2,0,2,3]]);
  for(const type of ['mirror','array']){
    const op={type,axis:'X',mm:123,count:3};
    const preview=async previewEncoding=>(await edit(b,op,{preview:true,previewEncoding})).visibleParts[0].packed;
    const legacy=await preview('indexed32'),raw=await preview('binary32');
    const gpu=await edit(b,op,{preview:true,previewEncoding:'binary32',gpuInstances:true});
    const compact=gpu.visibleParts[0].packed;
    assert.equal(gpu.faceCount,raw.indices.length/3);
    assert.equal(compact.stepPerMm,.001);
    assert.deepEqual(compact.instances,{axis:0,step:.123,copies:type==='mirror'?2:3,mirror:type==='mirror'});
    assert.deepEqual([...compact.indices],[0,1,2,0,2,3]);
    assert.equal(compact.positions.length,12);
    const chunks=[];
    sendMeshPreview({writeHead(){},write:c=>chunks.push(c),end(){}},{parts:[{...raw,materialName:'机身'}]});
    const packet=Uint8Array.from(Buffer.concat(chunks)).buffer;
    assert.throws(()=>decodeMesh(packet.slice(0,-1)));
    const [r]=decodeMesh(packet).parts;
    const decode=(name,Type)=>new Type(Uint8Array.from(Buffer.from(legacy[name],'base64')).buffer);
    assert.deepEqual(r.affected,decode('affected',Uint32Array));
    assert.equal(r.positions.buffer,packet);
    for(const key of ['positions','normals','uvs']){
      const d=key==='uvs'?2:3,expand=(a,idx)=>Array.from(idx).flatMap(i=>Array.from(a.subarray(i*d,(i+1)*d)));
      assert.deepEqual(expand(r[key],r.indices),expand(decode(key,Float32Array),decode('indices',Uint32Array)));
    }
  }
});

test('one opening spans two materials, fills and grid patches preserve both slots',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0],[.5,.5,1]],[[0,1,4,1,2,4],[2,3,4,3,0,4]]);
  const parts=[[0,1,1,2],[2,3,3,0]].map((selected,primitive)=>({primitive,selected}));
  for(const op of [{type:'fillEdges',parts},{type:'fillVertices',parts},
    {type:'gridFill',edge:parts[0].selected,targets:parts.map(({primitive,selected})=>({node:0,primitive,edge:selected}))}]){
    const {bytes}=await edit(b,op);
    const report=inspectObject(bytes,0);
    assert.equal(report.boundary+report.nonManifold+report.winding,0);
    assert.equal(report.triangles,6);
    assert.deepEqual(unpack(bytes).doc.meshes[0].primitives.map(p=>p.material),[0,1]);
  }
});
test('bridge two separate material loops and retain both caps',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[0,1,0],[0,0,1],[1,0,1],[0,1,1]],[[2,1,0],[3,4,5]]);
  const parts=[[0,1,1,2,2,0],[3,4,4,5,5,3]].map((selected,primitive)=>({primitive,selected}));
  const {bytes}=await edit(b,{type:'bridgeEdges',parts});
  const a=inspectObject(bytes,0);
  assert.equal(a.triangles,8);
  assert.equal(a.boundary+a.winding+a.nonManifold,0);
});

import {rows} from '../mesh-glb.mjs';
test('rebase UV and dragged vertex through spacing changes, guard incompatible topology',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0]],[[0,1,2]]);
  const array={type:'array',axis:'X',mm:2000,count:2};
  const a=await edit(b,array);
  const uv=await edit(a.bytes,{type:'uvEdit',material:'slot0',changes:[{node:0,primitive:0,points:[[0,.3,.4]]}]});
  const file=unpack(uv.bytes),doc=file.doc,src=doc.meshes[doc.nodes[0].mesh].primitives[0];
  const pos=rows(file,src.attributes.POSITION,'VEC3');pos[3][1]+=.25;
  const copy=structuredClone(src),out=writer(doc,file.bin);
  copy.attributes.POSITION=out.attribute(pos.flat(),'VEC3',5126);
  doc.nodes[0].mesh=doc.meshes.push({primitives:[copy]})-1;
  const updated=await evaluateMesh(uv.bytes,{operation:{...array,node:0,mm:3000},index:0},out.finish());
  const verify=(bytes,x)=>{
    const f=unpack(bytes),part=f.doc.meshes[f.doc.nodes[0].mesh].primitives[0];
    assert.deepEqual(rows(f,part.attributes.POSITION,'VEC3')[3],[x,.25,0]);
    assert.deepEqual(rows(f,part.attributes.TEXCOORD_0,'VEC2')[0],[Math.fround(.3),Math.fround(.4)]);
  };
  verify(updated.bytes,3);
  const again=await edit(updated.bytes,{...array,mm:3500},{index:0});
  verify(again.bytes,3.5);
  const expanded=await edit(again.bytes,{...array,mm:3500,count:3},{index:0});
  verify(expanded.bytes,3.5);
  const grown=unpack(expanded.bytes),prim=grown.doc.meshes[grown.doc.nodes[0].mesh].primitives[0];
  assert.deepEqual(rows(grown,prim.attributes.POSITION,'VEC3')[6],[7,0,0]);
  const restored=await edit(expanded.bytes,array,{index:0});
  verify(restored.bytes,2);
  await assert.rejects(edit(again.bytes,{...array,count:3,uniqueMaterial:true},{index:0}),/先撤销/);
  verify(again.bytes,3.5);
});

import {previewGeometry} from '../mesh-preview.mjs';
test('mixed material checkpoint matches cold replay and expires on source and history changes',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,2],[0,2,3]]);
  const a=await edit(b,{type:'mirror',axis:'X',mm:-500});
  const chain=await edit(a.bytes,{type:'weightedNormals'});
  const session={};
  async function check(bytes,operation,index){
    const view=async cache=>(await evaluateMesh(bytes,{preview:true,operation:{node:0,primitive:0,...operation},index},null,cache))
      .visibleParts.map(p=>previewGeometry(p.mesh,true));
    assert.deepEqual(await view(session),await view());
  }
  for(const angle of [10,20,-5,10])await check(chain.bytes,{type:'curveDeform',axis:'X',angle});
  assert.equal(session.prefix.parts.size,2);
  await check(chain.bytes,{type:'weightedNormals'},1);
  assert.equal(session.prefix.at,1);
  await check(a.bytes,{type:'array',axis:'X',count:2,mm:12});
  assert.equal(session.prefix.bytes,a.bytes);
});

import {directCopyPreview} from '../hard-surface.mjs';
test('cold GPU copy preview preserves worker validation, ordering and stack boundaries',async()=>{
  const points=[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],faces=[0,1,2,0,2,3];
  const bytes=fixture(points,[faces]),saved=Buffer.from(bytes);
  for(const type of ['mirror','array']){
    const operation={node:0,type,axis:'X',mm:5,count:3};
    const request={preview:true,previewEncoding:'binary32',gpuInstances:true,operation};
    const cold=directCopyPreview(bytes,request),worker=await evaluateMesh(bytes,request);
    const {packed,...fields}=worker.visibleParts[0];
    assert.deepEqual(cold,{parts:[{...fields,...packed}],faceCount:worker.faceCount});
    for(const flags of [{preview:false},{previewEncoding:'indexed32'},{index:0},{gpuInstances:false},
      {beforeModifiers:true},{displayMode:'edit'},{history:true},{operation:{...operation,uniqueMaterial:true}}])
      assert.equal(directCopyPreview(bytes,{...request,...flags}),undefined);
    assert.equal(directCopyPreview(fixture(points,[faces,faces]),request),undefined);
    const applied=await evaluateMesh(bytes,{operation});
    assert.equal(directCopyPreview(applied.bytes,request),undefined);
    assert.throws(()=>directCopyPreview(fixture(points,[[0,1,9,0,2,3]]),request),/索引/);
    assert.throws(()=>directCopyPreview(fixture(points,[[0,1,1,0,2,3]]),request),/退化/);
  }
  assert.deepEqual(bytes,saved);
});


test('isolated selection excludes shared OBJ rows and unused aliases of connected vertices',()=>{
  const positions=[[0,0,0],[1,0,0],[1,1,0],[0,0,0],[1,1,0],[0,1,0]];
  const {doc,bin}=unpack(fixture(positions,[[0,1,2],[3,4,5]]));
  doc.accessors[0].extras={arachneVertexGroups:[0,1,2,0,2,5]};
  const square=writer(doc,bin).finish();
  assert.equal(inspectObject(square,0).isolated,0);
  assert.deepEqual(inspectObject(square,0,'isolated').parts,[]);
  assert.deepEqual(inspectObject(square,0,'boundary').parts.map(p=>p.primitive).sort(),[0,1]);
  doc.meshes[0].primitives.pop();
  const triangle=writer(doc,bin).finish();
  assert.equal(inspectObject(triangle,0).isolated,1);
  assert.deepEqual(inspectObject(triangle,0,'isolated').parts,[{primitive:0,selected:[5]}]);
});

test('baking, realizing and mirroring keep tangent directions and handedness with the UV frame',async()=>{
  const {doc,bin}=unpack(fixture([[1,0,0],[2,0,0],[2,1,0],[1,1,0]],[[0,1,2,0,2,3]]));
  const w=writer(doc,bin);
  doc.meshes[0].primitives[0].attributes.TANGENT=w.attribute(Array(4).fill([1,0,0,1]).flat(),'VEC4',5126);
  const source=w.finish();
  const corners=async(bytes,op)=>{
    const file=unpack((await edit(bytes,op)).bytes);
    return [...loadPart(file,0).faces.values()].flat();
  };
  function check(c,[x,y,z,w]){
    const [a,b,d,sign]=c.extra.TANGENT;
    assert.ok(Math.hypot(a-x,b-y,d-z)<1e-6);
    assert.equal(sign,w);
    assert.ok(Math.abs(c.n.x*a+c.n.y*b+c.n.z*d)<1e-6);
  }
  const mirror=await corners(source,{type:'mirror',axis:'X',mm:0});
  for(const c of mirror)check(c,c.p.x<0?[-1,0,0,-1]:[1,0,0,1]);
  const graph=[{type:'transform',x:0,y:0,z:0,angle:90,scale:2}];
  for(const c of await corners(source,{type:'geometryNodes',graph}))check(c,[0,0,-1,1]);
  doc.nodes[0].rotation=[0,Math.SQRT1_2,0,Math.SQRT1_2];
  const apply={type:'applyTransform',nodes:[0],mode:'all'};
  for(const c of await corners(w.finish(),apply))check(c,[0,0,-1,1]);
  doc.nodes[0].scale=[-2,1,3];
  for(const c of await corners(w.finish(),apply))check(c,[0,0,1,-1]);
});

test('array, mirror and solidify keep the source diagonal for UV and color interpolation after replay',async()=>{
  // Opposite corners have the same color. Changing the diagonal changes the
  // center from red to green, even though all four corner values survive.
  const point=[[1,0,0],[2,0,0],[2,1,0],[1,1,0]];
  const signature=face=>triangles(face).map(tri=>tri.map(i=>
    [...face[i].uv.toArray(),...face[i].extra.COLOR_0].join(',')).sort());
  for(const [type,indices] of [['array',[0,1,3,1,2,3]],['mirror',[0,1,2,0,2,3]],['solidify',[0,1,2,0,2,3]]]){
    const {doc,bin}=unpack(fixture(point,[indices])),w=writer(doc,bin);
    const part=doc.meshes[0].primitives[0];
    part.extras={arachneFaceGroups:[0,0]};
    part.attributes.COLOR_0=w.attribute([1,0,0,0,1,0,1,0,0,0,1,0],'VEC3',5126);
    part.attributes.TEXCOORD_0=w.attribute([0,0,1,0,1,1,.5,1],'VEC2',5126);
    const source=w.finish(),original=signature(loadPart(unpack(source),0).faces.get(0));
    const op={type,axis:'X',count:2,mm:3000,rim:false};
    const first=await edit(source,op);
    const legacy=unpack(first.bytes);
    delete legacy.doc.asset.extras.arachneHardSurface.steps[0].copyTriangles;
    const old=await edit(writer(legacy.doc,legacy.bin).finish(),op,{index:0});
    assert.notDeepEqual(signature([...loadPart(unpack(old.bytes),0).faces.values()][1]),original);
    const replay=await edit(first.bytes,{...op,mm:4000},{index:0});
    const applied=await evaluateMesh(replay.bytes,{stack:{node:0,index:0,action:'apply'}});
    for(const {bytes} of [first,replay,applied]){
      const faces=[...loadPart(unpack(bytes),0).faces.values()];
      assert.equal(faces.length,2);
      for(const face of faces){
        assert.deepEqual(signature(face),original);
        for(const tri of triangles(face)){
          const [a,b,c]=tri.map(i=>face[i].p);
          assert.ok(b.clone().sub(a).cross(c.clone().sub(a)).dot(face[tri[0]].n)>0);
        }
      }
    }
  }
});

test('zero bend and parallel shrinkwrap retain polygon interpolation and authored normals on replay',async()=>{
  const {doc,bin}=unpack(fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,3,1,2,3]]));
  const w=writer(doc,bin),part=doc.meshes[0].primitives[0];
  part.extras={arachneFaceGroups:[0,0]};
  part.attributes.NORMAL=w.attribute(Array(4).fill([0,.6,.8]).flat(),'VEC3',5126);
  part.attributes.COLOR_0=w.attribute([1,0,0,0,1,0,1,0,0,0,1,0],'VEC3',5126);
  part.attributes.TEXCOORD_0=w.attribute([0,0,1,0,1,1,.5,1],'VEC2',5126);
  doc.nodes.push({mesh:0,translation:[0,0,1]});doc.scenes[0].nodes.push(1);
  const source=w.finish();
  function signature(bytes,node=0){
    const face=loadPart(unpack(bytes),node).faces.get(0);
    return triangles(face).map(tri=>tri.map(i=>[...face[i].extra.COLOR_0,...face[i].uv.toArray(),...face[i].n.toArray()]));
  }
  const expected=signature(source);
  for(const op of [{type:'curveDeform',axis:'X',angle:0},{type:'shrinkwrap',cutter:1,mm:0}]){
    const first=await edit(source,op);
    const replay=await edit(first.bytes,op,{index:0});
    const baked=await evaluateMesh(replay.bytes,{stack:{node:0,index:0,action:'apply'}});
    for(const result of [first,replay,baked]){
      assert.deepEqual(signature(result.bytes),expected,op.type);
      assert.deepEqual(signature(result.bytes,1),expected);
    }
  }
});

test('spline millimeters and bend radius match baked dimensions under nonuniform and reflected parent scales',async()=>{
  const points=[[-1,0,-1],[-1,0,1],[0,0,1],[0,0,-1],[1,0,1],[1,0,-1]];
  const faces=[[0,1,2,0,2,3,3,2,4,3,4,5]],scaled=[.5,3,1];
  const reference=fixture(points.map(p=>p.map((x,i)=>x*scaled[i])),faces);
  const corners=result=>[...loadPart(unpack(result.bytes),0).faces.values()].flat().map(c=>c.p.toArray());
  for(const control of [[50,50],null]){
    const op={type:'curveDeform',axis:'X',angle:60,control};
    const expected=corners(await edit(reference,op));
    for(const sign of [1,-1]){
      const {doc,bin}=unpack(fixture(points,faces));
      doc.nodes.push({children:[0],scale:[.5,3*sign,1]});doc.scenes[0].nodes=[1];
      const first=await edit(writer(doc,bin).finish(),op);
      if(control&&sign===1){
        const legacy=unpack(first.bytes);
        delete legacy.doc.asset.extras.arachneHardSurface.steps[0].metricBend;
        const old=await edit(writer(legacy.doc,legacy.bin).finish(),op,{index:0});
        assert.deepEqual(corners(old),corners(await edit(fixture(points,faces),op)));
      }
      for(const result of [first,await edit(first.bytes,op,{index:0})]){
        corners(result).forEach((p,i)=>p.forEach((x,j)=>{
          const actual=x*scaled[j]*(j===1?sign:1),wanted=expected[i][j]*(j===1?sign:1);
          assert.ok(Math.abs(actual-wanted)<1e-6,actual+' != '+wanted);
        }));
      }
    }
  }
});

test('flipping selected normals reverses their tangent sign without changing a shared corner',async()=>{
  const {doc,bin}=unpack(fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,2,0,2,3]]));
  const w=writer(doc,bin),part=doc.meshes[0].primitives[0];
  part.attributes.TANGENT=w.attribute(Array(4).fill([1,0,0,1]).flat(),'VEC4',5126);
  const op={type:'flipNormals',nodes:[0],parts:[{primitive:0,selected:[0]}]};
  const first=await edit(w.finish(),op);
  for(const [result,sign] of [[first,-1],[await edit(first.bytes,op),1]]){
    const faces=loadPart(unpack(result.bytes),0).faces;
    for(const [i,face] of faces)for(const c of face){
      const side=i?1:sign;
      assert.equal(c.n.z,side);
      assert.deepEqual(c.extra.TANGENT,[1,0,0,side]);
    }
  }
});

test('solidify reverses the inner normal maps and derives rim tangent frames from their new UVs',async()=>{
  const {doc,bin}=unpack(fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,2,0,2,3]]));
  const w=writer(doc,bin),part=doc.meshes[0].primitives[0];
  part.extras={arachneFaceGroups:[0,0]};
  part.attributes.TANGENT=w.attribute(Array(4).fill([1,0,0,1]).flat(),'VEC4',5126);
  part.attributes.TEXCOORD_1=w.attribute([2,0,3,0,3,1,2,1],'VEC2',5126);
  const attr=values=>w.attribute(values.flat(),'VEC3',5126);
  part.targets=[{POSITION:attr([[0,0,0],[0,1,0],[0,1,0],[0,0,0]]),
    NORMAL:attr(Array(4).fill([0,.6,-.2])),TANGENT:attr(Array(4).fill([0,0,0]))}];
  const op={type:'solidify',mm:10};
  const first=await edit(w.finish(),op);
  for(const result of [first,await edit(first.bytes,{...op,mm:20},{index:0})]){
    const [outer,inner,...rims]=loadPart(unpack(result.bytes),0).faces.values();
    for(const face of [outer,inner]){
      const sign=face===outer?1:-1;
      for(const {extra,n} of face){
        assert.deepEqual(extra.TANGENT,[1,0,0,sign]);
        assert.ok(extra.TEXCOORD_1[0]>=2);
        assert.ok(Math.abs(extra.$morph_0_NORMAL[1]-.6*sign)<1e-6);
        assert.equal(n.z,sign);
      }
    }
    assert.equal(rims.length,4);
    for(const face of rims)for(const weight of [0,1]){
      const point=(x,y)=>{
        const c=face.find(c=>c.uv.x===x&&c.uv.y===y);
        return c.p.clone().addScaledVector(c.p.clone().fromArray(c.extra.$morph_0_POSITION),weight);
      };
      const u=point(1,0).sub(point(0,0)).normalize(),v=point(0,1).sub(point(0,0)).normalize();
      for(const {n,extra,uv} of face){
        assert.deepEqual(extra.TEXCOORD_1,uv.toArray());
        const normal=n.clone().addScaledVector(n.clone().fromArray(extra.$morph_0_NORMAL),weight);
        const tangent=n.clone().fromArray(extra.TANGENT).addScaledVector(n.clone().fromArray(extra.$morph_0_TANGENT),weight);
        assert.ok(tangent.distanceTo(u)<1e-6);
        assert.ok(normal.cross(tangent).multiplyScalar(extra.TANGENT[3]).distanceTo(v)<1e-6);
      }
    }
  }
});

test('clipped mirror interpolates authored normals and keeps diagonals on faces touching the plane',async()=>{
  const {doc,bin}=unpack(fixture([[-1,0,0],[1,0,0],[1,1,0],[-1,1,0]],[[0,1,3,1,2,3]]));
  const w=writer(doc,bin),part=doc.meshes[0].primitives[0];
  part.extras={arachneFaceGroups:[0,0]};
  part.attributes.NORMAL=w.attribute([0,.6,.8,0,0,1,0,0,1,0,.6,.8],'VEC3',5126);
  const source=w.finish(),op={type:'mirror',axis:'X',mm:0,clip:true};
  const first=await edit(source,op);
  for(const result of [first,await edit(first.bytes,{...op,flip:true},{index:0})]){
    const faces=loadPart(unpack(result.bytes),0).faces;
    const cut=[...faces.values()].flat().filter(c=>c.p.x===0);
    assert.equal(cut.length,4);
    for(const c of cut){
      assert.ok(Math.abs(c.n.y-1/Math.sqrt(10))<1e-6&&Math.abs(c.n.z-3/Math.sqrt(10))<1e-6);
      assert.equal(c.uv.x,0);
    }
  }
  const tangent=await edit(source,{...op,mm:-1000});
  const signature=face=>triangles(face).map(tri=>tri.map(i=>face[i].uv.toArray().join()).sort());
  const expected=signature(loadPart(unpack(source),0).faces.get(0));
  for(const face of loadPart(unpack(tangent.bytes),0).faces.values())assert.deepEqual(signature(face),expected);
});

test('shared geometry instances keep node morph weights on reload and after stack replay',async()=>{
  const {doc,bin}=unpack(fixture([[0,0,0],[1,0,0],[1,1,0]],[[0,1,2]]));
  const w=writer(doc,bin),mesh=doc.meshes[0];
  mesh.weights=[.25];
  doc.nodes[0].weights=[.75];
  mesh.primitives[0].targets=[{POSITION:w.attribute([0,0,2,0,0,2,0,0,2],'VEC3',5126)}];
  const bytes=w.finish();
  const op={type:'geometryNodes',graph:[{type:'ring',count:3,radius:200}],shared:true};
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {Vector3}=await import('three');
  const result=await edit(bytes,op);
  for(const {bytes:b} of [result,await edit(result.bytes,op,{index:0})]){
    const {scene}=await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.length),'');
    assert.equal(scene.children.length,3);
    for(const obj of scene.children){
      assert.equal(obj.morphTargetInfluences[0],.75);
      assert.equal(obj.getVertexPosition(0,new Vector3()).z,1.5);
    }
  }
});

test('independent copy labels survive material registration without invalidating the stack',async()=>{
  const {doc,bin}=unpack(fixture([[0,0,0],[1,0,0],[0,1,0]],[[0,1,2]]));
  const name='面板'.repeat(110);
  doc.materials[0]={name,extras:{sourceMaterial:name,tag:'retain'}};
  doc.materials.push({name:name.slice(0,214)+' · 1-1'});
  for(const type of ['array','mirror']){
    const op={type,axis:'X',count:2,mm:2000,uniqueMaterial:true};
    const result=unpack((await edit(writer(doc,bin).finish(),op)).bytes);
    const clone=result.doc.materials.at(-1);
    assert.equal(Array.from(clone.name).length,220);
    assert.ok(clone.name.endsWith(' · 1-1.1'));
    assert.deepEqual(clone.extras,{sourceMaterial:clone.name,tag:'retain'});
  }
});

test('legacy arrays retain the painted step number when the base mesh is edited',async()=>{
  const input=fixture([[0,0,0],[1,0,0],[0,1,0]],[[0,1,2]]);
  const op={type:'array',axis:'X',count:2,mm:2000,uniqueMaterial:true};
  const {doc,bin}=unpack((await edit(input,op)).bytes);
  delete doc.asset.extras.arachneHardSurface.steps[0].materialStep;
  const result=await edit(writer(doc,bin).finish(),{type:'extrude',triangles:[0],mm:12},{beforeModifiers:true});
  assert.equal(unpack(result.bytes).doc.materials[1].name,doc.materials[1].name);
});
