import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {inflateSync} from 'node:zlib';
import {bindUVLayout} from '../model-registration.mjs';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {uvMeshTopology} from '../public/uv-selection-geometry.mjs';
import {uvTopology,pickUV,uvTransform,uvBounds} from '../public/uv-topology.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','盒子']);
function fixture(){
  const uv=[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1],[1,1],[.5,.25],[.5,.5]];
  const data=uvMeshTopology({positions:uv.map(p=>[...p,0]),uv,indices:uv.map((_,i)=>i)});
  return {...data,node:0,primitive:0,faces:[0,0,1]};
}
test('UV islands span duplicated rows, stay separate at point contacts and preserve authored quads',()=>{
  const part=fixture(),mesh=uvTopology([part]);
  assert.deepEqual(part.rows,[0,1,2,0,2,3,2,4,5]);
  assert.deepEqual(mesh.groups.map(g=>g.length),[6,7,2,2]);
  assert.equal(pickUV(mesh,3,[.3,.7],.01),0);
  assert.equal(pickUV(mesh,2,[.6,.55],.01),1);
  assert.equal(pickUV(mesh,1,[.3,.3],.01),-1);
  assert.equal(pickUV(mesh,0,[0,0],.01),0);
  assert.equal(pickUV(mesh,3,[-1,-1],.01),-1);
});
test('transforms preview from the starting state, restore on cancel and reject out-of-range UVs',()=>{
  const mesh=uvTopology([fixture()]),original=structuredClone(mesh.points);
  const tx=uvTransform(mesh,[0,1,2,3]);
  assert.equal(tx.preview([1,0]),false);
  assert.equal(tx.preview([0,0],Math.PI/2,.5),true);
  assert.deepEqual(uvBounds(mesh.points,[0,1,2,3]),{center:[.5,.5],width:.5,height:.5});
  assert.equal(tx.changes()[0].points.length,4);
  tx.restore();assert.deepEqual(mesh.points,original);assert.deepEqual(tx.changes(),[]);
});
function operation(file){
  const material=file.doc.materials[0].name;
  return {type:'uvEdit',material,changes:[{node:0,primitive:0,points:[[0,.315,.465]]}]};
}
test('write changes only on the selected instance, keeping position, normal and index data',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,name:'副本'});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish(),before=unpack(bytes),op=operation(before);
  const after=unpack((await evaluateMesh(bytes,{operation:op})).bytes);
  const [a,b]=after.doc.nodes.map(n=>after.doc.meshes[n.mesh].primitives[0]);
  assert.deepEqual(b,before.doc.meshes[0].primitives[0]);
  assert.equal(a.attributes.POSITION,b.attributes.POSITION);
  assert.equal(a.attributes.NORMAL,b.attributes.NORMAL);
  assert.equal(a.indices,b.indices);
  assert.notEqual(a.attributes.TEXCOORD_0,b.attributes.TEXCOORD_0);
  assert.deepEqual(after.bin.subarray(0,bin.length),bin);
  const {layout}=readUVLayout(after,op.material);
  assert.deepEqual(layout[0].vertices[0],[Math.fround(.315),Math.fround(.465)]);
  assert.deepEqual(layout[1].vertices,readUVLayout(before,op.material).layout[1].vertices);
  op.changes[0].points[0][1]=2;
  await assert.rejects(evaluateMesh(bytes,{operation:op}),/贴图范围/);
});
test('UV changes on a model with inset history survive a subsequent stack replay',async()=>{
  const inset={node:0,type:'inset',mm:150,triangles:[0]};
  const {bytes}=await evaluateMesh(cube(),{operation:inset});
  const op=operation(unpack(bytes));
  const changed=await evaluateMesh(bytes,{operation:op});
  assert.deepEqual(meshHistory(changed.bytes),meshHistory(bytes));
  const again=await evaluateMesh(changed.bytes,{operation:inset,index:0});
  assert.deepEqual(readUVLayout(unpack(again.bytes),op.material).layout[0].vertices[0],[Math.fround(.315),Math.fround(.465)]);
});

const atlas=(bytes,method='unwrap',options={})=>({type:'uvAtlas',material:unpack(bytes).doc.materials[0].name,
  angle:60,margin:8,rotate:true,method,...options});

function checkPacking(mesh,gap){
  const boxes=mesh.groups[3].map(ids=>{
    const {center:[x,y],width:w,height:h}=uvBounds(mesh.points,ids);
    return [x-w/2,y-h/2,x+w/2,y+h/2];
  });
  for(const [i,[l,t,r,b]] of boxes.entries()){
    assert.ok(Math.min(l,t,1-r,1-b)>=gap-1e-7);
    for(const [x,y,u,v] of boxes.slice(0,i))
      assert.ok(Math.max(l-u,t-v,x-r,y-b)>=gap-1e-7);
  }
}

test('auto unwrap previews match the saved cube, with padded non-overlapping islands and repeatable results',async()=>{
  const bytes=cube(),operation=atlas(bytes);
  const preview=await evaluateMesh(bytes,{preview:true,operation});
  assert.equal(preview.count,6);
  const saved=await evaluateMesh(bytes,{operation});
  assert.deepEqual(saved.bytes,(await evaluateMesh(bytes,{operation})).bytes);
  const {layout}=readUVLayout(unpack(saved.bytes),operation.material);
  const mesh=uvTopology(layout);
  assert.equal(mesh.groups[3].length,6);
  for(const [i,p] of layout.entries())assert.deepEqual(p.corners.map(id=>p.vertices[id]),preview.coords[i].map(v=>v.map(Math.fround)));
  checkPacking(mesh,8/4096);
  for(const options of [{angle:0},{margin:-1},{margin:129},{method:'invalid'}])
    await assert.rejects(evaluateMesh(bytes,{operation:{...operation,...options}}),/参数|间距/);
});

test('packing preserves all edge length ratios without changing island connectivity or mirror orientation',async()=>{
  const bytes=cube(),operation=atlas(bytes,'pack',{margin:24,rotate:false});
  function layout(b){return uvTopology(readUVLayout(unpack(b),operation.material).layout);}
  const before=layout(bytes),after=layout((await evaluateMesh(bytes,{operation})).bytes);
  assert.deepEqual(after.groups,before.groups);checkPacking(after,24/4096);
  let scale;
  for(const {ids:[a,b]} of before.edges){
    const diff=(mesh,i)=>mesh.points[a][i]-mesh.points[b][i];
    for(const i of [0,1]){
      if(Math.abs(diff(before,i))>.001)scale??=diff(after,i)/diff(before,i);
      if(scale)assert.ok(scale>0&&Math.abs(diff(after,i)-scale*diff(before,i))<1e-6);
    }
  }
  assert.ok(scale);
});

test('an indexed hinge splits on a steep angle and retains all attributes and vertex groups at the seam',async()=>{
  const {doc,bin}=unpack(cube()),out=writer(doc,bin);
  const a={POSITION:out.attribute([0,0,0, 1,0,0, 0,1,0, 0,0,1],'VEC3',5126,{arachneVertexGroups:[0,1,2,3]}),
    NORMAL:out.attribute([0,1,0, 0,1,0, 0,0,1, 0,1,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0, 1,0, 0,1, 1,1],'VEC2',5126),
    TEXCOORD_1:out.attribute([0,0, .5,.2, 1,1, .8,.9],'VEC2',5126)};
  const indices=[0,1,2,1,0,3];
  doc.meshes[0].primitives=[{attributes:a,indices:out.attribute(indices,'SCALAR',5125),material:0}];
  const bytes=out.finish(),operation=atlas(bytes);
  const after=unpack((await evaluateMesh(bytes,{operation})).bytes),part=after.doc.meshes[0].primitives[0];
  assert.equal(after.doc.accessors[part.attributes.POSITION].count,6);
  const remap=rows(after,part.indices,'SCALAR').flat();
  assert.deepEqual(remap.map(i=>after.doc.accessors[part.attributes.POSITION].extras.arachneVertexGroups[i]),indices);
  for(const attr of ['POSITION','NORMAL','TEXCOORD_1']){
    const kind=attr==='TEXCOORD_1'?'VEC2':'VEC3';
    const source=rows(unpack(bytes),a[attr],kind),result=rows(after,part.attributes[attr],kind);
    assert.deepEqual(remap.map(i=>result[i]),indices.map(i=>source[i]));
  }
  assert.equal(uvTopology(readUVLayout(after,operation.material).layout).groups[3].length,2);
});

test('an automatic layout survives modifier replay and packing it again',async()=>{
  const operation={node:0,type:'inset',mm:150,triangles:[0]};
  const {bytes}=await evaluateMesh(cube(),{operation});
  const unwrap=atlas(bytes);
  const changed=await evaluateMesh(bytes,{operation:unwrap});
  const packed=await evaluateMesh(changed.bytes,{operation:atlas(changed.bytes,'pack')});
  const replay=await evaluateMesh(packed.bytes,{operation,index:0});
  assert.deepEqual(readUVLayout(unpack(replay.bytes),unwrap.material),readUVLayout(unpack(packed.bytes),unwrap.material));
});

test('UV transfer follows triangle corners and only combines consecutive edits without new ink',async()=>{
  const bytes=cube(),operation=atlas(bytes),material=operation.material;
  const unwrapped=await evaluateMesh(bytes,{operation});
  const packed=await evaluateMesh(unwrapped.bytes,{operation:atlas(unwrapped.bytes,'pack',{margin:24})});
  const corners=b=>readUVLayout(unpack(b),material).layout.flatMap(p=>p.corners.flatMap(i=>p.vertices[i]));
  const decode=data=>{
    const bytes=inflateSync(Buffer.from(data,'base64'));
    return Array.from({length:bytes.length/4},(_,i)=>bytes.readFloatLE(i*4));
  };
  assert.deepEqual(decode(unwrapped.transfer.from),corners(bytes));
  assert.deepEqual(decode(unwrapped.transfer.to),corners(unwrapped.bytes));
  assert.equal(unwrapped.transfer.to,packed.transfer.from);
  const layer={id:'ink',mask:'original',strokes:[{strokeBlock:'packed',count:64}],maskStrokes:[{}]};
  const doc={source:{material:'other'},paint:{layers:[{id:'untouched'}],textureSets:{[material]:{layers:[layer]}}}};
  const before=structuredClone(doc.paint);
  bindUVLayout(doc,{material,...unwrapped.transfer});
  bindUVLayout(doc,{material,...packed.transfer});
  const {uvTransfers,...unchanged}=doc.paint;
  assert.deepEqual(unchanged,before);
  assert.deepEqual(uvTransfers,[{material,from:unwrapped.transfer.from,to:packed.transfer.to,
    layers:[{id:'ink',mask:'original',paint:64,strokes:1}]}]);
  layer.strokes.push({});
  bindUVLayout(doc,{material,from:packed.transfer.to,to:unwrapped.transfer.to});
  assert.deepEqual(uvTransfers.map(t=>t.layers[0].paint),[64,65]);
  assert.deepEqual(restoreArchivedPaint({layers:[],assets:{},uvTransfers}).uvTransfers,uvTransfers);
});
