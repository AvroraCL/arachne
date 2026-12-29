import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {unpack,loadPart,writer,worldMatrix} from '../mesh-glb.mjs';

const edit=(bytes,operation)=>evaluateMesh(bytes,{operation});
const remove=(mode,selected,primitive=0)=>({type:'deleteElements',node:0,mode,parts:[{primitive,selected}]});
const attributes=face=>face.map(c=>[...c.p.toArray(),...c.uv.toArray(),...c.n.toArray()].join(',')).sort();

test('顶点、边、面删除仅移除相邻面，保留其他面的 UV、法线和材质',async()=>{
  const bytes=await primitiveGlb('cube'),before=loadPart(unpack(bytes),0);
  const faces=[...before.faces.values()],edge=faces[0].slice(0,2).map(c=>before.renderIds.indexOf(c.id));
  for(const [mode,selected,n] of [['vertex',[edge[0]],3],['edge',edge,4],['face',[0,1],5]]){
    const result=await edit(bytes,remove(mode,selected)),after=loadPart(unpack(result.bytes),0);
    assert.equal(after.faces.size,n);
    assert.equal(after.material,before.material);
    const kept=faces.filter(face=>mode==='face'?face!==faces[0]:!selected.every(i=>face.some(c=>c.id===before.renderIds[i])));
    assert.deepEqual([...after.faces.values()].map(attributes),kept.map(attributes));
    assert.equal(meshHistory(result.bytes).at(-1).mode,mode);
  }
});

test('删除父物体保留子物体世界变换和共享网格，拒绝重复或过期选区',async()=>{
  const {doc,bin}=unpack(await primitiveGlb('cube'));
  doc.nodes[0].translation=[3,2,1];doc.nodes[0].children=[1];
  doc.nodes.push({mesh:0,name:'共享',translation:[0,3,0]});
  const bytes=writer(doc,bin).finish(),op={type:'deleteObjects',nodes:[0]};
  const result=await edit(bytes,op),file=unpack(result.bytes);
  assert.equal(file.doc.nodes[0].mesh,undefined);
  assert.deepEqual(worldMatrix(file.doc,1),worldMatrix(doc,1));
  assert.equal(loadPart(file,1).faces.size,6);
  await assert.rejects(edit(result.bytes,op));
  await assert.rejects(edit(bytes,{...op,nodes:[1,1]}));
  await assert.rejects(edit(bytes,{...op,nodes:[1,2]}));
  await assert.rejects(edit(bytes,remove('face',[0,99])));
  await assert.rejects(edit(bytes,remove('edge',[0])));
});

test('删空一个材质槽后，后续删除重放仍指向正确网格',async()=>{
  const cube=await primitiveGlb('cube'),added=await edit(cube,{type:'addPrimitive',shape:'plane',node:0});
  const compact=await edit(added.bytes,remove('face',[0],1));
  const doc=unpack(compact.bytes).doc;
  assert.equal(doc.meshes[doc.nodes[0].mesh].primitives.length,1);
  assert.equal(loadPart(unpack(compact.bytes),0).faces.size,6);
  const last=await edit(compact.bytes,remove('face',[0,2,4,6,8,10]));
  assert.equal(unpack(last.bytes).doc.nodes[0].mesh,undefined);
  const next=await edit(last.bytes,{type:'addPrimitive',shape:'cube'});
  assert.equal(loadPart(unpack(next.bytes),1).faces.size,6);
});

test('仅面保留松散边，共享边不重复，普通删除不生成线框',async()=>{
  const cube=await primitiveGlb('cube');
  const cut=async selected=>unpack((await edit(cube,{...remove('face',selected),keepEdges:true})).bytes).doc.nodes[0];
  assert.equal((await cut([0])).extras?.arachneLooseEdges,undefined);
  const wire=await cut([0,2,4,6,8,10]);
  assert.equal(wire.mesh,undefined);
  assert.equal(wire.extras.arachneLooseEdges.length,12*6);
  const hole=await cut([0,4]);
  assert.equal(hole.extras.arachneLooseEdges.length,6);
  const plain=await edit(cube,remove('face',[0,4]));
  assert.equal(unpack(plain.bytes).doc.nodes[0].extras?.arachneLooseEdges,undefined);
});

test('松散边按共享端点编辑，支持连续重放和删除，拒绝不存在的边',async()=>{
  const cube=await primitiveGlb('cube');
  const wire=await edit(cube,{...remove('face',[0,2,4,6,8,10]),keepEdges:true});
  const lines=result=>unpack(result.bytes).doc.nodes[0].extras?.arachneLooseEdges;
  const patch=(mode,selected,positions)=>({type:'editLooseEdges',node:0,mode,selected,positions});
  const moved=await edit(wire.bytes,patch('move',[0],[7,8,9]));
  assert.equal(lines(moved).filter(v=>v===7).length,3);
  assert.equal(lines(moved).length,72);
  await assert.rejects(edit(moved.bytes,patch('edge',[1,1])));
  await assert.rejects(edit(moved.bytes,patch('move',[99],[0,0,0])));
  await assert.rejects(edit(moved.bytes,patch('move',[1],[7,8,9])),/顶点重合/);
  const less=await edit(moved.bytes,patch('edge',[1,0]));
  assert.equal(lines(less).length,66);
  const corner=await edit(moved.bytes,patch('vertex',[0]));
  assert.equal(lines(corner).length,54);
  assert.ok(!lines(corner).includes(7));
  const empty=await edit(wire.bytes,patch('vertex',[0,1,2,3,4,5,6,7]));
  assert.equal(lines(empty),undefined);
  assert.equal(empty.selection.deleted,true);
  const hole=await edit(cube,{...remove('face',[0,4]),keepEdges:true});
  const cleaned=await edit(hole.bytes,patch('edge',[0,1]));
  assert.equal(lines(cleaned),undefined);
  assert.equal(loadPart(unpack(cleaned.bytes),0).faces.size,4);
});

test('混合变换只记一步，接缝保持连接，保留材质和 UV，任一选区失效则整步失败',async()=>{
  const cube=await primitiveGlb('cube');
  const cut=await edit(cube,{...remove('face',[0,4]),keepEdges:true});
  const file=unpack(cut.bytes),mesh=loadPart(file,0);
  const wire=f=>f.doc.nodes[0].extras.arachneLooseEdges;
  const corners=m=>[...m.faces.values()].flat();
  const shifted=xyz=>xyz.map((n,i)=>i%3?n:n+1);
  const surface={node:0,primitive:0,vertices:mesh.renderIds.map((_,i)=>i),
    positions:mesh.renderIds.flatMap(id=>shifted(corners(mesh).find(c=>c.id===id).p.toArray()))};
  const edge={node:0,primitive:-1,vertices:[0,1],positions:shifted(wire(file))};
  const op={type:'transformGeometry',node:0,targets:[edge,surface]};
  const moved=await edit(cut.bytes,op),out=unpack(moved.bytes),after=loadPart(out,0);
  assert.equal(meshHistory(moved.bytes).length,meshHistory(cut.bytes).length+1);
  assert.deepEqual(wire(out),edge.positions);
  assert.equal(after.material,mesh.material);
  assert.deepEqual(corners(after).map(c=>[...c.p.toArray(),...c.uv.toArray()]),
    corners(mesh).map(c=>[...shifted(c.p.toArray()),...c.uv.toArray()]));
  for(const targets of [[edge,edge],[edge,{...surface,vertices:[999],positions:[0,0,0]}],
    [surface,{...edge,vertices:[0,999]}],[surface,{...edge,positions:[1,2]}]]){
    await assert.rejects(edit(cut.bytes,{...op,targets}));
  }
  assert.deepEqual(wire(unpack(cut.bytes)),wire(file));
});
