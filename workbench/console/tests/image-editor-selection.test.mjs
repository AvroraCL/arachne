import test from 'node:test';
import assert from 'node:assert/strict';
import {createProjectState} from '../public/project-state.mjs';
import {createImageEditorSelection} from '../public/image-editor-selection.mjs';

test('image editors own independent selections while panels follow the active canvas',()=>{
  const shared=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}});
  const documents={a:{layers:[{id:'a1'},{id:'a2'},{id:'a3'}]},b:{layers:[{id:'b1'}]}};
  shared.publish({id:'p1',revision:0,paint:{imageDocuments:documents}});
  let changes=0;const left=createImageEditorSelection(shared,{areaId:'left',onChange:()=>changes++}),right=createImageEditorSelection(shared,{areaId:'right',onChange:()=>changes++});
  const a={documentId:'a',layerId:'a1',target:'pixels'},b={documentId:'b',layerId:'b1',target:'pixels'},mask={documentId:'b',layerId:'b1',target:'mask'};
  left.project.selectImage(a);right.project.selectImage(b);left.activate();assert.deepEqual(shared.imageContext,a);assert.deepEqual(right.project.imageContext,b);
  const third=createImageEditorSelection(shared,{areaId:'third'});assert.deepEqual(third.project.imageContext,a);third.project.selectImage({...a,layerId:'a3'});assert.deepEqual(shared.imageContext,a);third.dispose();
  right.activate();assert.deepEqual(shared.imageContext,b);shared.selectImage(mask);assert.deepEqual(right.project.imageContext,mask);assert.deepEqual(left.project.imageContext,a);
  left.project.selectImage({...a,layerId:'a2'});assert.deepEqual(shared.imageContext,mask);left.activate();assert.equal(shared.imageContext.layerId,'a2');
  shared.publish({id:'p2',revision:0,paint:{imageDocuments:{c:{layers:[{id:'c1'}]}}}});assert.equal(left.project.imageContext,null);left.project.selectImage({documentId:'c',layerId:'c1',target:'pixels'});assert.equal(shared.imageContext.documentId,'c');
  shared.publish({id:'p1',revision:1,paint:{imageDocuments:documents}});assert.equal(left.project.imageContext.layerId,'a2');assert.equal(right.project.imageContext.target,'mask');assert.equal(shared.imageContext.layerId,'a2');
  const copy=left.getState();copy.p1.layerId='changed';assert.equal(left.project.imageContext.layerId,'a2');assert.ok(changes>0);
  left.dispose();assert.equal(shared.imageEditor,null);right.activate();assert.equal(shared.imageContext.target,'mask');right.dispose();assert.equal(shared.listenerCount(),0);
});

test('a canvas activated before project loading publishes its selection when the project arrives',()=>{
  const shared=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}}),view=createImageEditorSelection(shared,{areaId:'main'});
  view.activate();assert.equal(shared.imageEditor,'main');shared.publish({id:'project',revision:0,paint:{}});
  view.project.selectImage({documentId:'image',layerId:'pixel',target:'mask'});assert.deepEqual(shared.imageContext,{documentId:'image',layerId:'pixel',target:'mask'});view.dispose();
});

test('an inactive canvas initializes empty image panels without taking focus from the material workspace',()=>{
  const shared=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}});
  const a={documentId:'a',layerId:'a1',target:'pixels'},b={documentId:'b',layerId:'b1',target:'mask'};
  shared.publish({id:'p1',revision:0,paint:{imageDocuments:{a:{layers:[{id:'a1'}]},b:{layers:[{id:'b1'}]}}}});
  const left=createImageEditorSelection(shared,{areaId:'left',saved:{p1:a}}),right=createImageEditorSelection(shared,{areaId:'right'});
  assert.deepEqual(left.project.imageContext,a);assert.deepEqual(shared.imageContext,a);assert.equal(shared.imageEditor,null);assert.equal(shared.editorDomain,'material');
  right.project.selectImage(b);assert.deepEqual(shared.imageContext,a);assert.deepEqual(right.project.imageContext,b);
  right.activate();assert.deepEqual(shared.imageContext,b);assert.equal(shared.imageEditor,'right');
  left.dispose();right.dispose();

  const empty=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}});empty.publish({id:'p2',revision:0,paint:{imageDocuments:{a:{layers:[{id:'a1'}]}}}});
  const view=createImageEditorSelection(empty,{areaId:'canvas'});view.project.selectImage(a);assert.deepEqual(empty.imageContext,a);assert.equal(empty.editorDomain,'material');view.dispose();
});

test('a stale saved document or layer is not published before the canvas chooses a valid replacement',()=>{
  const shared=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}}),valid={documentId:'b',layerId:'b1',target:'pixels'};
  shared.publish({id:'p',revision:0,paint:{imageDocuments:{b:{layers:[{id:'b1'}]}}}});
  const view=createImageEditorSelection(shared,{areaId:'canvas',saved:{p:{documentId:'missing',layerId:'old',target:'pixels'}}});
  assert.equal(view.project.imageContext.documentId,'missing');assert.equal(shared.imageContext,null);
  view.project.selectImage({documentId:'b',layerId:null,target:'pixels'});assert.equal(shared.imageContext,null);
  view.project.selectImage(valid);assert.deepEqual(shared.imageContext,valid);view.dispose();
});

test('a canvas retains the newest 32 project selections and restores an independent copy',()=>{
  const shared=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}});
  const paint={imageDocuments:{image:{layers:[{id:'ink'}]}}};
  const saved=Object.fromEntries(Array.from({length:33},(_,i)=>['project-'+i,{documentId:'image',layerId:'ink',target:i%2?'mask':'pixels'}]));
  const canvas=createImageEditorSelection(shared,{areaId:'canvas',saved});
  assert.equal(Object.hasOwn(canvas.getState(),'project-0'),false);
  shared.publish({id:'project-1',revision:0,paint});
  assert.equal(canvas.project.imageContext.target,'mask');
  shared.publish({id:'project-33',revision:0,paint});
  assert.equal(canvas.project.imageContext,null);
  canvas.project.selectImage({documentId:'image',layerId:'ink',target:'pixels'});
  const state=canvas.getState();
  assert.equal(Object.keys(state).length,32);
  assert.equal(Object.hasOwn(state,'project-1'),false);
  state['project-33'].layerId='other';
  assert.equal(canvas.project.imageContext.layerId,'ink');
  canvas.dispose();
});

test('tab order is independent from document order, supports close last, reopen and removal',()=>{
  const view=createImageEditorSelection(createProjectState({}),{areaId:'tabs'});
  const documents=['a','b','c'];
  const initial=view.planTabs({documents,order:['b','b','deleted'],closed:[],active:'b'});
  assert.deepEqual(initial,{order:['b','a','c'],closed:[],active:'b'});
  const step=(state,edit)=>view.planTabs({documents,...state,...edit});
  const moved=step(initial,{moveTab:{id:'b',target:'c',after:true}});
  assert.deepEqual(moved,{order:['a','c','b'],closed:[],active:'b'});
  const one=step(moved,{close:'b'}),two=step(one,{close:'a'});
  assert.equal(one.active,'c');assert.equal(two.active,'c');
  const empty=step(two,{close:'c'});
  assert.deepEqual(step(empty,{}),{order:[],closed:['b','a','c'],active:null});
  assert.deepEqual(step(empty,{active:'a'}),{order:['a'],closed:['b','c'],active:'a'});
  assert.deepEqual(step(empty,{documents:['a','new']}),{order:['new'],closed:['a'],active:'new'});
  assert.equal(step(initial,{close:'b'}).active,'a');
  view.dispose();
});
