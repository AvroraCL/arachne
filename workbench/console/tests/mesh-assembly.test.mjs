import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMesh} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,writer,loadPart,worldMatrix,boundary,triangles} from '../mesh-glb.mjs';

const edit=(bytes,type,options={})=>evaluateMesh(bytes,{operation:{node:0,nodes:[0],type,...options}});
const selected=[{primitive:0,selected:[0,1]}];
function worldCorners(file,node,i=0){
  const matrix=worldMatrix(file.doc,node);
  return [...loadPart(file,node,i,true,true).faces.values()].flatMap(face=>
    face.map(c=>[...c.p.clone().applyMatrix4(matrix).toArray(),...c.uv.toArray()]
      .map(x=>Math.round(x*1e5)).join(','))).sort();
}

test('复制网格沿 Z 轴移动一次，副本独立，后续删面不影响原件',async()=>{
  const cube=await primitiveGlb('cube');
  const a=await edit(cube,'duplicateObjects',{offset:[0,0,3]});
  const copied=unpack(a.bytes);
  assert.deepEqual(a.selection.nodes,[1]);
  assert.notEqual(copied.doc.nodes[0].mesh,copied.doc.nodes[1].mesh);
  assert.equal(copied.doc.nodes[1].name,'立方体.001');
  assert.equal(worldMatrix(copied.doc,1).elements[13],3);
  const b=await edit(a.bytes,'deleteElements',{node:1,mode:'face',parts:selected});
  assert.equal(loadPart(unpack(b.bytes),1).faces.size,5);
  assert.deepEqual(worldCorners(unpack(b.bytes),0),worldCorners(unpack(cube),0));
  const c=await edit(b.bytes,'duplicateObjects',{nodes:[1],node:1});
  assert.equal(loadPart(unpack(c.bytes),2).faces.size,5);
  assert.equal(unpack(c.bytes).doc.nodes[2].name,'立方体.002');
  await assert.rejects(edit(c.bytes,'joinObjects',{nodes:[0,0]}),/选择/);
});

test('父子关系保持世界坐标，复制父子分支不会多移动一次',async()=>{
  const cube=await primitiveGlb('cube');
  const a=await edit(cube,'duplicateObjects',{offset:[2,0,3]});
  const b=await edit(a.bytes,'parentObjects',{node:1,nodes:[0,1]});
  assert.deepEqual(worldCorners(unpack(b.bytes),0),worldCorners(unpack(a.bytes),0));
  await assert.rejects(edit(b.bytes,'parentObjects',{nodes:[0,1]}),/循环/);
  const c=await edit(b.bytes,'duplicateObjects',{node:1,nodes:[0,1],offset:[5,0,0]});
  const scene=unpack(c.bytes).doc;
  assert.deepEqual(scene.nodes[3].children,[2]);
  assert.deepEqual(worldMatrix(scene,2).toArray().slice(12,15),[5,0,0]);
  const d=await edit(c.bytes,'unparentObjects',{node:2,nodes:[2]});
  assert.deepEqual(worldCorners(unpack(d.bytes),2),worldCorners(unpack(c.bytes),2));
});

test('旋转、非均匀缩放、负缩放和原点应用后保留模型、UV 和未选子级',async()=>{
  const {doc,bin}=unpack(await primitiveGlb('cube'));
  Object.assign(doc.nodes[0],{children:[1],translation:[1,0,4],scale:[-2,3,1],rotation:[0,0,.6,.8]});
  doc.nodes.push({name:'子',mesh:0,translation:[4,-1,0]});
  const bytes=writer(doc,bin).finish();
  const a=await edit(bytes,'setOrigin',{mode:'cursor',offset:[4,1,2]});
  const b=await edit(a.bytes,'applyTransform',{mode:'all'});
  for(const result of [a,b])for(const id of [0,1])
    assert.deepEqual(worldCorners(unpack(result.bytes),id),worldCorners(unpack(bytes),id));
  assert.deepEqual(worldMatrix(unpack(a.bytes).doc,0).toArray().slice(12,15),[4,2,-1]);
  assert.deepEqual(worldMatrix(unpack(b.bytes).doc,0).toArray().slice(12,15),[0,0,0]);
});

test('合并保留每一段材质、原面和 UV，可按材质和连通部件分离',async()=>{
  const cube=await primitiveGlb('cube');
  const added=await edit(cube,'addPrimitive',{node:null,shape:'plane',position:[1,2,3]});
  const joined=await edit(added.bytes,'joinObjects',{nodes:[0,1]});
  const aggregate=unpack(joined.bytes);
  assert.equal(aggregate.doc.nodes[1].mesh,undefined);
  for(const i of [0,1]){
    assert.equal(loadPart(aggregate,0,i).material,loadPart(unpack(added.bytes),i).material);
    assert.deepEqual(worldCorners(aggregate,0,i),worldCorners(unpack(added.bytes),i));
  }
  for(const method of ['separateMaterial','separateLoose']){
    const result=await edit(joined.bytes,method);
    assert.deepEqual(worldCorners(unpack(result.bytes),2),worldCorners(aggregate,0,1));
  }
});

test('复制或分离一个多边形保留整张面，拒绝空原件',async()=>{
  const cube=await primitiveGlb('cube');
  const a=await edit(cube,'duplicateFaces',{parts:selected,offset:[0,1,0]});
  assert.equal(a.selection.triangles.length,2);
  assert.equal(loadPart(unpack(a.bytes),0).faces.size,7);
  const b=await edit(a.bytes,'separateFaces',{parts:a.selection.parts.map(({primitive,triangles})=>({primitive,selected:triangles}))});
  assert.deepEqual(worldCorners(unpack(b.bytes),0),worldCorners(unpack(cube),0));
  assert.equal(loadPart(unpack(b.bytes),1).faces.size,1);
  await assert.rejects(edit(b.bytes,'separateFaces',{node:1,parts:selected}),/全部面/);
});

test('face winding stays local, recalculates closed shells and preserves UV corners and custom normals',async()=>{
  const cube=await primitiveGlb('cube'),all=[{primitive:0,selected:Array.from({length:12},(_,i)=>i)}];
  function directions(bytes){
    const faces=loadPart(unpack(bytes),0,0,true).faces;
    return [...faces.values()].map(f=>{
      const [a,b,c]=f.map(v=>v.p);
      const n=b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      assert.ok(f.every(v=>v.n.dot(n)>.999));
      return Math.sign(a.dot(n));
    });
  }
  const flipped=await edit(cube,'flipNormals',{parts:selected});
  assert.deepEqual(directions(flipped.bytes),[-1,1,1,1,1,1]);
  assert.deepEqual(worldCorners(unpack(flipped.bytes),0),worldCorners(unpack(cube),0));
  const repaired=await edit(flipped.bytes,'normalsOutside',{parts:selected});
  assert.deepEqual(directions(repaired.bytes),Array(6).fill(1));
  const inside=await edit(repaired.bytes,'normalsInside',{parts:all});
  assert.deepEqual(directions(inside.bytes),Array(6).fill(-1));
  const outside=await edit(inside.bytes,'normalsOutside',{parts:all});
  assert.deepEqual(directions(outside.bytes),Array(6).fill(1));
  assert.deepEqual(worldCorners(unpack(outside.bytes),0),worldCorners(unpack(cube),0));
});

test('triangle to quad round trip and marked seams feed the unwrap planner and survive replay',async()=>{
  const cube=await primitiveGlb('cube');
  const tri=await edit(cube,'triangulateFaces',{parts:selected});
  const file=unpack(tri.bytes),mesh=loadPart(file,0,0,true);
  assert.equal(mesh.faces.size,7);
  const paired=await edit(tri.bytes,'joinTriangles',{parts:selected});
  assert.deepEqual(worldCorners(unpack(paired.bytes),0),worldCorners(unpack(cube),0));
  const [a,b]=mesh.faces.values();
  const diagonal=a.flatMap((c,i)=>b.some(other=>other.id===c.id)?[i]:[]);
  assert.equal(diagonal.length,2);
  const edge=[{primitive:0,selected:diagonal}];
  const marked=await edit(tri.bytes,'markSeam',{parts:edge});
  assert.equal(marked.selection.edges.length,2);
  const material=file.doc.materials[0].name;
  const operation={type:'uvAtlas',method:'unwrap',material,margin:4,angle:60,rotate:false};
  assert.equal((await evaluateMesh(tri.bytes,{operation,preview:true})).count,6);
  assert.equal((await evaluateMesh(marked.bytes,{operation,preview:true})).count,7);
  await assert.rejects(edit(marked.bytes,'joinTriangles',{parts:selected}),/接缝/);
  const unwrapped=await evaluateMesh(marked.bytes,{operation});
  const copied=await edit(unwrapped.bytes,'duplicateObjects',{offset:[0,0,3]});
  assert.equal(loadPart(unpack(copied.bytes),1,0,true).seams.length,1);
  const cleared=await edit(marked.bytes,'clearSeam',{parts:[{primitive:0,selected:marked.selection.edges}]});
  assert.equal((await evaluateMesh(cleared.bytes,{operation,preview:true})).count,6);
});

test('边和顶点均可封闭真实开口，保留原 UV，拒绝闭合网格和残缺选择',async()=>{
  const cube=await primitiveGlb('cube',true);
  const open=await edit(cube,'deleteElements',{mode:'face',parts:selected});
  const mesh=loadPart(unpack(open.bytes),0,0,true);
  const rim=boundary([...mesh.faces.values()]).flatMap(([a,b])=>[a.id,b.id]);
  assert.equal(rim.length,8);
  for(const type of ['fillEdges','fillVertices']){
    const result=await edit(open.bytes,type,{parts:[{primitive:0,selected:rim}]});
    const filled=loadPart(unpack(result.bytes),0,0,true);
    assert.equal(filled.faces.size,6);
    assert.equal(boundary([...filled.faces.values()]).length,0);
    const original=[...mesh.faces.values()].flatMap(f=>f.map(c=>c.uv.toArray()));
    const surfaces=[...filled.faces.values()];
    assert.deepEqual(surfaces.slice(0,5).flatMap(f=>f.map(c=>c.uv.toArray())),original);
    const face=surfaces.at(-1);
    for(const tri of triangles(face)){
      const [a,b,c]=tri.map(i=>face[i].uv.clone());
      assert.ok(b.sub(a).cross(c.sub(a))<0);
    }
  }
  await assert.rejects(edit(open.bytes,'fillEdges',{parts:[{primitive:0,selected:rim.slice(2)}]}),/闭合/);
  await assert.rejects(edit(cube,'fillEdges',{parts:[{primitive:0,selected:[0,1]}]}),/开口/);
});
test('桥接两圈独立开口，生成四边面并检查绕序',async()=>{
  const cube=await primitiveGlb('cube',true);
  const face=loadPart(unpack(cube),0,0,true).faces.values().next().value;
  const normal=face[1].p.clone().sub(face[0].p).cross(face[2].p.clone().sub(face[0].p)).normalize();
  const result=await edit(cube,'duplicateFaces',{parts:selected,offset:[normal.x*3,-normal.z*3,normal.y*3]});
  const duplicate=loadPart(unpack(result.bytes),0,0,true);
  const copyId=duplicate.triFaces.at(-1);
  // Remove the corresponding cap and connect the resulting rims.
  const opened=await edit(result.bytes,'deleteElements',{mode:'face',parts:selected});
  const openMesh=loadPart(unpack(opened.bytes),0,0,true),parts=[{primitive:0,selected:boundary([...openMesh.faces.values()]).flatMap(([a,b])=>[a.id,b.id])}];
  assert.equal(parts[0].selected.length,16);assert.ok(copyId!=null);
  const joined=await edit(opened.bytes,'bridgeEdges',{parts});
  const mesh=loadPart(unpack(joined.bytes),0,0,true);
  assert.equal(mesh.faces.size,10);
  assert.equal(boundary([...mesh.faces.values()]).length,0);
  const chart=new Map();
  for(const f of [...mesh.faces.values()].slice(-4)){
    assert.ok(f.reduce((s,c,i)=>s+c.uv.cross(f[(i+1)%f.length].uv),0)<-1e-12);
    for(const c of f){
      if(chart.has(c.id))assert.deepEqual(c.uv,chart.get(c.id));
      chart.set(c.id,c.uv);
    }
  }
  assert.equal(chart.size,8);
});

test('切刀沿相邻面插入共享顶点、插值 UV，融并新边保留表面与几何历史',async()=>{
  const cube=await primitiveGlb('cube',true),source=loadPart(unpack(cube),0,0,true,true);
  const first=[...source.faces.values()][0];
  const cuts=[[0,[first[0].id,first[1].id,.25],[first[2].id,first[3].id,.75]]];
  const sliced=await edit(cube,'knife',{parts:[{primitive:0,cuts}]});
  const result=loadPart(unpack(sliced.bytes),0,0,true);
  assert.equal(result.faces.size,7);
  assert.equal(boundary([...result.faces.values()]).length,0);
  assert.equal(sliced.selection.edges.length,2);
  const drawn=[...result.faces.values()][0],expected=first[0].uv.clone().lerp(first[1].uv,.25);
  assert.ok(drawn.some(c=>c.uv.distanceTo(expected)<1e-6));
  const parts=[{primitive:0,selected:sliced.selection.edges}];
  const merged=await edit(sliced.bytes,'dissolveEdges',{parts});
  const after=loadPart(unpack(merged.bytes),0,0,true);
  assert.equal(after.faces.size,6);
  assert.equal(boundary([...after.faces.values()]).length,0);
  assert.equal(after.triFaces.length,result.triFaces.length);
  const repeated=await edit(merged.bytes,'duplicateObjects',{offset:[1,2,0]});
  assert.equal(loadPart(unpack(repeated.bytes),1,0,true).faces.size,6);
  const marked=await edit(sliced.bytes,'markSeam',{parts});
  await assert.rejects(edit(marked.bytes,'dissolveEdges',{parts:[{primitive:0,selected:marked.selection.edges}]}),/接缝/);
  await assert.rejects(edit(cube,'knife',{parts:[{primitive:0,cuts:[[0,cuts[0][1],cuts[0][1]]]}]}),/重合/);
});
test('融并共面内部顶点时重建单一边界，不留下洞',async()=>{
  const {planMeshFaces}=await import('../public/uv-selection-geometry.mjs');
  const points=[[0,0],[2,0],[2,2],[0,2],[1,1]].map(([x,y],id)=>[id,[x,y,0],[x/2,y/2]]);
  const faces=[0,1,2,3].map(i=>[points[i],points[(i+1)%4],points[4]]);
  const request={mode:'dissolveVertices',faces,selected:[],picked:[4]};
  const {groups:[group]}=planMeshFaces(request);
  assert.deepEqual(group.ring.map(([r,i])=>faces[r][i][0]),[0,1,2,3]);
  assert.throws(()=>planMeshFaces({...request,picked:[0,1,2,3,4]}),/孔洞|简单面/);
});

test('局部细分共用中点，保留两侧 UV 和接缝，选中新边可再次细分',async()=>{
  const bytes=await primitiveGlb('cube',true);
  const src=loadPart(unpack(bytes),0),[a,b]=src.faces.values().next().value;
  const pair=[a,b].map(c=>src.renderIds.indexOf(c.id));
  const marked=await edit(bytes,'markSeam',{parts:[{primitive:0,selected:pair}]});
  const cut=await edit(marked.bytes,'subdivideEdges',{parts:[{primitive:0,selected:marked.selection.edges}]});
  const mesh=loadPart(unpack(cut.bytes),0);
  assert.equal(mesh.seams.length,2);
  assert.equal(cut.selection.edges.length,4);
  const mid=a.p.clone().lerp(b.p,.5);
  const corners=[...mesh.faces.values()].flat().filter(c=>c.p.distanceTo(mid)<1e-6);
  assert.ok(corners.some(c=>c.uv.distanceTo(a.uv.clone().lerp(b.uv,.5))<1e-6));
  const again=await edit(cut.bytes,'subdivideEdges',{parts:[{primitive:0,selected:cut.selection.edges}]});
  assert.equal(again.selection.edges.length,8);
});

test('四边面四边一起细分得到四块，选中八条外边和四条内边',async()=>{
  const bytes=await primitiveGlb('plane',true),m=loadPart(unpack(bytes),0);
  const face=m.faces.values().next().value;
  const edges=face.flatMap((c,i)=>[c,face[(i+1)%face.length]].map(v=>m.renderIds.indexOf(v.id)));
  const result=await edit(bytes,'subdivideEdges',{parts:[{primitive:0,selected:edges}]});
  const after=loadPart(unpack(result.bytes),0);
  assert.deepEqual([...after.faces.values()].map(f=>f.length),[4,4,4,4]);
  assert.equal(result.selection.edges.length,24);
});

test('多次细分按四边面双线性插值，预览与确认一致，限制无效次数',async()=>{
  const bytes=await primitiveGlb('plane',true),m=loadPart(unpack(bytes),0);
  const face=m.faces.values().next().value;
  const edges=face.flatMap((c,i)=>[c,face[(i+1)%face.length]].map(v=>m.renderIds.indexOf(v.id)));
  const operation={type:'subdivideEdges',node:0,count:3,parts:[{primitive:0,selected:edges}]};
  const preview=await evaluateMesh(bytes,{operation,preview:true});
  const result=await evaluateMesh(bytes,{operation});
  const after=loadPart(unpack(result.bytes),0);
  assert.equal(after.faces.size,16);
  assert.equal(new Set(after.renderIds).size,25);
  assert.equal(result.selection.edges.length,80);
  assert.equal(preview.faceCount,after.faces.size);
  const center=face.reduce((v,c)=>v.addScaledVector(c.uv,.25),face[0].uv.clone().setScalar(0));
  assert.ok([...after.faces.values()].flat().some(c=>c.uv.distanceTo(center)<1e-6));
  for(const count of [0,1.5,65])await assert.rejects(evaluateMesh(bytes,{operation:{...operation,count}}),/切割次数/);
});

test('按松散部件分离跨材质追踪同一顶点表，保留独立表的重合面',async()=>{
  function square(extra=false){
    const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],
      nodes:[{mesh:0}],materials:[{name:'A'},{name:'B'}],meshes:[],scenes:[{nodes:[0]}],scene:0};
    const out=writer(doc,Buffer.alloc(0));
    const points=[0,0,0,1,0,0,1,1,0,0,0,0,1,1,0,0,1,0];
    const positions=()=>out.attribute(points,'VEC3',5126,{arachneVertexGroups:[0,1,2,0,2,5]});
    const attributes={POSITION:positions(),TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,0,1,1,0,1],'VEC2',5126)};
    const primitives=[{material:0,attributes,indices:out.attribute([0,1,2],'SCALAR',5125)},
      {material:1,attributes,indices:out.attribute([3,4,5],'SCALAR',5125)}];
    if(extra)primitives.push({...primitives[0],attributes:{...attributes,POSITION:positions()}});
    doc.meshes.push({primitives});
    return out.finish();
  }
  await assert.rejects(edit(square(),'separateLoose'),/已连成一体/);
  const byMaterial=unpack((await edit(square(),'separateMaterial')).bytes);
  assert.equal(byMaterial.doc.nodes.length,2);
  const separated=unpack((await edit(square(true),'separateLoose')).bytes);
  assert.equal(separated.doc.nodes.length,2);
  const materials=i=>separated.doc.meshes[separated.doc.nodes[i].mesh].primitives.map(p=>p.material);
  assert.deepEqual(materials(0),[0,1]);
  assert.deepEqual(materials(1),[0]);
});

test('应用变换和合并后的松散分离保留同物体跨材质连接，不连接共享网格的不同实例',async()=>{
  const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],
    nodes:[{mesh:0,scale:[-1,2,1]},{mesh:0,translation:[3,0,0]}],
    materials:[{name:'A'},{name:'B'}],meshes:[],scenes:[{nodes:[0,1]}],scene:0};
  const out=writer(doc,Buffer.alloc(0));
  const attributes={POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,1],'VEC2',5126)};
  doc.meshes.push({primitives:[[0,1,2],[0,2,3]].map((indices,material)=>({
    attributes,material,indices:out.attribute(indices,'SCALAR',5125)}))});
  const bytes=out.finish(),original=unpack(bytes);
  const baked=await edit(bytes,'applyTransform',{mode:'all',nodes:[0,1]});
  await assert.rejects(edit(baked.bytes,'separateLoose'),/已连成一体/);
  const centered=await edit(bytes,'setOrigin',{mode:'bounds'});
  await assert.rejects(edit(centered.bytes,'separateLoose'),/已连成一体/);
  for(const source of [bytes,baked.bytes]){
    const joined=await edit(source,'joinObjects',{nodes:[0,1]});
    const separate=await edit(joined.bytes,'separateLoose');
    assert.deepEqual(separate.selection.nodes,[2]);
    const result=unpack(separate.bytes);
    for(const [from,to] of [[0,0],[1,2]])for(const slot of [0,1]){
      assert.equal(loadPart(result,to,slot).material,slot);
      assert.deepEqual(worldCorners(result,to,slot),worldCorners(original,from,slot));
    }
  }
});
