import test from 'node:test';
import assert from 'node:assert/strict';
import {writer} from '../mesh-glb.mjs';
import {meshSummary,modelContext} from '../plugins/agent/geometry.mjs';

function prism(count=6,{mod=()=>{},inset=1}={}){
  const doc={asset:{version:'2.0'},buffers:[{}],bufferViews:[],accessors:[],nodes:[
    {translation:[5,4,2],children:[1]},{mesh:0,scale:[2,1,2]}],scene:0,scenes:[{nodes:[0]}]};
  const output=writer(doc,Buffer.alloc(0)),points=[],triangles=[];
  for(const y of [-.5,.5]){
    for(let i=0;i<count;i++){
      const angle=2*Math.PI*i/count,radius=i%2?inset:1;
      points.push(Math.cos(angle)*radius,y,Math.sin(angle)*radius);
    }
    points.push(0,y,0);
  }
  const n=count+1;
  for(let i=0;i<count;i++){
    const k=(i+1)%count;
    triangles.push(i,k,count,n+k,n+i,n+count,i,n+i,n+k,i,n+k,k);
  }
  const attributes={POSITION:output.attribute(points,'VEC3',5126)};
  const indices=output.attribute(triangles,'SCALAR',5125);
  doc.meshes=[{primitives:[{attributes,indices}]}];
  mod(doc);
  return output.finish();
}

test('context describes an extruded profile in world units without returning geometry buffers',()=>{
  const result=meshSummary(prism());
  assert.equal(result.triangles,24);
  assert.equal(result.positions,14);
  assert.equal(result.profile.axis,'Y');
  assert.equal(result.profile.thickness,1);
  assert.deepEqual(result.profile.center,[5,2]);
  assert.deepEqual(result.profile.corners,[{count:6,radius:2,angle_deg:120}]);
  assert.equal(result.boundary_edges,0);
  assert.ok(JSON.stringify(result).length<900);
});

test('concave profiles expose both corner families independently of the vertex order',()=>{
  const shape=meshSummary(prism(10,{inset:.5}));
  assert.deepEqual(shape.profile.corners.map(group=>group.count),[5,5]);
  assert.deepEqual(shape.profile.corners.map(group=>group.radius),[2,1]);
  assert.ok(shape.profile.corners[0].angle_deg<90);
  assert.ok(shape.profile.corners[1].angle_deg>180);
});

test('rejects incomplete, external, cyclic and oversized meshes before reading any external resource',()=>{
  for(const mod of [doc=>doc.buffers[0].uri='local.bin',doc=>doc.nodes[1].children=[0],
      doc=>doc.accessors[0].count=500000,doc=>doc.meshes[0].primitives[0].mode=1,
      doc=>doc.bufferViews[0].byteLength=4,doc=>doc.nodes[1].skin=0]){
    assert.throws(()=>meshSummary(prism(5,{mod})));
  }
  assert.throws(()=>meshSummary(Buffer.from('not a GLB')));
});

test('only uses the configured revision endpoint and drops a mismatched or oversized snapshot',async()=>{
  const project='model1',revision=7,origin='http://127.0.0.1:8766',signal=AbortSignal.timeout(5000);
  const data=prism();
  const get=async(headers,body=data)=>modelContext({project,revision,origin,signal,request:async(url,opts)=>{
    assert.equal(url,origin+'/api/projects/model1/paint/model-glb');
    assert.equal(opts.redirect,'error');
    assert.deepEqual(JSON.parse(opts.body),{revision});
    return new Response(body,{headers:{'content-length':String(data.length),'x-paint-revision':'7',...headers}});
  }});
  assert.equal((await get({})).triangles,24);
  assert.equal((await get({'x-paint-revision':'8'})).read_back,false);
  assert.equal((await get({'content-length':String(200*1024*1024)})).read_back,false);
  assert.equal((await get({},Buffer.alloc(20))).read_back,false);
});
