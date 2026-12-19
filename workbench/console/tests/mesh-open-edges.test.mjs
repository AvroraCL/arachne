import {planMeshFaces} from '../public/uv-selection-geometry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMesh} from '../hard-surface.mjs';
import {unpack,loadPart,writer,boundary,worldMatrix} from '../mesh-glb.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {duplicatePreview} from '../public/model-duplicate-preview.mjs';
import {BufferGeometry,Float32BufferAttribute,Matrix4,Mesh,Scene,Vector3} from 'three';

function strips(){
  const doc={asset:{version:'2.0'},nodes:[{mesh:0,scale:[2,1,3]}],meshes:[],accessors:[],bufferViews:[],buffers:[{}],
    scenes:[{nodes:[0]}],scene:0,materials:[{name:'plate'}]};
  const out=writer(doc,Buffer.alloc(0)),points=[];
  for(const y of [0,1,2,3])for(const x of [0,1,2])points.push([x,y,0]);
  const indices=[0,1,3,1,4,3,1,2,4,2,5,4];
  const uv=out.attribute(points.flatMap(([x,y])=>[x*.1,y*.1]),'VEC2',5126);
  doc.meshes.push({primitives:[{material:0,attributes:{
    POSITION:out.attribute(points.flat(),'VEC3',5126),TEXCOORD_0:uv,TEXCOORD_1:uv
  },indices:out.attribute([...indices,...indices.map(i=>i+6)],'SCALAR',5125)}]});
  return out.finish();
}
const edit=(bytes,type,selected,offset)=>evaluateMesh(bytes,{operation:{node:0,type,parts:[{primitive:0,selected}],offset}});
test('桥接两段独立开放边，不能偷偷闭合首尾或覆盖已有边',async()=>{
  const bytes=strips();
  const r=await edit(bytes,'bridgeEdges',[5,4,6,7,4,3,7,8]);
  const m=loadPart(unpack(r.bytes),0);
  assert.equal(m.faces.size,10);
  assert.equal(boundary([...m.faces.values()]).length,10);
  assert.equal(r.selection.edges.length,8);
  assert.equal(inspectObject(r.bytes,0).winding,0);
  await edit(r.bytes,'markSeam',r.selection.edges);
  const operation={type:'bridgeEdges',node:0,segments:3,ease:true,parts:[{primitive:0,selected:[3,4,4,5,6,7]}]};
  const uneven=await evaluateMesh(bytes,{operation});
  const faces=[...loadPart(unpack(uneven.bytes),0).faces.values()];
  assert.equal(faces.length,14);
  const coords=new Map();
  for(const c of faces.slice(8).flat()){
    const pair=[c.uv.toArray(),c.extra.TEXCOORD_1];
    if(coords.has(c.id))assert.deepEqual(pair,coords.get(c.id));
    coords.set(c.id,pair);
  }
  assert.equal(coords.size,11);
  const report=inspectObject(uneven.bytes,0);
  assert.equal(report.degenerate+report.winding+report.nonManifold,0);
  assert.equal((await evaluateMesh(bytes,{operation,preview:true})).faceCount,uneven.faceCount);
  await assert.rejects(evaluateMesh(bytes,{operation:{...operation,twist:1}}),/扭转/);
  await assert.rejects(edit(bytes,'bridgeEdges',[3,4,4,5]),/两段/);
  await assert.rejects(edit(bytes,'fillEdges',[3,4,4,5]),/闭合/);
});
test('连续挤出共享顶点，使用世界坐标，保留原 UV 并返回外侧选区',async()=>{
  const bytes=strips(),src=loadPart(unpack(bytes),0);
  const r=await edit(bytes,'extrudeEdges',[3,4,4,5],[0,-.6,0]);
  const file=unpack(r.bytes),m=loadPart(file,0),matrix=worldMatrix(file.doc,0);
  assert.equal(m.faces.size,10);
  assert.equal(new Set(m.renderIds).size,15);
  assert.equal(r.selection.edges.length,4);
  const old=[...src.faces.values()].flat(),after=[...m.faces.values()].flat();
  for(const [i,c] of old.entries()){
    assert.deepEqual(c.uv,after[i].uv);
    assert.deepEqual(c.extra,after[i].extra);
  }
  for(const i of r.selection.edges){
    const p=after.find(c=>c.id===m.renderIds[i]).p.clone().applyMatrix4(matrix);
    assert.ok(Math.abs(p.z-.6)<1e-6);
  }
  const again=await edit(r.bytes,'extrudeEdges',r.selection.edges,[0,-.3,0]);
  assert.equal(inspectObject(again.bytes,0).winding,0);
  await assert.rejects(edit(bytes,'extrudeEdges',[1,4],[0,-1,0]),/开放边/);
  await assert.rejects(edit(bytes,'extrudeEdges',[3,4],[1,0,0]),/非零距离/);
});
test('边挤出预览只生成选边侧壁，取消后不改变原网格',()=>{
  const scene=new Scene(),geo=new BufferGeometry();
  geo.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,2,0,0],3));
  const mesh=new Mesh(geo);mesh.userData.original={userData:{modelingPrimitive:'0:0'}};
  mesh.position.x=1;mesh.updateMatrixWorld();
  const preview=duplicatePreview({scene},[mesh],()=>({userData:{modelingId:0}}),
    {type:'extrudeEdges',node:0,parts:[{primitive:0,selected:[0,1,1,2]}]});
  preview.update(new Matrix4().makeTranslation(0,2,0));
  const sides=scene.children[0].children[0].geometry;
  assert.equal(sides.index.count,12);
  assert.deepEqual(new Vector3().fromBufferAttribute(sides.attributes.position,7).toArray(),[3,2,0]);
  preview.dispose();assert.equal(scene.children.length,0);
  assert.equal(geo.attributes.position.getY(2),0);
});

test('闭合桥接在短环回绕时仍能生成无翻折的单块 UV',()=>{
  const ring=(n,id,z)=>Array.from({length:n},(_,i)=>{
    const t=2*Math.PI*i/n;
    return [id+i,[Math.cos(t),Math.sin(t),z],[0,0]];
  });
  for(const [a,b] of [[3,4],[4,3],[6,8],[8,6],[8,16],[16,8]]){
    const faces=[ring(a,0,0),ring(b,a,1).reverse()];
    const picked=faces.flatMap(f=>f.flatMap(([id],i)=>[id,f[(i+1)%f.length][0]]));
    const plan=planMeshFaces({mode:'bridgeEdges',picked,selected:[],faces,segments:5,bridgeUV:true,nextVertex:a+b});
    const uv=new Map(plan.uv);
    assert.equal(uv.size,a+b+4*Math.max(a,b));
    for(const face of plan.faces){
      const points=face.map(id=>uv.get(id));
      for(let i=0;i<points.length;i++){
        const [x,y]=points[i],[u,v]=points[(i+1)%points.length],[s,t]=points[(i+2)%points.length];
        assert.ok((u-x)*(t-y)-(v-y)*(s-x)<-1e-12);
      }
    }
  }
});
