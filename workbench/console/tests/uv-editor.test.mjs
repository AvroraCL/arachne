import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {inflateSync} from 'node:zlib';
import {bindUVLayout} from '../model-registration.mjs';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {uvMeshTopology,inspectUV,rasterLiveChannel} from '../public/uv-selection-geometry.mjs';
import {classifyUV,inspectionPaths} from '../public/uv-inspection.mjs';

test('dense UV overlays bound fill batches and keep mirrored stacks visible',()=>{
  const previous=globalThis.Path2D;
  globalThis.Path2D=class {
    count=0;
    moveTo(){this.first=true;}
    lineTo(x,y){if(this.first)assert.deepEqual([x,y],[1,0]);this.first=false;}
    closePath(){this.count++;}
  };
  try{
    const mesh={points:[[0,0],[1,0],[0,1]],triangles:Array.from({length:1025},(_,i)=>({ids:i%2?[0,2,1]:[0,1,2]}))};
    const paths=inspectionPaths(mesh,{minimum:new Uint32Array(1025).fill(100)},'minimum',500);
    assert.deepEqual(paths.flat().map(p=>p.count),[512,512,1]);
  }finally{
    if(previous===undefined)delete globalThis.Path2D;else globalThis.Path2D=previous;
  }
});
import {uvTopology,restoreUVSelection,pickUV,pickUVStack,pickUVIsland,uvTransform,uvBounds,readLinkedUV,modelSelectionFromUV} from '../public/uv-topology.mjs';
import {readUVLayout,analyzeUVLayout} from '../mesh-uv.mjs';
import {unpack,writer,rows} from '../mesh-glb.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
test('UV surface stacks include both windings once per polygon or island, excluding collapsed triangles',()=>{
  const mesh={points:[[0,0],[1,0],[1,1],[0,1]],triangles:[
    {ids:[0,1,2],face:1,island:0},{ids:[2,3,0],face:1,island:0},
    {ids:[2,1,0],face:2,island:1},{ids:[0,3,2],face:3,island:1},
    {ids:[0,2,0],face:4,island:2}
  ]};
  for(const point of [[.5,.5],[0,0],[1,1]]){
    assert.deepEqual(pickUVStack(mesh,2,point),[3,2,1]);
    assert.deepEqual(pickUVStack(mesh,3,point),[1,0]);
    assert.equal(pickUV(mesh,2,point),3);
  }
  assert.deepEqual(pickUVStack(mesh,2,[.75,.25]),[2,1]);
  assert.deepEqual(pickUVStack(mesh,3,[0,-.01]),[]);
  assert.deepEqual(pickUVStack(mesh,1,[.5,.5]),[]);
  assert.equal(pickUVIsland(mesh,2,new Set([1]),[.75,.25]),0);
  assert.equal(pickUVIsland(mesh,3,new Set([0]),[.75,.25]),0);
  assert.equal(pickUVIsland(mesh,2,new Set([3]),[.75,.25]),1);
  assert.equal(pickUVIsland(mesh,2,new Set([1]),[0,-.01]),-1);
  mesh.triangles[1].island=3;
  assert.equal(pickUVIsland(mesh,2,new Set([1]),[.25,.75]),3);
});

test('rectangular textures use screen-space pick radii and pixel-space rotations',()=>{
  const mesh={points:[[.5,.5],[.75,.5]],groups:[[[0],[1]],[[0,1]]]};
  assert.equal(pickUV(mesh,0,[.5,.515],.01,.5),0);
  assert.equal(pickUV(mesh,1,[.6,.515],.01,.5),0);
  assert.equal(pickUV(mesh,1,[.6,.525],.01,.5),-1);
  assert.equal(pickUV(mesh,0,[.5,.515],.01,2),-1);
  const tx=uvTransform(mesh,[0,1],false,.5);
  assert.ok(tx.preview([0,0],Math.PI/2));
  assert.deepEqual(mesh.points,[[.625,.25],[.625,.75]]);
  tx.restore();
  assert.deepEqual(mesh.points,[[.5,.5],[.75,.5]]);
});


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
  assert.equal(pickUVIsland(mesh,0,new Set([0]),[.6,.55]),0);
  assert.equal(pickUVIsland(mesh,1,new Set([0]),[.6,.55]),0);
});
test('UV inspection measures anisotropy independently of scale and distinguishes shared edges from actual overlap',()=>{
  const triangle=uv=>({uv,positions:[[0,0,0],[1,0,0],[0,1,0]],indices:[0,1,2]});
  const parts=[triangle([[0,0],[.5,0],[0,.5]]),triangle([[.5,.5],[0,.5],[.5,0]]),
    triangle([[.5,.5],[1,.5],[.5,.75]]),triangle([[0,1],[0,1],[0,1]]),triangle([[1,0],[1,.5],[1.5,0]])];
  const result=inspectUV(parts);
  assert.equal(result.complete,true);
  assert.deepEqual(result.stretch,[1000,1000,2000,0,1000]);
  assert.deepEqual(result.mirrored,[0,1,2]);
  assert.deepEqual(result.overlap,[]);
  assert.deepEqual(result.outside,[4]);
  const stacked=inspectUV([...parts,triangle([[0,0],[0,.2],[.2,0]])]);
  assert.deepEqual(stacked.overlap,[0,5]);
  const mesh={triangles:[1,1,2,3,4,5].map(face=>({face}))};
  const hits=classifyUV(mesh,stacked);
  assert.deepEqual([...hits.overlap],[1,5]);assert.deepEqual([...hits.flat],[3]);
  assert.deepEqual([...hits.stretch],[2]);assert.deepEqual([...hits.mirrored],[1,2]);
  const file=unpack(cube()),name=file.doc.materials[0].name,before=analyzeUVLayout(file,name);
  file.doc.nodes[0].scale=[2,2,2];const after=analyzeUVLayout(file,name);
  assert.deepEqual(before.stretch,after.stretch);
  assert.equal(after.texels*2,before.texels);
});
test('stretch navigation ranks islands by peak and counts split polygons only once',()=>{
  const triangles=[[9,1],[9,1],[8,1],[3,2],[2,3],[4,4],[5,5]].map(([face,island])=>({face,island}));
  const result={stretch:[1900,2100,1500,2600,2100,1499,0],density:Array(7),overlap:[],outside:[],mirrored:[]};
  const hits=classifyUV({triangles},result);
  assert.deepEqual([...hits.stretch],[9,8,3,2]);
  assert.deepEqual(hits.regions.map(r=>[r.island,r.peak,...r.faces]),[[2,2600,3],[1,2100,9,8],[3,2100,2]]);
  assert.deepEqual([...hits.flat],[5]);
});

test('UV diagnostics use rectangular pixel dimensions and report the weakest axis in px/m',()=>{
  const part={uv:[[0,0],[1,0],[0,1]],positions:[[0,0,0],[2,0,0],[0,1,0]],indices:[0,1,2]};
  const even=inspectUV([part],[1024,512]);
  assert.equal(even.texels,512);
  assert.deepEqual(even.minimum,[512]);
  assert.deepEqual(even.stretch,[1000]);
  const narrow=inspectUV([part],[512,1024]);
  assert.deepEqual(narrow.minimum,[256]);
  assert.deepEqual(narrow.stretch,[4000]);
  assert.equal(narrow.texels,512);
  assert.throws(()=>inspectUV([part],[0,512]));
});
test('UV diagnostics measure each registered UDIM at its own size without wrapping missing pages',()=>{
  const part=uv=>({uv,positions:[[0,0,0],[2,0,0],[0,1,0]],indices:[0,1,2]});
  const size=[1024,512],tiles=[[1012,2048],[1999,4096]];
  const secondary=part([[1,0],[2,0],[1,-1]]);
  assert.deepEqual(inspectUV([secondary],size).outside,[0]);
  const report=inspectUV([secondary],size,tiles);
  assert.deepEqual(report.stretch,[2000]);
  assert.deepEqual(report.minimum,[1024]);
  assert.equal(report.texels,Math.sqrt(2048*1024));
  assert.deepEqual(report.outside,[]);
  assert.deepEqual(report.crossing,[]);
  const pages=inspectUV([part([[0,0],[1,0],[0,1]]),secondary,part([[8,-98],[9,-98],[8,-99]]),
    part([[2,0],[3,0],[2,-1]]),part([[-1,0],[0,0],[-1,1]]),part([[9,-98],[10,-98],[9,-99]])],size,tiles);
  assert.deepEqual(pages.minimum,[512,1024,2048,512,512,512]);
  assert.deepEqual(pages.outside,[3,4,5]);
  assert.deepEqual(pages.missingTiles,[1013]);
  assert.deepEqual(pages.overlap,[]);
  assert.equal(pages.pageCount,3);
  for(const bad of [[[1001,512]],[[1012,0]],[[2000,512]],[[1012,512],[1012,512]]])
    assert.throws(()=>inspectUV([secondary],size,bad),/瓦片/);
});
test('UDIM seams use the exact covered area per page and the weakest sample across a face',()=>{
  const part={uv:[[.5,0],[1.5,0],[.5,1]],positions:[[0,0,0],[1,0,0],[0,1,0]],indices:[0,1,2]};
  const result=inspectUV([part],[512,512],[[1002,2048]]);
  assert.deepEqual(result.crossing,[0]);
  assert.deepEqual(result.outside,[]);
  assert.deepEqual(result.minimum,[512]);
  assert.equal(result.texels,Math.sqrt((3*512**2+2048**2)/4));
  const missed=inspectUV([part],[512,512],[[1012,2048]]);
  assert.deepEqual(missed.missingTiles,[1002]);
  assert.deepEqual(missed.outside,[0]);
  const corner=inspectUV([{...part,uv:[[.5,.5],[1.5,.5],[.5,-.5]]}],[512,512],[[1002,512],[1011,512]]);
  assert.deepEqual(corner.crossing,[0]);
  assert.deepEqual(corner.outside,[]);
  assert.equal(corner.texels,512);
  // Both windings, thin triangles and several borders. Splitting across
  // equally sized pages must leave the original density exactly unchanged.
  const tiles=[1002,1003,1011,1012,1013,1021,1022,1023].map(id=>[id,512]);
  const samples=Array.from({length:149},(_,i)=>({...part,uv:[[0,1],[3,-(i%7)/3],[(i%23)/8,1-(i%13)/4]]}));
  const tiled=inspectUV(samples,[512,512],tiles);
  assert.ok(Math.abs(tiled.texels-inspectUV(samples,[512,512]).texels)<1e-7);
  assert.deepEqual(tiled.missingTiles,[]);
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
test('a vertical UDIM move survives the GLB round trip without clamping glTF V',async()=>{
  const bytes=cube(),file=unpack(bytes),op=operation(file);
  const mesh=uvTopology(readUVLayout(file,op.material).layout);
  const selection=mesh.groups[3][0],tx=uvTransform(mesh,selection,true);
  assert.equal(tx.preview([0,-101]),false);
  assert.equal(tx.preview([0,-1]),true);
  op.changes=tx.changes();op.udim=true;
  const result=await evaluateMesh(bytes,{operation:op});
  const moved=uvTopology(readUVLayout(unpack(result.bytes),op.material).layout);
  assert.ok(Math.abs(uvBounds(moved.points,selection).center[1]-tx.center[1]+1)<1e-6);
  await assert.rejects(evaluateMesh(bytes,{operation:{...op,keepPaint:true}}),/贴图范围/);
  op.changes[0].points[0][2]=-100;
  await assert.rejects(evaluateMesh(bytes,{operation:op}),/UDIM/);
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

test('tile pixels determine real pack and unwrap gaps, legacy commands retain 4096 behavior',async()=>{
  const bytes=cube();
  for(const method of ['pack','unwrap']){
    const run=size=>evaluateMesh(bytes,{operation:atlas(bytes,method,{size})});
    assert.deepEqual((await run(undefined)).bytes,(await run([4096,4096])).bytes);
    for(const side of [1024,8192]){
      const {bytes:output,transfer}=await run([side,side]);
      const {layout}=readUVLayout(unpack(output),atlas(bytes).material);
      const mesh=uvTopology(layout);
      checkPacking(mesh,8/side);
      assert.equal(Math.min(...mesh.points.flat())*side,8);
      assert.equal(inflateSync(Buffer.from(transfer.to,'base64')).length,layout[0].corners.length*8);
    }
    for(const size of [[],null,[512,0],[1024,1024.5],[2048,65537]])await assert.rejects(run(size),/尺寸/);
    await assert.rejects(run([512,16]),/间距/);
  }
});

test('rectangular texture packing rotates in pixel space and preserves untouched corners during a partial pack',async()=>{
  const {doc,bin}=unpack(cube()),out=writer(doc,bin),part=doc.meshes[0].primitives[0];
  delete part.extras;
  part.attributes={
    POSITION:out.attribute([0,0,0,2,0,0,2,1,0,0,1,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([.1,.1,.9,.1,.9,.14,.1,.14],'VEC2',5126)};
  part.indices=out.attribute([0,1,2,2,3,0],'SCALAR',5125);
  const bytes=out.finish(),size=[256,1024],material=atlas(bytes).material;
  const pack=async opts=>unpack((await evaluateMesh(bytes,{operation:atlas(bytes,'pack',{size,...opts})})).bytes);
  const spans=file=>{
    const [p]=readUVLayout(file,material).layout;
    return size.map((scale,k)=>{
      const values=p.vertices.map(pair=>pair[k]*scale);
      assert.ok(Math.min(...values)>=8-1e-4&&Math.max(...values)<=scale-8+1e-4);
      return Math.max(...values)-Math.min(...values);
    });
  };
  const [width,height]=spans(await pack({}));
  assert.ok(height>1007&&Math.abs(height/width-5)<.001);
  const [w,h]=spans(await pack({keepSize:true,rotate:false}));
  assert.ok(Math.abs(w-204.8)<.001&&Math.abs(h-40.96)<.001);
  const fixed=await pack({correct:true});
  assert.deepEqual(analyzeUVLayout(fixed,material,0,size).stretch,[1000,1000]);
  const input=cube(),original=readUVLayout(unpack(input),material).layout[0];
  const island=original.islands[0];
  const op=atlas(input,'pack',{size:[8192,2048],selection:[[island]]});
  const result=await evaluateMesh(input,{operation:op,preview:true});
  assert.equal(result.fixed,5);
  original.corners.forEach((id,i)=>{
    if(original.islands[Math.floor(i/3)]!==island)assert.deepEqual(result.coords[0][i],original.vertices[id]);
  });
});

test('partial UV layout keeps other islands stationary and preserves unchanged mesh instances',async()=>{
  const raw=cube(),initial=atlas(raw,'pack'),{doc,bin}=unpack(raw);
  doc.nodes.push({name:'副本',mesh:0});doc.scenes[0].nodes.push(1);
  const shared=writer(doc,bin).finish();
  const layout=bytes=>readUVLayout(unpack(bytes),initial.material).layout;
  const [part]=layout(raw),island=part.islands[0];
  for(const method of ['pack','unwrap']){
    const operation=atlas(raw,method,{selection:[[island]]});
    const preview=await evaluateMesh(raw,{operation,preview:true});
    assert.equal(preview.count,1);assert.equal(preview.fixed,5);
    const {bytes,transfer}=await evaluateMesh(raw,{operation}),[result]=layout(bytes);
    let changed=0;
    part.corners.forEach((v,k)=>{
      const next=result.vertices[result.corners[k]];
      assert.deepEqual(next,preview.coords[0][k].map(Math.fround));
      if(part.islands[Math.floor(k/3)]!==island)assert.deepEqual(next,part.vertices[v]);
      else if(next.some((n,i)=>n!==part.vertices[v][i]))changed++;
    });
    assert.ok(changed>0);
    assert.equal(inflateSync(Buffer.from(transfer.to,'base64')).length,8*part.corners.length);
    checkPacking(uvTopology([result]),8/4096);
  }
  const keep={...initial,keepSize:true,rotate:false,selection:[[island]]};
  const [moved]=layout((await evaluateMesh(raw,{operation:keep})).bytes);
  for(const axis of [0,1]){
    const span=p=>p.corners.slice(0,6).map(i=>p.vertices[i][axis]);
    const size=p=>Math.max(...span(p))-Math.min(...span(p));
    assert.ok(Math.abs(size(part)-size(moved))<1e-6);
  }
  const {bytes}=await evaluateMesh(shared,{operation:{...initial,selection:[[island],[]]}});
  assert.deepEqual(layout(bytes)[1],layout(shared)[1]);
  assert.deepEqual(unpack(bytes).doc.meshes[0],unpack(shared).doc.meshes[0]);
  for(const extra of [{selection:[[534]]},{selection:[[]]},{selection:[[-1]]},{keepSize:true,normalize:true}])
    await assert.rejects(evaluateMesh(raw,{operation:{...initial,...extra}}),/UV|原尺寸/);
});

test('average island scale uses transformed surface area and preserves shape',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,name:'两倍',scale:[2,2,2]});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish(),operation=atlas(bytes,'pack',{normalize:true,rotate:false});
  const {coords}=await evaluateMesh(bytes,{operation,preview:true});
  const distance=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1]);
  for(let k=0;k<coords[0].length;k+=3){
    const lengths=coords.map(part=>distance(part[k],part[k+1]));
    assert.ok(Math.abs(lengths[1]/lengths[0]-2)<1e-5);
  }
});

test('moving UVs manually can preserve paint without forcing it on regular edits',async()=>{
  const bytes=cube(),op=operation(unpack(bytes));
  const plain=await evaluateMesh(bytes,{operation:op});
  assert.equal(plain.transfer,undefined);
  const moved=await evaluateMesh(bytes,{operation:{...op,keepPaint:true}});
  const coords=b=>readUVLayout(unpack(b),op.material).layout.flatMap(p=>p.corners.flatMap(i=>p.vertices[i]));
  const decode=value=>{const b=inflateSync(Buffer.from(value,'base64'));return Array.from({length:b.length/4},(_,i)=>b.readFloatLE(i*4));};
  assert.deepEqual(decode(moved.transfer.from),coords(bytes));
  assert.deepEqual(decode(moved.transfer.to),coords(moved.bytes));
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

test('new editor primitives keep metric flat UVs and provide valid additional templates',async()=>{
  const {primitiveGlb}=await import('../primitive-model.mjs');
  const {modelTemplates}=await import('../public/model-templates.mjs');
  for(const name of Object.keys(modelTemplates)){
    const file=unpack(await primitiveGlb(name)),material=file.doc.materials[0].name;
    const scan=analyzeUVLayout(file,material);
    assert.ok(scan.stretch.length&&scan.stretch.every(v=>v>=1000),name);
    assert.deepEqual(scan.outside,[],name);assert.deepEqual(scan.overlap,[],name);assert.deepEqual(scan.mirrored,[],name);
    if(['cube','cylinder','cone','plane','circle'].includes(name)){
      assert.equal(Math.max(...scan.stretch),1000,name);
      assert.equal(Math.min(...scan.density),1000,name);
      assert.equal(Math.max(...scan.density),1000,name);
    }
  }
  const legacy=unpack(await primitiveGlb('cube',false));
  assert.ok(analyzeUVLayout(legacy,legacy.doc.materials[0].name).stretch.every(v=>v>1500));
  const bytes=cube(),added=await evaluateMesh(bytes,{operation:{type:'addPrimitive',shape:'cube'}});
  assert.equal(meshHistory(added.bytes)[0].uvLayout,3);
  const current=unpack(added.bytes);
  const slot=current.doc.materials[current.doc.meshes[current.doc.nodes[1].mesh].primitives[0].material].name;
  assert.ok(analyzeUVLayout(current,slot).stretch.every(v=>v===1000));
});

test('island-wide stretch correction restores a stretched template without reprojecting or reflecting it',async()=>{
  const bytes=cube(),operation=atlas(bytes,'pack',{correct:true,normalize:true});
  const preview=await evaluateMesh(bytes,{operation,preview:true});
  assert.deepEqual(preview.adjusted,[12,0]);
  const output=unpack((await evaluateMesh(bytes,{operation})).bytes);
  const report=analyzeUVLayout(output,operation.material);
  assert.ok(report.stretch.every(v=>v===1000));
  assert.deepEqual(report.overlap,[]);assert.deepEqual(report.mirrored,[]);
  await assert.rejects(evaluateMesh(bytes,{operation:{...operation,keepSize:true}}),/原尺寸/);
});

test('edit selection uses primitive identity, links both sides of a UV seam and excludes polygon diagonals',()=>{
  const positions=[[0,0,0],[1,0,0],[0,1,0],[1,0,0],[0,0,0],[1,-1,0]];
  const uv=[[0,0],[.5,0],[0,.5],[.5,1],[0,1],[.5,.5]],indices=[0,1,2,3,4,5];
  const part={...uvMeshTopology({positions,uv,indices}),indices,node:6,primitive:3};
  const mesh=uvTopology([{...part,node:2},part,{...part,primitive:5}]);
  const read=(mode,selected)=>readLinkedUV(mesh,{node:6,mode,parts:[{primitive:3,selected}]});
  assert.deepEqual(read('vertex',[0]),[6,10]);
  assert.deepEqual(read('edge',[1,0]),[6,9]);
  assert.deepEqual(read('face',[1]),[3]);
  const both=[{node:2,primitive:3,selected:[0]},{node:6,primitive:3,selected:[1]}];
  assert.deepEqual(readLinkedUV(mesh,{node:6,mode:'face',parts:both}),[0,3]);
  assert.deepEqual(readLinkedUV(mesh,{node:6,mode:'vertex',parts:both}),[0,4,7,9]);
  const back=(mode,...ids)=>modelSelectionFromUV(mesh,mode,new Set(ids),6);
  assert.deepEqual(back(0,6,10).parts,[{primitive:3,selected:[0]}]);
  assert.deepEqual(back(1,9,6).parts,[{primitive:3,selected:[0,1]}]);
  assert.deepEqual(back(2,2,3).parts,[{primitive:3,selected:[0,1]}]);
  assert.deepEqual(back(3,3).parts,[{primitive:3,selected:[1]}]);
  assert.equal(back(0,1,6).multiple,true);
  assert.deepEqual(back(2,0,3).parts,both);
  assert.deepEqual(readLinkedUV(mesh,back(1,0,6)),[0,3,6,9]);
  assert.equal(back(0,1,6).node,6);
  assert.deepEqual(back(1).parts,[]);
  const quad=uvTopology([{...fixture(),indices:[0,1,2,3,4,5,6,7,8]}]);
  assert.deepEqual(readLinkedUV(quad,{node:0,mode:'edge',parts:[{primitive:0,selected:[0,2]}]}),[]);
  assert.deepEqual(modelSelectionFromUV(quad,2,new Set([0]),0).parts,[{primitive:0,selected:[0,1]}]);
});

test('secondary UV edits and packing preserve UV0 and do not move paint',async()=>{
  const source=cube(),material=unpack(source).doc.materials[0].name;
  const copy=await evaluateMesh(source,{operation:{type:'uvCopy',material,set:1}});
  const original=readUVLayout(unpack(source),material).layout;
  assert.deepEqual(readUVLayout(unpack(copy.bytes),material).sets,[0,1]);
  const move=await evaluateMesh(copy.bytes,{operation:{type:'uvEdit',set:1,keepPaint:true,material,
    changes:[{node:0,primitive:0,points:[[0,.42,.41]]}]}});
  assert.equal(move.transfer,undefined);
  assert.deepEqual(readUVLayout(unpack(move.bytes),material).layout,original);
  assert.notDeepEqual(readUVLayout(unpack(move.bytes),material,1).layout,original);
  const pack=await evaluateMesh(copy.bytes,{operation:{type:'uvAtlas',set:1,material,method:'pack',rotate:true,margin:5}});
  assert.deepEqual(readUVLayout(unpack(pack.bytes),material).layout,original);
  assert.equal(pack.transfer,undefined);
});

test('a primary paint transfer preference cannot constrain a secondary UDIM edit',async()=>{
  const source=cube(),material=unpack(source).doc.materials[0].name;
  const {bytes}=await evaluateMesh(source,{operation:{type:'uvCopy',material,set:1}});
  const op={...operation(unpack(bytes)),udim:true,keepPaint:true};
  op.changes[0].points[0][1]=1.25;
  await assert.rejects(evaluateMesh(bytes,{operation:op}),/贴图范围/);
  const result=await evaluateMesh(bytes,{operation:{...op,set:1}});
  assert.equal(result.transfer,undefined);
  assert.deepEqual(readUVLayout(unpack(result.bytes),material),readUVLayout(unpack(bytes),material));
  assert.equal(readUVLayout(unpack(result.bytes),material,1).layout[0].vertices[0][0],1.25);
});

test('native UV relaxation respects pins and restores the center of a distorted fan',async()=>{
  const file=unpack(cube()),out=writer(file.doc,file.bin),p=file.doc.meshes[0].primitives[0];
  const material=file.doc.materials[p.material].name;
  delete p.extras;
  p.attributes={POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0,.5,.5,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,1,.7,.3],'VEC2',5126)};
  p.indices=out.attribute([0,1,4,1,2,4,2,3,4,3,0,4],'SCALAR',5125);
  const bytes=out.finish(),read=b=>readUVLayout(unpack(b),material).layout[0].vertices;
  const before=read(bytes),center=before.findIndex(p=>p[0]>.6&&p[0]<.8);
  const operation={type:'uvRelax',material,selected:[],pins:before.map((_,i)=>i).filter(i=>i!==center)};
  const preview=await evaluateMesh(bytes,{operation,preview:true,uvSize:[2048,2048]});
  assert.equal(preview.moved,1);
  assert.equal(preview.faces,4);
  assert.ok(preview.after.mean<preview.before.mean);
  assert.ok(preview.after.peak<1.001);
  assert.equal(preview.after.severe,0);
  assert.equal(preview.after.invalid,0);
  const blocked=await evaluateMesh(bytes,{operation:{...operation,pins:[center]},preview:true});
  assert.equal(blocked.moved,0);
  assert.equal(blocked.before.mean,null);
  assert.deepEqual(blocked.changes,[]);
  const wide=await evaluateMesh(bytes,{operation,preview:true,uvSize:[4096,2048]});
  assert.ok(Math.abs(wide.after.mean-2)<.001);
  await assert.rejects(evaluateMesh(bytes,{operation,preview:true,uvSize:[4096,0]}),/尺寸无效/);
  const after=read((await evaluateMesh(bytes,{operation})).bytes);
  assert.deepEqual(after,read((await evaluateMesh(bytes,{operation:{
    type:'uvEdit',material,changes:preview.changes,udim:true}})).bytes));
  for(const i of operation.pins)assert.deepEqual(after[i],before[i]);
  assert.ok(after[center].every(v=>Math.abs(v-.5)<.001));
  await assert.rejects(evaluateMesh(bytes,{operation:{...operation,pins:[center]}}),/内部顶点/);
});

test('adaptive UV relaxation limits overshoot, skips a correct map and keeps legacy writes unchanged',async()=>{
  function fan(x,y){
    const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
    const material=file.doc.materials[part.material].name;
    delete part.extras;
    part.attributes={POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0,x,y,0],'VEC3',5126),
      TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,1,.7,.3],'VEC2',5126)};
    part.indices=out.attribute([0,1,4,1,2,4,2,3,4,3,0,4],'SCALAR',5125);
    const bytes=out.finish(),operation={type:'uvRelax',material,selected:[2],pins:[]};
    const preview=()=>evaluateMesh(bytes,{operation,preview:true,uvAdaptive:true});
    return {bytes,operation,preview};
  }
  const {bytes,operation,preview}=fan(.63,.37);
  const result=await preview(),adjusted=result.adaptive;
  assert.deepEqual(await preview(),result);
  assert.equal(adjusted.moved,1);
  assert.equal(adjusted.faces,4);
  assert.ok(adjusted.after.mean<adjusted.before.mean);
  assert.ok(adjusted.after.mean<result.after.mean);
  assert.ok(adjusted.after.severe<=adjusted.before.severe);
  const [center,x,y]=adjusted.changes[0].points[0];
  assert.equal(center,2);
  assert.ok(Math.abs(x-.63)<.01&&Math.abs(y-.37)<.01);
  const classic=await evaluateMesh(bytes,{operation});
  assert.deepEqual(readUVLayout(unpack(classic.bytes),operation.material).layout[0].vertices[center],
    result.changes[0].points[0].slice(1));
  const pinned=await evaluateMesh(bytes,{operation:{...operation,pins:[center]},preview:true,uvAdaptive:true});
  assert.equal(pinned.adaptive.moved,0);
  // The neighbor average points left, away from the ideal center.
  const reversed=await fan(.85,.3).preview();
  assert.ok(reversed.after.mean>reversed.before.mean);
  assert.ok(reversed.changes[0].points[0][1]<.7);
  assert.ok(reversed.adaptive.changes[0].points[0][1]>.7);
  assert.ok(reversed.adaptive.after.mean<reversed.before.mean);
  assert.ok(reversed.adaptive.after.peak<=reversed.before.peak);
  const untouched=await fan(.7,.3).preview();
  assert.equal(untouched.moved,1);
  assert.equal(untouched.adaptive.moved,0);
  assert.deepEqual(untouched.adaptive.changes,[]);
  const {editProjectMesh}=await import('../mesh-edit.mjs');
  await assert.rejects(editProjectMesh({revision:7},{
    revision:6,operation:{type:'uvEdit',material:operation.material,changes:adjusted.changes}
  }),{status:409});
});

test('packed atlas rechecks coincident vertices, authored groups and UVs after in-place edits',async()=>{
  const {packedUVAtlas}=await import('../public/uv-selection-geometry.mjs');
  const positions=new Float32Array([0,0,0,1,0,0,1,1,0,0,0,0,1,1,0,0,1,0]);
  const uv=new Float32Array([0,0,1,0,1,1,0,0,1,1,0,1]);
  const part={part:{},positions,uv,indices:[0,1,2,3,4,5]};
  const pack=()=>packedUVAtlas({parts:[part],margin:5,angle:null,rotate:true,normalize:false,keepSize:false,correct:false});
  const initial=pack();
  assert.equal(initial.count,1);
  assert.deepEqual(pack(),initial);
  uv[6]=.25;
  assert.equal(pack().count,2);
  uv[6]=0;
  assert.deepEqual(pack(),initial);
  positions[9]=1;
  assert.equal(pack().count,2);
  part.groups=[0,1,2,0,2,3];
  assert.equal(pack().count,1);
  part.groups[3]=4;
  assert.equal(pack().count,2);
  part.indices[0]=8;
  assert.throws(pack,/索引/);
});

test('array history replays secondary UV copy, edits and packing without transferring paint',async()=>{
  const source=cube(),material=unpack(source).doc.materials[0].name;
  const operation={type:'array',node:0,primitive:0,axis:'X',mm:3000,count:2};
  const run=async(bytes,op)=>evaluateMesh(bytes,{operation:{material,...op}});
  const {bytes}=await evaluateMesh(source,{operation});
  const read=(b,set=0)=>readUVLayout(unpack(b),material,set).layout;
  const copy=await run(bytes,{type:'uvCopy',set:1});
  assert.deepEqual(read(copy.bytes,1),read(bytes));
  const grown=await evaluateMesh(copy.bytes,{index:0,operation:{...operation,count:3}});
  assert.deepEqual(read(grown.bytes,1),read(grown.bytes));
  const move=await run(copy.bytes,{type:'uvEdit',set:1,keepPaint:true,
    changes:[{node:0,primitive:0,points:[[0,.42,.41]]}]});
  assert.equal(move.transfer,undefined);
  assert.notDeepEqual(read(move.bytes,1),read(bytes));
  const second=await run(move.bytes,{type:'uvCopy',set:2,from:1});
  assert.deepEqual(read(second.bytes,2),read(move.bytes,1));
  const pack=await run(second.bytes,{type:'uvAtlas',set:2,method:'pack',rotate:true,margin:5});
  assert.equal(pack.transfer,undefined);
  assert.deepEqual(read(pack.bytes),read(bytes));
  assert.deepEqual(read(pack.bytes,1),read(move.bytes,1));
  assert.notDeepEqual(read(pack.bytes,2),read(move.bytes,1));
});

test('partial packing and unwrapping preserve stationary islands on other UDIM tiles',async()=>{
  const bytes=cube(),{material}=operation(unpack(bytes));
  const read=(source,set)=>readUVLayout(unpack(source),material,set).layout;
  const mesh=uvTopology(read(bytes,0));
  const tx=uvTransform(mesh,mesh.groups[3][0],true);
  assert.ok(tx.preview([1,-1]));
  const moved=await evaluateMesh(bytes,{operation:{type:'uvEdit',material,changes:tx.changes(),udim:true}});
  const copy=await evaluateMesh(moved.bytes,{operation:{type:'uvCopy',material,set:1}});
  for(const set of [0,1])for(const method of ['pack','unwrap']){
    const [part]=read(copy.bytes,set),fixed=part.islands[0],selected=part.islands.find(i=>i!==fixed);
    const op=atlas(copy.bytes,method,{selection:[[selected]],set});
    const preview=await evaluateMesh(copy.bytes,{operation:op,preview:true});
    const saved=await evaluateMesh(copy.bytes,{operation:op});
    const [after]=read(saved.bytes,set);
    for(const [k,id] of part.corners.entries()){
      const next=after.vertices[after.corners[k]];
      assert.deepEqual(next,preview.coords[0][k].map(Math.fround));
      if(part.islands[Math.floor(k/3)]!==selected)assert.deepEqual(next,part.vertices[id]);
      else assert.ok(next.every(v=>v>=0&&v<=1));
    }
    assert.deepEqual(read(saved.bytes,1-set),read(copy.bytes,1-set));
    assert.equal(!!saved.transfer,!set);
  }
});

test('copying UVs and unwrapping an unrelated channel retain authored tangents across split seams',async()=>{
  const {doc,bin}=unpack(cube()),out=writer(doc,bin);
  const tangents=[[1,0,0,1],[1,0,0,-1],[1,0,0,1],[1,0,0,-1]];
  const attributes={
    POSITION:out.attribute([0,0,0, 1,0,0, 0,1,0, 0,0,1],'VEC3',5126),
    NORMAL:out.attribute([0,1,0, 0,1,0, 0,0,1, 0,1,0],'VEC3',5126),
    TANGENT:out.attribute(tangents.flat(),'VEC4',5126),
    TEXCOORD_0:out.attribute([0,0, 1,0, 0,1, 1,1],'VEC2',5126)};
  const indices=[0,1,2,1,0,3];
  doc.meshes[0].primitives=[{attributes,indices:out.attribute(indices,'SCALAR',5125),material:0}];
  const material=doc.materials[0].name;
  const copy=unpack((await evaluateMesh(out.finish(),{operation:{type:'uvCopy',material,set:1}})).bytes);
  assert.equal(copy.doc.meshes[0].primitives[0].attributes.TANGENT,attributes.TANGENT);
  for(const normal of [undefined,{index:0,texCoord:1},{index:0,texCoord:0,extensions:{KHR_texture_transform:{texCoord:1}}}]){
    copy.doc.materials[0].normalTexture=normal;
    const source=writer(copy.doc,copy.bin).finish(),set=normal?0:1;
    const after=unpack((await evaluateMesh(source,{operation:atlas(source,'unwrap',{set})})).bytes);
    const part=after.doc.meshes[0].primitives[0],id=part.attributes.TANGENT;
    assert.equal(after.doc.accessors[id].count,6);
    const rowsAfter=rows(after,id,'VEC4');
    assert.deepEqual(rows(after,part.indices,'SCALAR',true).map(i=>rowsAfter[i]),indices.map(i=>tangents[i]));
    const changed=unpack((await evaluateMesh(source,{operation:atlas(source,'unwrap',{set:1-set})})).bytes);
    assert.equal(changed.doc.meshes[0].primitives[0].attributes.TANGENT,undefined);
  }
});

test('UV selection follows the original corners when an edited seam merges',()=>{
  function layout(merged){
    const positions=[[0,0,0],[1,0,0],[0,1,0],[1,0,0],[0,0,0],[1,-1,0]];
    const uv=[[.25,.25],[.5,.25],[.25,.5],merged?[.5,.25]:[.75,.25],[.25,.25],[.75,.75]];
    const indices=[0,1,2,3,4,5];
    const part={node:0,primitive:0,indices,...uvMeshTopology({positions,uv,indices})};
    return uvTopology([part,{...fixture(),node:1}]);
  }
  const before=layout(false),after=layout(true);
  const restore=(mode,...ids)=>restoreUVSelection(before,after,mode,ids);
  assert.deepEqual(restore(0,3),[1]);
  assert.deepEqual(restore(0,1,3,4,5),[1,3,4]);
  assert.deepEqual(restore(1,3),[0]);
  assert.deepEqual(restore(1,5,6),[4,5]);
  assert.deepEqual(restore(2,1,2),[1,2]);
  assert.deepEqual(restore(3,0,1,2),[0,1]);
  const split=(mode,...ids)=>restoreUVSelection(after,before,mode,ids);
  assert.deepEqual(split(0,1),[1,3]);
  assert.deepEqual(split(1,0),[0,3]);
  assert.deepEqual(split(3,0),[0,1]);
  // A split on the first part and merge on the second offset each other.
  const pair=(first,second)=>uvTopology([first.layout[0],{...second.layout[0],node:1}]);
  const a=pair(after,before),b=pair(before,after);
  assert.equal(a.points.length,b.points.length);
  assert.deepEqual(restoreUVSelection(a,b,1,Uint32Array.of(0)),[0,3]);
  assert.deepEqual(restoreUVSelection(a,b,3,[1,2]),[2]);
  // Changing an authored corner is not a UV-only revision.
  const changed=layout(false);
  changed.layout[0].aliases[0]=123;
  assert.deepEqual(restoreUVSelection(after,changed,1,[0]),[]);
});

test('an island move splits only point contacts and transfers paint by the final corner index',async()=>{
  for(const shared of [true,false]){
    const {doc,bin}=unpack(cube()),out=writer(doc,bin),material=doc.materials[0].name;
    const points=[[.5,.5],[.125,.5],[.5,.125],[.875,.5],[.5,.875]];
    if(!shared)points.push([.5,.5]);
    doc.meshes[0].primitives=[{material:0,attributes:{
      POSITION:out.attribute(points.flatMap(([x,y])=>[x,y,0]),'VEC3',5126),
      TEXCOORD_0:out.attribute(points.flat(),'VEC2',5126),
      TEXCOORD_1:out.attribute(points.flat(),'VEC2',5126)
    },indices:out.attribute([0,1,2,shared?0:5,3,4],'SCALAR',5125)}];
    const source=out.finish(),read=(bytes,set)=>uvTopology(readUVLayout(unpack(bytes),material,set).layout);
    const corners=mesh=>mesh.triangles.flatMap(t=>t.ids.map(i=>mesh.points[i]));
    for(const set of [0,1]){
      const mesh=read(source,set),before=corners(mesh);
      const tx=uvTransform(mesh,mesh.groups[3][0],false,1,new Set([0]));
      assert.ok(tx.preview([.25,0]));
      assert.deepEqual(corners(mesh).slice(3),before.slice(3));
      tx.restore();
      assert.deepEqual(corners(mesh),before);
      assert.equal(mesh.points.length,5);
      assert.ok(tx.preview([.125,0]));
      const operation={type:'uvEdit',material,set,keepPaint:!set,changes:tx.changes()};
      const {bytes,transfer}=await evaluateMesh(source,{operation});
      const saved=unpack(bytes).doc;
      assert.equal(saved.accessors[saved.meshes[0].primitives[0].attributes.POSITION].count,6);
      assert.deepEqual(corners(read(bytes,set)),corners(mesh));
      assert.deepEqual(corners(read(bytes,1-set)),before);
      if(set)assert.equal(transfer,undefined);
      else{
        const uv=inflateSync(Buffer.from(transfer.to,'base64'));
        assert.deepEqual(Array.from({length:12},(_,i)=>uv.readFloatLE(i*4)),corners(mesh).flat());
      }
      operation.changes[0].islands=[999];
      await assert.rejects(evaluateMesh(source,{operation}),/UV 岛选区/);
    }
  }
});

test('UV relaxation measures the same visible edges before and after applying reflected non-uniform scale',async()=>{
  const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
  const material=file.doc.materials[part.material].name;
  delete part.extras;
  part.attributes={POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0,.25,.5,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,1,0,1,1,0,1,.7,.3],'VEC2',5126)};
  part.indices=out.attribute([0,1,4,1,2,4,2,3,4,3,0,4],'SCALAR',5125);
  const initial=out.finish(),source=unpack(initial);
  source.doc.nodes[0].matrix=[-4,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const scaled=writer(source.doc,source.bin).finish(),operation={type:'uvRelax',material,selected:[],pins:[]};
  const baked=(await evaluateMesh(scaled,{operation:{type:'applyTransform',node:0,nodes:[0],mode:'all'}})).bytes;
  async function center(bytes,pending){
    const result=await evaluateMesh(bytes,{operation},pending);
    return readUVLayout(unpack(result.bytes),material).layout[0].vertices.find(([u,v])=>u>0&&u<1&&v>0&&v<1);
  }
  const expected=await center(baked);
  assert.ok(expected&&expected[0]<.3);
  assert.deepEqual(await center(scaled),expected);
  assert.deepEqual(await center(initial,scaled),expected);
  const moved=unpack(scaled),out2=writer(moved.doc,moved.bin);
  moved.doc.meshes[0].primitives[0].attributes.POSITION=
    out2.attribute([0,0,0,1,0,0,1,1,0,0,1,0,.75,.5,0],'VEC3',5126);
  const pending=out2.finish(),other=await center(pending);
  assert.ok(other[0]>.7);
  assert.deepEqual(await center(initial,pending),other);
});

test('UV relaxation keeps a double-sided overlapping sheet intact and relaxes a neighboring fan',async()=>{
  const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
  const material=file.doc.materials[part.material].name;
  delete part.extras;
  part.attributes={
    POSITION:out.attribute([0,0,0,1,0,0,0,1,0, 2,0,0,3,0,0,3,1,0,2,1,0,2.5,.5,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,.5,0,0,.5, .5,.5,1,.5,1,1,.5,1,.8,.7],'VEC2',5126)};
  part.indices=out.attribute([0,1,2,2,1,0, 3,4,7,4,5,7,5,6,7,6,3,7],'SCALAR',5125);
  const bytes=out.finish(),operation={type:'uvRelax',material,selected:[],pins:[]};
  const {bytes:relaxed}=await evaluateMesh(bytes,{operation});
  const {layout:[{vertices,corners}]}=readUVLayout(unpack(relaxed),material);
  assert.deepEqual(vertices.slice(0,3),[[0,0],[.5,0],[0,.5]]);
  assert.deepEqual(corners.slice(0,6),[0,1,2,2,1,0]);
  assert.ok(vertices[corners[8]].every(v=>Math.abs(v-.75)<.001));
});

test('partial UV atlas edits keep untouched indexed instances out of modifier replay',async()=>{
  const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
  delete part.extras;
  part.attributes={
    POSITION:out.attribute([0,0,0,1,0,0,1,1,0,0,1,0],'VEC3',5126),
    TEXCOORD_0:out.attribute([0,0,.25,0,.25,.25,0,.25],'VEC2',5126)};
  part.indices=out.attribute([0,1,2,2,3,0],'SCALAR',5125);
  const copy={type:'duplicateObjects',node:0,nodes:[0],offset:[0,0,1]};
  const {bytes}=await evaluateMesh(out.finish(),{operation:copy});
  const get=b=>{const {doc}=unpack(b);return doc.meshes[doc.nodes[0].mesh].primitives[0];};
  const before=get(bytes);
  for(const method of ['pack','unwrap']){
    const operation=atlas(bytes,method,{selection:[[],[0]]});
    const edited=await evaluateMesh(bytes,{operation});
    assert.deepEqual(get(edited.bytes),before);
    const recipe=unpack(edited.bytes).doc.asset.extras.arachneHardSurface;
    assert.deepEqual(recipe.frames.at(-1).changes.map(c=>c.node),[1]);
    const replay=await evaluateMesh(edited.bytes,{operation:copy});
    assert.deepEqual(get(replay.bytes),before);
  }
});

test('UV history invalidates the same normal-map tangent stream as a direct edit',async()=>{
  for(const normal of [undefined,{index:0,texCoord:1},{index:0,extensions:{KHR_texture_transform:{texCoord:1}}}]){
    const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
    const mat=file.doc.materials[part.material],material=mat.name;
    mat.normalTexture=normal;
    part.attributes.TEXCOORD_1=part.attributes.TEXCOORD_0;
    const count=file.doc.accessors[part.attributes.POSITION].count;
    part.attributes.TANGENT=out.attribute(Array.from({length:count},()=>[1,0,0,1]).flat(),'VEC4',5126);
    const original=out.finish(),copy={type:'duplicateObjects',node:0,nodes:[0],offset:[0,0,1]};
    const {bytes}=await evaluateMesh(original,{operation:copy});
    const has=(b,i)=>{
      const {doc}=unpack(b);
      return doc.meshes[doc.nodes[i].mesh].primitives[0].attributes.TANGENT!=null;
    };
    for(const set of [0,1]){
      const op={type:'uvEdit',material,set,changes:[{node:0,primitive:0,points:[[0,.2,.2]]}]};
      const direct=await evaluateMesh(original,{operation:op});
      const changed=await evaluateMesh(bytes,{operation:op});
      assert.equal(has(changed.bytes,0),has(direct.bytes,0));
      assert.equal(has(changed.bytes,1),true);
      const replay=await evaluateMesh(changed.bytes,{operation:copy});
      assert.equal(has(replay.bytes,2),has(direct.bytes,0));
    }
  }
});

test('direct and replayed UV edits never orphan an authored tangent morph',async()=>{
  const file=unpack(cube()),out=writer(file.doc,file.bin),part=file.doc.meshes[0].primitives[0];
  const count=file.doc.accessors[part.attributes.POSITION].count;
  part.attributes.TANGENT=out.attribute(Array.from({length:count},()=>[1,0,0,1]).flat(),'VEC4',5126);
  part.targets=[{TANGENT:out.attribute(Array(count*3).fill(0),'VEC3',5126)}];
  part.attributes.TEXCOORD_1=part.attributes.TEXCOORD_0;
  const original=out.finish(),copy={type:'array',node:0,primitive:0,count:2,axis:'X',mm:3000};
  const {bytes}=await evaluateMesh(original,{operation:copy});
  for(const source of [original,bytes]){
    const op=operation(file);
    await assert.rejects(evaluateMesh(source,{operation:op}),/切线带有形态键/);
    const {doc}=unpack((await evaluateMesh(source,{operation:{...op,set:1}})).bytes);
    const p=doc.meshes[doc.nodes[0].mesh].primitives[0];
    assert.equal(doc.accessors[p.attributes.TANGENT].count,doc.accessors[p.targets[0].TANGENT].count);
  }
});

test('single-chart repairs use triangular voids conservatively without enlarging the corrected island',async()=>{
  const {packedUVAtlas}=await import('../public/uv-selection-geometry.mjs');
  const fixed=[0,0,1,0,0,1];
  const sheet=(width,height,opts={})=>{
    const part={part:{},positions:[0,0,0,1,0,0,0,1,0,2,0,0,3,0,0,3,1,0,2,1,0],
      indices:[0,1,2,3,4,5,5,6,3],uv:[...fixed,0,0,width,0,width,height,0,height],selected:[1]};
    return packedUVAtlas({parts:[part],margin:8,angle:null,rotate:false,normalize:false,
      keepSize:false,correct:true,repair:true,...opts});
  };
  const size=[1024,1024],select=()=>sheet(.25,.125,{size});
  const result=select(),coords=result.coords[0];
  assert.deepEqual(result,select());
  assert.equal(result.fixed,1);
  assert.deepEqual([...coords.slice(0,6)],fixed);
  assert.ok(Math.abs(result.area-.25*.125)<1e-8);
  const checkGap=([width,height],points)=>{
    for(let i=6;i<points.length;i+=2){
      const u=points[i],v=points[i+1];
      assert.ok(u<=1-8/width&&v<=1-8/height);
      assert.ok(u-8/width+v-8/height>=1);
    }
  };
  checkGap(size,coords);
  const keep={correct:false,repair:false,keepSize:true};
  // A legacy command and a locked orientation still reject insufficient room.
  assert.throws(()=>sheet(.25,.125,keep),/放不下原尺寸/);
  const rect=[1024,256],pack=rotate=>sheet(100/1024,220/256,{...keep,size:rect,rotate});
  assert.throws(()=>pack(false),/放不下原尺寸/);
  const rotated=pack(true).coords[0];
  assert.equal((rotated[9]-rotated[7])*256,100);
  assert.equal((rotated[8]-rotated[10])*1024,220);
  checkGap(rect,rotated);
  assert.throws(()=>sheet(.25,.125,{size,normalize:true}),/校正整岛/);
  assert.throws(()=>sheet(.25,.125,{size,correct:false}),/校正整岛/);
});

test('multi-island gap search retains world density and margins across rotated, corrected charts',async()=>{
  const {packedUVAtlas}=await import('../public/uv-selection-geometry.mjs');
  const fixed=[0,0,1,0,0,1];
  const positions=[0,0,0,1,0,0,0,1,0],indices=[0,1,2],uv=[...fixed];
  for(const offset of [2,4]){
    const i=positions.length/3;
    positions.push(offset,0,0,offset+1,0,0,offset+1,1,0,offset,1,0);
    indices.push(i,i+1,i+2,i+2,i+3,i);
    uv.push(0,0,.125,0,.125,.0625,0,.0625);
  }
  const part={part:{},positions,uv,indices,selected:[1,3]};
  const pack=options=>packedUVAtlas({parts:[part],margin:8,size:[1024,1024],angle:null,
    keepSize:true,correct:true,report:true,share:true,normalize:false,rotate:true,...options});
  const plan=pack(),coords=plan.coords[0];
  assert.equal(plan.fixed,1);
  assert.deepEqual(pack(),plan);
  assert.deepEqual(pack({report:false}).coords,plan.coords);
  assert.deepEqual([...coords.slice(0,6)],fixed);
  assert.equal(plan.report.length,2);
  for(const row of plan.report){
    assert.deepEqual(row.density,[91,91]);
    assert.deepEqual(row.minimum,[64,91]);
    assert.deepEqual(row.peak,[2,1]);
    assert.deepEqual(row.hot,[2,0]);
  }
  for(let i=6;i<coords.length;i+=2)assert.ok(coords[i]+coords[i+1]>=1+16/1024);
  const a=coords.slice(6,18),b=coords.slice(18);
  for(let i=0;i<a.length;i+=2)for(let j=0;j<b.length;j+=2){
    assert.ok(Math.max(Math.abs(a[i]-b[j]),Math.abs(a[i+1]-b[j+1]))>=8/1024);
  }
  assert.throws(()=>pack({share:false,correct:false}),/放不下原尺寸/);
  assert.throws(()=>pack({parts:[{...part,selected:[1]}]}),/局部互让/);
  assert.throws(()=>pack({parts:[{...part,selected:[0,1,3]}]}),/局部互让/);
  assert.throws(()=>pack({keepSize:false,normalize:true}),/局部互让/);
});

test('UV alignment uses axis-specific pixels and exact typed gaps, leaving model millimeters intact',async()=>{
  const {planEditorArrangement}=await import('../public/arrange-dialog.mjs');
  const bounds=[[[.01234,.075],[.03456,.0867]],[[.25,.35],[.35,.52]]];
  const setup={bounds,cursor:[0,0],action:'fixed',gap:8,active:1,uv:true,uvSize:[8192,1024]};
  for(const axis of [0,1])for(const snap of [false,true]){
    const plan=planEditorArrangement({...setup,axis,snap});
    assert.equal(plan.spacing,8);
    assert.equal(plan.moves[1],0);
    const gap=bounds[1][axis][0]-bounds[0][axis][1]-plan.moves[0];
    assert.ok(Math.abs(gap*setup.uvSize[axis]-8)<1e-8);
    const align=planEditorArrangement({...setup,axis,snap,action:'start',reference:'active'});
    const offset=bounds[1][axis][0]-bounds[0][axis][0],scale=setup.uvSize[axis];
    assert.equal(align.moves[0],snap?Math.round(offset*scale)/scale:offset);
  }
  const world=planEditorArrangement({...setup,axis:0,uv:false});
  assert.ok(Math.abs(.25-.075-world.moves[0]-.008)<1e-8);
  assert.equal(world.spacing,8);
});

test('UV alignment and pixel readouts stay local to each UDIM page on both axes',async()=>{
  const {planEditorArrangement}=await import('../public/arrange-dialog.mjs');
  const {tileOrigin,pixelReadout}=await import('../public/uv-page-navigation.mjs');
  const layout={tiles:[{number:1012,size:4096},{number:1999,size:512}]};
  const base=[8192,1024];
  for(const [tile,[u,v]] of [[1001,[0,0]],[1012,[1,-1]],[1999,[8,-99]]]){
    const uvOrigin=tileOrigin(tile);
    assert.deepEqual(uvOrigin,[u,v]);
    const bounds=[[[u+.125,u+.375],[v+.375,v+.5]]];
    for(const axis of [0,1])for(const [action,t] of [['start',0],['center',.5],['end',1]]){
      const {moves}=planEditorArrangement({bounds,axis,cursor:[0,0],uv:true,uvOrigin,reference:'zero',action});
      const [a,b]=bounds[0][axis];
      assert.equal(a+(b-a)*t+moves[0],uvOrigin[axis]+t);
    }
  }
  assert.equal(pixelReadout([1.5,-.25],layout,base),'1012　2048 × 1024 px');
  assert.equal(pixelReadout([8.25,-98.75],layout,base),'1999　128 × 384 px');
  assert.equal(pixelReadout([.25,.125],layout,base),'2048 × 896 px');
  assert.equal(pixelReadout([-.25,.125],layout,base),'-2048 × 896 px');
});

test('UV seams pair only manifold sides in the same primitive and leave unmatched selections intact',async()=>{
  const {uvSeamPartners,pairedUVSelection}=await import('../public/uv-topology.mjs');
  function part(primitive,options={}){
    const positions=[[0,0,0],[1,0,0],[0,1,0],[1,0,0],[0,0,0],[0,-1,0]];
    const uv=[[0,0],[.5,0],[0,.5],[.7,.5],[.5,.5],[.7,1]];
    if(options.third){
      positions.push([0,0,0],[1,0,0],[0,0,1]);uv.push([0,.8],[.5,.8],[0,1]);
    }
    const indices=positions.map((_,i)=>i);
    if(options.groups)options.groups=indices;
    if(options.unsplit){uv[3]=uv[1];uv[4]=uv[0];}
    if(options.reversed)[indices[3],indices[4]]=[4,3];
    return {node:0,primitive,indices,...uvMeshTopology({positions,uv,indices,groups:options.groups})};
  }
  const mesh=uvTopology([part(0),part(1)]);
  const links=uvSeamPartners(mesh);
  assert.deepEqual([...links],[[0,3],[3,0],[6,9],[9,6]]);
  assert.equal(links,uvSeamPartners(mesh));
  const ids=[0,1,9];
  const peers=pairedUVSelection(mesh,ids,'other');
  assert.deepEqual(peers,[3,1,6]);
  assert.deepEqual(pairedUVSelection(mesh,peers,'other'),ids);
  assert.deepEqual(pairedUVSelection(mesh,ids,'extend'),[0,1,9,3,6]);
  assert.deepEqual(pairedUVSelection(mesh,[],'unpaired'),[1,2,4,5,7,8,10,11]);
  for(const opt of [{third:true},{groups:true},{unsplit:true},{reversed:true}]){
    assert.equal(uvSeamPartners(uvTopology([part(0,opt)])).size,0);
  }
});

test('stitching matches seam endpoints at f32 precision, respects rectangular texels and avoids occupied or pinned islands',async()=>{
  const {stitchUVIsland,stitchCandidates}=await import('../public/uv-stitch.mjs');
  function mesh(occupied=false){
    const positions=[[0,0,0],[1,0,0],[0,1,0],[1,0,0],[0,0,0],[0,-1,0]];
    const uv=[[.25,.5],[.5,.5],[.25,.875],[.875,.75],[.875,.25],[1,.25]];
    if(occupied){
      positions.push([0,0,2],[1,0,2],[0,1,2]);
      uv.push([.25,.5],[.5,.5],[.25,.25]);
    }
    const indices=positions.map((_,i)=>i);
    return uvTopology([{node:0,primitive:0,indices,...uvMeshTopology({positions,uv,indices})}]);
  }
  const shape=mesh(),size=[4096,2048],original=structuredClone(shape.points);
  const {changes,scale,angle,next}=stitchUVIsland(shape,0,size,{pins:new Set([0])});
  assert.deepEqual(shape.points,original);
  assert.equal(scale,1);
  assert.equal(angle,-90);
  assert.deepEqual(next.get(3),original[1]);
  assert.deepEqual(next.get(4),original[0]);
  assert.deepEqual(next.get(5),[.25,.25]);
  assert.deepEqual(changes[0].islands,[1]);
  assert.throws(()=>stitchUVIsland(shape,0,size,{pins:new Set([5])}),/固定点/);
  assert.throws(()=>stitchUVIsland(shape,1,size),/配对接缝/);
  assert.throws(()=>stitchUVIsland(mesh(true),0,size),/重叠/);
  assert.ok(stitchCandidates(shape,size).hits.some(([id])=>id===0));
  assert.deepEqual(stitchCandidates(shape,size,{owners:new Set([1])}).hits,[]);
  assert.deepEqual(stitchCandidates(shape,size,{owners:new Set([0])}),stitchCandidates(shape,size));
  const occupied=mesh(true).layout[0];
  const blocker={node:1,primitive:0,vertices:occupied.vertices.slice(6),corners:[0,1,2],islands:[0]};
  const mixed=uvTopology([shape.layout[0],blocker]);
  assert.ok(!stitchCandidates(mixed,size,{owners:new Set([0])}).hits.some(([id])=>id===0));
  assert.ok(!stitchCandidates(mesh(true),size).hits.some(([id])=>id===0));
  assert.equal(stitchCandidates(shape,size,{pins:new Set([0,5])}).hits.length,0);
  for(const p of shape.points){p[0]+=8;p[1]-=99;}
  assert.ok(stitchCandidates(shape,size).hits.some(([id])=>id===0));
  assert.equal(stitchCandidates(shape,size,{keepPaint:true}).hits.length,0);
  assert.ok(stitchCandidates(shape,size,{keepPaint:true,independent:[1999]}).hits.some(([id])=>id===0));
  assert.throws(()=>stitchUVIsland(shape,0,size,{tile:1998}),/同一瓦片/);
  assert.ok(stitchUVIsland(shape,0,size,{tile:1999}).changes.length);
  for(const p of shape.points)p[0]+=1;
  assert.equal(stitchCandidates(shape,size).hits.length,0);
});

test('compact placement can use cavities with rotation disabled and preserve the requested texel scale',async()=>{
  const {uvAtlas}=await import('../public/uv-selection-geometry.mjs');
  const rects=[[1,6],[6,1],[5,6],[1,7]];
  const parts=rects.map(([w,h])=>({
    uv:[[0,0],[w/8,0],[w/8,h/8],[0,h/8]],positions:[[0,0,0],[w,0,0],[w,h,0],[0,h,0]],
    indices:[0,1,2,0,2,3],islands:[0,0]
  }));
  const request={margin:8,size:[512,512],rotate:false,keepSize:true,parts};
  assert.throws(()=>uvAtlas(request),/放不下原尺寸/);
  const packed=uvAtlas({...request,compact:true});
  assert.equal(packed.area,49/64);
  const mesh=uvTopology(packed.coords.map(vertices=>({vertices,corners:[0,1,2,3,4,5],islands:[0,0]})));
  checkPacking(mesh,8/512);
  for(const [i,points] of packed.coords.entries()){
    assert.deepEqual(points[2].map((v,k)=>v-points[0][k]),rects[i].map(n=>n/8));
  }
  const cubeBytes=cube();
  for(const method of ['pack','unwrap']){
    const baseline=atlas(cubeBytes,method,{size:[2048,1024]});
    const run=op=>evaluateMesh(cubeBytes,{operation:op,preview:true});
    const fast=await run(baseline),best=await run({...baseline,compact:true});
    assert.ok(best.area>=fast.area);
    assert.deepEqual(await run({...baseline,compact:false}),fast);
    await assert.rejects(run({...baseline,compact:'1'}),/布局参数/);
  }
});

test('partial compact packs use fractional room without changing locked corners or shrinking detail',async()=>{
  const {uvAtlas}=await import('../public/uv-selection-geometry.mjs');
  const rectangle=(x,w,selected)=>({
    uv:[[x/512,1/16],[(x+w)/512,1/16],[(x+w)/512,15/16],[x/512,15/16]],
    positions:[[0,0,0],[w,0,0],[w,224,0],[0,224,0]],indices:[0,1,2,0,2,3],
    islands:[0,0],selected
  });
  const locked=rectangle(208.375,295,[]);
  const moving=rectangle(8.125,192.25,[0]);
  const op={parts:[moving,locked],size:[512,256],margin:8,rotate:false,keepSize:true};
  assert.throws(()=>uvAtlas(op),/原尺寸/);
  const local=uvAtlas({...op,compact:true});
  assert.equal(local.count,1);
  assert.equal(local.fixed,1);
  assert.deepEqual(local.coords[1],locked.indices.map(i=>locked.uv[i]));
  assert.equal(local.coords[0][0][0]*512,8);
  assert.equal((local.coords[0][1][0]-local.coords[0][0][0])*512,192.25);
  assert.ok((local.coords[1][0][0]-local.coords[0][1][0])*512>=8);
  assert.throws(()=>uvAtlas({...op,compact:true,margin:9}),/原尺寸/);
});

test('UDIM-local packs and unwraps stay inside tile 1999, require consent on UV 1 and preserve other islands',async()=>{
  const {atlasTiles}=await import('../public/uv-atlas-tiles.mjs');
  const bytes=cube(),{material}=operation(unpack(bytes));
  const read=(source,set)=>readUVLayout(unpack(source),material,set).layout;
  const mesh=uvTopology(read(bytes,0));
  assert.equal(atlasTiles(mesh),undefined);
  const tx=uvTransform(mesh,mesh.groups[3][0],true);
  assert.ok(tx.preview([8,-99]));
  const moved=await evaluateMesh(bytes,{operation:{type:'uvEdit',material,changes:tx.changes(),udim:true}});
  const copy=await evaluateMesh(moved.bytes,{operation:{type:'uvCopy',material,set:1}});
  const [part]=read(copy.bytes,1),scope=atlasTiles(uvTopology([part]))();
  assert.deepEqual(scope.options,[1001,1999]);
  const selection=scope.select(1999);
  assert.deepEqual(selection,[[part.islands[0]]]);
  const plain=atlas(copy.bytes,'pack',{selection,tile:1999,size:[4096,4096],compact:true});
  const check=op=>evaluateMesh(copy.bytes,{operation:op,preview:true});
  for(const tile of [null,0,'1999',1000,2000])await assert.rejects(check({...plain,set:1,tile}),/UDIM/);
  await assert.rejects(check({...plain,set:1,tile:1998}),/指定/);
  await assert.rejects(check({...plain,set:1,selection:undefined}),/指定/);
  await assert.rejects(check({...plain,tile:undefined}),/selection.*flatten:true.*keepPaint:false/);
  await assert.rejects(check(atlas(copy.bytes,'unwrap')),/selection.*flatten:true.*keepPaint:false/);
  await assert.rejects(evaluateMesh(copy.bytes,{operation:atlas(copy.bytes,'pack')}),/flatten:true/);
  await assert.rejects(check(plain),/涂装转移/);
  await assert.rejects(check({...plain,keepPaint:true}),/涂装转移/);
  await assert.rejects(check({...plain,tile:1001,flatten:true}),/涂装转移/);
  const flattened=await evaluateMesh(copy.bytes,{operation:{...plain,tile:1001,flatten:true,keepPaint:false}});
  assert.equal(flattened.transfer,undefined);
  assert.ok(read(flattened.bytes,0)[0].vertices.every(([u,v])=>u>=0&&u<=1&&v>=0&&v<=1));
  for(const set of [0,1])for(const method of ['pack','unwrap']){
    const op={...plain,set,method,...(!set&&{keepPaint:false})};
    const preview=await check(op);
    const saved=await evaluateMesh(copy.bytes,{operation:op});
    const [after]=read(saved.bytes,set);
    let minimum=Infinity;
    for(const [k,id] of part.corners.entries()){
      const point=after.vertices[after.corners[k]];
      assert.deepEqual(point,preview.coords[0][k].map(Math.fround));
      if(part.islands[Math.floor(k/3)]!==part.islands[0])assert.deepEqual(point,part.vertices[id]);
      else{
        const [x,y]=point;
        minimum=Math.min(minimum,x-8,9-x,y+99,-98-y);
      }
    }
    assert.ok(Math.abs(minimum*4096-8)<.02);
    assert.deepEqual(read(saved.bytes,1-set),read(copy.bytes,1-set));
    assert.equal(saved.transfer,undefined);
  }
});

test('tile classification preserves repeated chart IDs, edge vertices and cross-tile islands',async()=>{
  const {atlasTiles}=await import('../public/uv-atlas-tiles.mjs');
  const part=x=>({vertices:[[x,0],[x+1,1],[x,1]],corners:[0,1,2],islands:[0]});
  const scope=atlasTiles(uvTopology([part(1),part(0),part(.75)]));
  const all=scope();
  assert.deepEqual(all.options,[1001,1002]);
  assert.equal(all.outside,1);
  assert.deepEqual(all.select(1002),[[0],[],[]]);
  assert.deepEqual(scope([[],[0],[0]]).options,[1001]);
});

test('three-channel UDIM previews retain hidden RGB and reorder BGRA across WASM bands',()=>{
  for(const offset of [0,2]){
    const count=65544,data=new Uint8ClampedArray(4*count);
    for(let i=0;i<count;i++)data.set(offset?[176,60,i%256,i%2]:[i%256,60,176,i%2],i*4);
    rasterLiveChannel(data,data,4,0,count,offset,3,0,0,0);
    for(let i=0;i<count;i++){
      const k=i*4;
      assert.ok(data[k]===i%256&&data[k+1]===60&&data[k+2]===176&&data[k+3]===255);
    }
  }
});

test('scalar UDIM previews read red in place across WASM bands, independent of green, blue and PNG alpha',()=>{
  const bgra=new Uint8ClampedArray([176,60,211,0,190,41,200,1]);
  rasterLiveChannel(bgra,bgra,4,0,2,2,1,0,0,0);
  assert.deepEqual([...bgra],[211,211,211,255,200,200,200,255]);
  const count=65544,data=new Uint8ClampedArray(4*count);
  for(let i=0;i<count;i++)data.set([i%256,70,210,i%3?0:180],i*4);
  rasterLiveChannel(data,data,4,0,count,0,1,0,0,0);
  for(let i=0;i<count;i++){
    const v=i%256,k=i*4;
    assert.ok(data[k]===v&&data[k+1]===v&&data[k+2]===v&&data[k+3]===255);
  }
});

test('UDIM boundary selections resolve the owning chart, including re-layouts and shared points',async()=>{
  const {selectionPage}=await import('../public/uv-edit-scope.mjs');
  const mesh={points:[[1,0],[2,0],[2,-1],[1.2,-.5],[2,-1],[2.5,-.5],[2,0]],
    groups:[[],[],[],[[0,1,2,3],[4,5,6]]]};
  assert.equal(selectionPage(mesh,new Set([0])),1012);
  assert.equal(selectionPage(mesh,[1,2]),1012);
  assert.equal(selectionPage(mesh,[4,6]),1013);
  assert.equal(selectionPage(mesh,new Set([1,4])),undefined);
  mesh.groups[3][1].push(1);
  mesh.positionVersion=1;
  assert.equal(selectionPage(mesh,[1]),undefined);
  assert.equal(selectionPage(mesh,[2]),1012);
  mesh.points[0]=[1.75,-1.5];
  mesh.positionVersion++;
  assert.equal(selectionPage(mesh,[2]),undefined);
  const last={points:[[9,-99],[8,-99],[8.1,-98.5]],groups:[[],[],[],[[0,1,2]]]};
  assert.equal(selectionPage(last,[0,1]),1999);
  assert.equal(selectionPage(last,[0]),1999);
});

test('mixed tile pixel moves follow original charts, keep contacts intact and reject ambiguous scales',async()=>{
  const {pixelGrids}=await import('../public/uv-page-navigation.mjs');
  const {uvTopology,uvTransform}=await import('../public/uv-topology.mjs');
  const layout={size:4096,tiles:[{number:1002},{number:1003,size:512}]};
  const mesh=uvTopology([{vertices:[[1,.5],[.8,.25],[.8,.75],[1.2,.25],[1.2,.75],[2.1,.25],[2.4,.25],[2.1,.75]],
    corners:[0,1,2,0,3,4,5,6,7],islands:[0,1,2]}]);
  const ids=new Set([0,3,4,5,6,7]),islands=new Set([1,2]);
  const base=[1024,4096];
  const [x,y]=pixelGrids(mesh,ids,null,layout,base);
  assert.equal(x,null); // One vertex is shared by 1001 and 1002.
  assert.equal(y[0],4096);
  assert.equal(y[5],512);
  const [grid]=pixelGrids(mesh,ids,islands,layout,base);
  const edit=uvTransform(mesh,ids,true,1,islands);
  assert.ok(edit.previewPixels(0,-1,grid));
  assert.equal(mesh.points[0][0],1-1/4096);
  assert.deepEqual(mesh.points[mesh.triangles[0].ids[0]],[1,.5]);
  assert.ok(edit.previewPixels(0,-10,grid));
  assert.equal(mesh.points[0][0],1-10/4096);
  assert.equal(mesh.points[5][0],2.1-10/512);
  assert.equal(edit.previewPixels(0,-5000,grid),false);
  edit.restore();
  assert.deepEqual(mesh.points,mesh.layout[0].vertices);
  const span=uvTopology([{vertices:[[.5,.1],[1.5,.1],[1,.6]],corners:[0,1,2],islands:[0]}]);
  const [u,v]=pixelGrids(span,new Set([0,1,2]),null,layout,base);
  assert.equal(u,null);
  assert.deepEqual([...v],[4096,4096,4096]);
  assert.equal(pixelGrids(span,new Set([0,1,2]),null,{size:512,tiles:[]},base),undefined);
});

test('manual maps use the selected tile resolution and cannot move across tile borders',async()=>{
  const {uvTransform}=await import('../public/uv-topology.mjs');
  const {selectionPage,editScope}=await import('../public/uv-edit-scope.mjs');
  const mesh={points:[[1,0],[8.5,-98.5],[9,-99]],layout:[]},ids=new Set([1,2]);
  const base=[4096,2048],layout={size:8192,tiles:[{number:1999,size:2048,layers:[{mask:'a'}]}]};
  assert.equal(selectionPage(mesh,new Set([0])),1001);
  assert.equal(selectionPage(mesh,new Set()),undefined);
  assert.equal(selectionPage(mesh,ids),1999);
  assert.throws(()=>editScope(layout,undefined,base,true),/同一瓦片/);
  assert.throws(()=>editScope(layout,1998,base,true),/没有独立贴图/);
  assert.deepEqual(editScope(layout,undefined,base,false).size,base);
  const {size,operation}=editScope(layout,1999,base,true);
  assert.deepEqual(size,[2048,2048]);
  assert.deepEqual(operation,{tile:1999,size,keepPaint:false,udim:true,transferTile:true});
  const edit=uvTransform(mesh,ids,true,1,null,1999);
  assert.equal(edit.preview([-.6,0]),false);
  assert.equal(edit.preview([-.5,0]),true);
  edit.restore();
  assert.deepEqual(mesh.points[1],[8.5,-98.5]);
});

test('frame all UDIM pages, navigate to a single chart, and skip straddling islands on select',async()=>{
  const {navigationPages,pageIslands,centeredPage,pagePosition,pageDimensions}=await import('../public/uv-page-navigation.mjs');
  const mesh={points:[[0,0],[1,1],[1,0],[2,-1],[1.4,.1]],groups:[[],[],[],[[0,1],[2,3],[0,4]]]};
  const layout={size:512,tiles:[{number:1012,size:4096},{number:1999}]};
  assert.deepEqual(navigationPages(mesh,layout),[1001,1002,1012,1999]);
  assert.deepEqual(pageIslands(mesh,1001),[0]);
  assert.deepEqual(pageIslands(mesh,1012),[1]);
  assert.deepEqual(pageIslands(mesh,1002),[]);
  assert.deepEqual(pageDimensions(layout,1012,[512,256]),[4096,4096]);
  assert.deepEqual(pageDimensions(layout,1001,[512,256]),[512,256]);
  assert.deepEqual(pageDimensions({...layout,tiles:[{number:1001,color:'#ffffff'}]},1001,[512,256]),[512,256]);
  assert.deepEqual(pageDimensions({...layout,tiles:[{number:1001,size:2048}]},1001,[512,256]),[2048,2048]);
  const view={extent:600,width:800,height:400};
  assert.deepEqual(pagePosition([1001],view,.5),[1,[0,0]]);
  const [zoom,pan]=pagePosition([1999],view,.5,8192);
  assert.equal(centeredPage({size:zoom*600,sizeY:zoom*300,pan}),1999);
  const [all,offset]=pagePosition([1001,1999],view,.5);
  assert.ok(all*600*9<view.width&&all*300*100<view.height);
  assert.ok(offset[0]<0&&offset[1]>0);
  mesh.positionVersion=1;mesh.points[3]=[2,1];
  assert.deepEqual(pageIslands(mesh,1012),[]);
});

test('UV outline export covers intermediate tiles without duplicating edges of adjacent whole islands',async()=>{
  const {navigationPages,layoutEdges}=await import('../public/uv-page-navigation.mjs');
  const across={island:0,ids:[0,1]},border={island:1,ids:[2,3]},diagonal={island:2,ids:[4,5]};
  const mesh={points:[[.2,.3],[3.3,.4],[1,.2],[1,.8],[.5,.5],[1.5,-.5],[.5,.2]],
    groups:[[],[],[],[[0,1],[2,3,6],[4,5]]],edges:[across,border,diagonal]};
  const pages=layoutEdges(mesh);
  assert.deepEqual(navigationPages(mesh,{tiles:[]}),[1001,1002,1003,1004,1012]);
  assert.deepEqual(pages.get(1001),[across,border,diagonal]);
  assert.deepEqual(pages.get(1002),[across]);
  assert.deepEqual(pages.get(1003),[across]);
  assert.deepEqual(pages.get(1012),[diagonal]);
  assert.deepEqual([...layoutEdges(mesh,1012).values()],[[diagonal]]);
});
