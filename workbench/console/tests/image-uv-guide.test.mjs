import assert from 'node:assert/strict';
import test from 'node:test';
import {guideTarget,guideSource} from '../public/image-uv-guide.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {materialView} from '../public/material-focus.mjs';

test('a UV guide follows nested bindings and uses the active stack to resolve shared drawings',()=>{
  const paint={layers:[],imageDocuments:{},assets:{}};
  const doc={id:'sample',revision:1,source:{material:'Main'},paint};
  const edit=(action,extra)=>imageDocumentOperation(paint,{op:'image',action,documentId:'root',...extra});
  edit('create');
  edit('addLayer',{layerId:'ink',kind:'pixel'});
  edit('embedLayer',{layerId:'ink',newDocumentId:'inner'});
  edit('bind',{channel:'color',newLayerId:'graphic'});
  paint.textureSets={Trim:{layers:paint.layers},Metal:{layers:[]}};
  paint.layers=[];
  assert.equal(guideTarget(doc,'inner').name,'Trim');
  assert.equal(guideTarget(materialView(doc,'Metal'),'root').name,'Trim');
  paint.layers=structuredClone(paint.textureSets.Trim.layers);
  assert.equal(guideTarget(doc,'inner').name,'Main');
  assert.deepEqual(guideTarget(materialView(doc,'Trim'),'inner'),{primary:'Main',name:'Trim'});
  paint.layers=[];paint.textureSets.Trim.layers=[];
  assert.equal(guideTarget(materialView(doc,'Metal'),'root').name,'Metal');
  assert.equal(guideTarget(materialView(doc,'Unregistered',{base:{}}),'root').name,'Main');
});

test('only a matching project and drawing can reuse a wire override, with no mesh read on brush edits',()=>{
  const paint={layers:[],imageDocuments:{board:{width:4096,height:2048,layers:[]}},textureSets:{Trim:{layers:[]}}};
  const doc={id:'sample',revision:1,source:{material:'Main',format:'glb',reviewSource:'original'},paint};
  const prefs={current:true,slot:'Trim',set:1,page:1012,scope:guideSource(doc,'board').scope};
  const guide=()=>guideSource(doc,'board',prefs);
  const first=guide();
  assert.equal(first.current,true);
  assert.deepEqual(first.size,[4096,2048]);
  assert.equal(first.page,1012);
  assert.equal(first.name,'Trim');
  prefs.opacity=50;
  assert.equal(guide().opacity,50);
  assert.equal(guide().key,first.key);
  prefs.outline=true;
  assert.notEqual(guide().key,first.key);
  assert.equal(guide().wireKey,first.wireKey);
  for(const patch of [{set:0},{page:1001},{current:false},{slot:'Main'}])
    assert.notEqual(guideSource(doc,'board',{...prefs,...patch}).wireKey,first.wireKey);
  prefs.outline=false;
  doc.revision++;
  paint.imageDocuments.board.layers.push({kind:'pixel',id:'ink'});
  assert.equal(guide().key,first.key);
  doc.source.reviewSource='unwrapped';
  assert.notEqual(guide().wireKey,first.wireKey);
  assert.notEqual(guide().key,first.key);
  paint.imageDocuments.copy=structuredClone(paint.imageDocuments.board);
  assert.equal(guideSource(doc,'copy',prefs).current,false);
  doc.id='another';
  assert.equal(guide().current,false);
  assert.equal(guide().name,'Main');
  doc.id='sample';
  doc.source.preservedSurface=true;
  assert.equal(guide().current,false);
});

test('the drawing overlay clips to the same UDIM page as wire export and reports empty pages',async()=>{
  const {currentGuideLines}=await import('../public/image-uv-current.mjs');
  const {layoutSvg}=await import('../public/uv-layout-export.mjs');
  const {layoutEdges}=await import('../public/uv-page-navigation.mjs');
  const {uvTopology}=await import('../public/uv-topology.mjs');
  const quad=(x,y,node)=>({node,primitive:0,vertices:[[x,y],[x+.25,y],[x+.25,y+.25],[x,y+.25]],
    corners:[0,1,2,2,3,0],faces:[0,1],islands:[0,0]});
  const result={layout:[quad(0,0,0),quad(1.5,-.5,1),quad(1.875,-.75,2)],sets:[0,1],set:1};
  const target={tiles:[{number:1001},{number:1012},{number:1022}]};
  const size=[8192,4096],signal=new AbortController().signal;
  let choices;
  const guide=page=>currentGuideLines(result,target,size,page,signal,available=>{choices=available;});
  const actual=await guide(1012);
  assert.deepEqual(choices,{sets:[0,1],set:1,pages:[1001,1012,1013],page:1012});
  const mesh=uvTopology(result.layout);
  const expected=await layoutSvg(mesh.points,layoutEdges(mesh,1012).get(1012),1012,size);
  assert.equal((await actual.text()).replace('#a7dbfd','#191919'),await expected.text());
  assert.throws(()=>guide(1022),/瓦片为空/);
  result.layout.shift();
  await guide();
  assert.equal(choices.page,1012);
});
