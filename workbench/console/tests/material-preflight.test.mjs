import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeFootprint,componentStats,coverageSample,preflightPlan,qualityRisk,riskParts} from '../public/material-preflight.mjs';
import {hardwareCandidate,sourceExportSize} from '../public/wt-assist-core.mjs';

const rows=new Uint32Array(16);
new Float32Array(rows.buffer).set([0,0,0,0,0, 1,0,0,1,0, 0,1,0,0,1],1);
const side=256,map=new Uint8Array(side*side);
const plan={normal:[0,0,1],source:0,output:[4096,2048]};
map[50*side+40]=1; // Inside.
map[80*side+100]=2; // Protected.
map[200*side+100]=1; // Inside the bounding box, outside the face.

test('shared fill coverage reaches both UV copies without counting empty masks, protected or rejected projections',()=>{
  const pair=new Uint32Array(32);pair.set(rows);pair.set(rows,16);pair[16]=2;
  const pixels=new Uint8Array(side*side);
  pixels[0]=coverageSample(2,255,true);
  pixels[1]=coverageSample(2,0,true);
  pixels[2]=coverageSample(1,255,true);
  pixels[3]=coverageSample(2,255,false);
  assert.deepEqual([...pixels.slice(0,4)],[3,2,2,2]);
  assert.deepEqual([0,4,7].map(f=>coverageSample(f,255,false)),[0,0,1]);
  const {metrics,creases,shared}=analyzeFootprint(pair,pixels,side,plan);
  assert.deepEqual([...shared],[1,1]);
  assert.deepEqual([...creases],[0,0]);
  const stats=componentStats({rows:pair,labels:[0,1],parts:new Map([[0,{}],[1,{}]])},metrics,shared);
  for(const p of stats.values()){assert.equal(p.hit,1);assert.equal(p.shared,true);}
});

test('plugin uses default colour export dimensions only for a verified original',()=>{
  for(const [colorSize,target] of [[[512,512],[1024,1024]],[[1024,512],[2048,1024]],[[1024,64],[2048,128]],[[4096,2048],[4096,2048]]]){
    assert.deepEqual(sourceExportSize({colorSize,colorLoaded:true}),target);
    assert.equal(sourceExportSize({colorSize,colorLoaded:false}),undefined);
  }
  assert.equal(sourceExportSize({colorLoaded:true,colorSize:[0,256]}),undefined);
  assert.equal(sourceExportSize(),undefined);
});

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

test('the 1K preview mask uses the same face coverage and target metrics as other proxy sizes',()=>{
  const pixels=new Uint8Array(1024*1024);
  pixels[200*1024+160]=1;
  pixels[320*1024+400]=2;
  assert.deepEqual([...analyzeFootprint(rows,pixels,1024,plan).metrics],[2048,2,1,1024*1025/2]);
  assert.throws(()=>analyzeFootprint(rows,new Uint8Array(1025**2),1025,plan),/预检参数/);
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
  doc.paint.uvTransfers=[{tileMaterial:'A',tile:1012},{material:'B'}];
  assert.deepEqual(preflightPlan(doc,layer).guards,['m']);
  doc.paint.uvTransfers.push({material:'A'});
  assert.deepEqual(preflightPlan(doc,layer).guards,[]);
  delete doc.paint.uvTransfers;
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
