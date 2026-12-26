import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeFootprint,componentStats,preflightPlan,qualityRisk,riskParts} from '../public/material-preflight.mjs';
import {hardwareCandidate} from '../public/wt-assist-core.mjs';

const rows=new Uint32Array(16);
new Float32Array(rows.buffer).set([0,0,0,0,0, 1,0,0,1,0, 0,1,0,0,1],1);
const side=256,map=new Uint8Array(side*side);
const plan={normal:[0,0,1],source:0,output:[4096,2048]};
map[50*side+40]=1; // Inside.
map[80*side+100]=2; // Protected.
map[200*side+100]=1; // Inside the bounding box, outside the face.

test('preflight uses mask pixel centres and the weakest axis of a rectangular UV chart',()=>{
  const {metrics:m}=analyzeFootprint(rows,map,side,plan);
  assert.deepEqual([...m],[2048,2,1,32896]);
  const mirror=rows.slice();
  new Float32Array(mirror.buffer).set([1,0],4);
  new Float32Array(mirror.buffer).set([0,0],9);
  new Float32Array(mirror.buffer).set([1,1],14);
  assert.deepEqual([...analyzeFootprint(mirror,map,side,plan).metrics],[2048,2,0,32896]);
  const degenerate=rows.slice();
  new Float32Array(degenerate.buffer)[15]=0;
  assert.deepEqual([...analyzeFootprint(degenerate,map,side,plan).metrics],[0,0,0,0]);
  assert.throws(()=>analyzeFootprint(rows,map,512,plan),/预检参数/);
});

test('overlay density includes source resolution and grazing angles, independently of viewport size',()=>{
  const p={...plan,source:800,normal:[Math.sqrt(15)/4,0,.25]};
  const [density,stretch]=analyzeFootprint(rows,map,side,p).metrics;
  assert.equal(density,200);assert.equal(stretch,4);
  assert.equal(qualityRisk(density,stretch,20),true);
  assert.equal(qualityRisk(400,1,5),false);
  assert.equal(qualityRisk(399,1,5),true);
});

test('project plans preserve texture set aspect and convert world normals to viewport coordinates',()=>{
  const layer={id:'b',image:'logo',projector:{normal:[0,1,0],size:.5}};
  const doc={id:'p',source:{material:'hull'},paint:{
    assets:{img:{width:1024,height:512},logo:{width:512,height:128}},
    layers:[{maps:{color:'img'}},layer],textureLayout:{hull:{size:2048}}}};
  const decal=preflightPlan(doc,layer);
  assert.deepEqual(decal.output,[2048,1024]);assert.deepEqual(decal.normal,[0,0,-1]);
  assert.equal(decal.source,1024);assert.equal(decal.isolatedLayer,'b');
  delete doc.paint.textureLayout;
  assert.deepEqual(preflightPlan(doc,layer).output,[1024,512]);
  assert.equal(preflightPlan(doc,{id:'mask'}).inspectMask,'mask');
});

test('only covered components are candidates, and vehicle-specific labels require the plugin',()=>{
  const model={rows,labels:[0],parts:new Map([[0,{k:0,count:1}]])};
  const stats=componentStats(model,analyzeFootprint(rows,map,side,plan).metrics);
  assert.deepEqual(stats.get(0).size,[1,1,0]);
  stats.set(1,{k:1,count:16,hit:0,size:[.03,.03,.02]});
  stats.set(2,{k:2,count:16,hit:45,size:[.03,.03,.02]});
  stats.set(3,{k:3,count:16,hit:12,size:[.16,.05,.02]});
  assert.deepEqual([...riskParts(stats,5)],[[2,'小型独立件']]);
  assert.deepEqual([...riskParts(stats,5,hardwareCandidate)],[[2,'紧固件候选'],[3,'铰链或卡扣候选']]);
});

test('only enabled, unchanged terminal protection masks are displayed as protected',()=>{
  const fx={kind:'texture',pattern:'image',asset:'m',projection:'uv',offsetX:0,offsetY:0,rotation:0,scale:1,opacity:1,enabled:true,blend:'multiply'};
  const doc={source:{material:'A'},paint:{assets:{m:{name:'连通块保护 · 排除1 块'}},layers:[]}};
  const layer={id:'fill',maskEffects:[fx]};
  assert.deepEqual(preflightPlan(doc,layer).guards,['m']);
  layer.maskEffects.push({kind:'paint',enabled:true,blend:'replace'});
  assert.deepEqual(preflightPlan(doc,layer).guards,[]);
  layer.maskEffects.pop();fx.rotation=90;
  assert.deepEqual(preflightPlan(doc,layer).guards,[]);
});

test('inward folds need ink on both UV charts, with consistent winding and object ownership',()=>{
  const faces=new Uint32Array(32),data=new Float32Array(faces.buffer);
  faces.set(rows);
  data.set([1,0,0,1,1, 0,0,0,0,1, 0,0,1,1,0],17);
  const pixels=new Uint8Array(side*side);
  const edges=()=>[...analyzeFootprint(faces,pixels,side,plan).creases];
  pixels[10]=1;
  assert.deepEqual(edges(),[0,0]);
  pixels[255*side+10]=1;
  assert.deepEqual(edges(),[4,4]);
  data[29]=-1;
  assert.deepEqual(edges(),[0,0]);
  data[29]=1;faces[16]=1;
  assert.deepEqual(edges(),[0,0]);
});
