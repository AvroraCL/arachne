import test from 'node:test';import assert from 'node:assert/strict';
import {collectionSwitches,outlineDropDestination,outlineCollectionSelection,outlineSelectionReady,outlineAncestors,outlineBranches,outlineFoldLevel,outlineRows,outlineStep} from '../public/scene-outline.mjs';
import {applySceneCollectionsCommand,collectionObjectIds,validateSceneCollections} from '../public/scene-collections.mjs';
const items=[{id:1,label:'机体',parentId:null},{id:2,label:'左翼',parentId:1},{id:3,label:'翼尖',parentId:2},{id:4,label:'座舱',parentId:null}];
test('collection controls follow live visibility and render flags independently',()=>{
  const members=[{id:1,sourceLabel:'Top'},{id:2,sourceLabel:'Cover'}];
  const visibility=new Map([[1,'visible'],[2,'hidden']]),flags=new Map();
  const read=()=>collectionSwitches(members,visibility,name=>flags.get(name)??null);
  assert.deepEqual(read(),{visible:true,rendered:null});
  flags.set('Top',false);flags.set('Cover',true);
  visibility.set(1,'hidden');
  assert.deepEqual(read(),{visible:false,rendered:true});
  flags.set('Cover',false);
  assert.deepEqual(read(),{visible:false,rendered:false});
  visibility.set(2,'visible');
  assert.deepEqual(read(),{visible:true,rendered:false});
  flags.set('Top',true);
  assert.deepEqual(read(),{visible:true,rendered:true});
  assert.deepEqual(collectionSwitches([],visibility,()=>true),{visible:false,rendered:null});
});
test('an outline-only selection transfers once when all selected objects reappear',()=>{
  const hidden=new Map([[1,'hidden'],[2,'hidden']]),partial=new Map([[1,'visible'],[2,'hidden']]);
  const shown=new Map([[1,'visible'],[2,'visible']]);
  assert.equal(outlineSelectionReady([1],hidden,partial),true);
  assert.equal(outlineSelectionReady([1,2],hidden,partial),false);
  assert.equal(outlineSelectionReady([1,2],partial,shown),true);
  assert.equal(outlineSelectionReady([1,2],shown,shown),false);
  assert.equal(outlineSelectionReady(null,hidden,shown),false);
});
test('outline uses real parents, keeps sibling order, and folding preserves the source',()=>{
  const original=JSON.stringify(items);assert.deepEqual(outlineRows(items).map(r=>[r.item.id,r.depth,r.hasChildren]),[[1,0,true],[2,1,true],[3,2,false],[4,0,false]]);
  assert.deepEqual(outlineRows(items,{collapsed:[1]}).map(r=>r.item.id),[1,4]);assert.deepEqual(outlineRows(items,{collapsed:[2]}).map(r=>r.item.id),[1,2,4]);assert.equal(JSON.stringify(items),original);
});
test('search retains ancestor paths and temporarily opens folded parents without clearing folding',()=>{
  const collapsed=[1,2],rows=outlineRows(items,{query:' 翼尖 ',collapsed});assert.deepEqual(rows.map(r=>[r.item.id,r.matched,r.expanded]),[[1,false,true],[2,false,true],[3,true,false]]);assert.deepEqual(collapsed,[1,2]);assert.deepEqual(outlineRows(items,{collapsed}).map(r=>r.item.id),[1,4]);assert.deepEqual(outlineRows(items,{query:'missing'}),[]);
});
test('flat scenes, missing parents and case-insensitive full names remain readable',()=>{
  assert.deepEqual(outlineRows([{id:'a',label:'vehicle#FUSE',parentId:'missing'}],{query:'fuse'}).map(r=>[r.item.id,r.depth]),[['a',0]]);assert.deepEqual(outlineRows([]),[]);
});
test('state filters keep ancestor paths and combine with aliases and original names',()=>{
  const renamed=items.map(item=>item.id===3?{...item,label:'翼尖改名',sourceLabel:'vehicle#WINGTIP'}:item);
  const result=outlineRows(renamed,{query:'ＷＩＮＧ',collapsed:[1,2],filterIds:new Set([3,4])});
  assert.deepEqual(result.map(({item,matched,expanded})=>[item.id,matched,expanded]),[[1,false,true],[2,false,true],[3,true,false]]);
  assert.deepEqual(outlineRows(renamed,{query:'左翼',filterIds:new Set([2])}).map(r=>[r.item.id,r.hasChildren]),[[1,true],[2,false]]);
  assert.deepEqual(outlineRows(renamed,{query:'左翼',filterIds:new Set([3])}),[]);
});
test('branch guides end at the last visible sibling after filtering',()=>{
  const guides=rows=>rows.map(({item,ancestorGuides,hasNext})=>[item.id,ancestorGuides,hasNext]);
  assert.deepEqual(guides(outlineRows(items)),[[1,[],true],[2,[true],false],[3,[true,false],false],[4,[],false]]);
  assert.deepEqual(guides(outlineRows(items,{query:'翼尖'})),[[1,[],false],[2,[false],false],[3,[false,false],false]]);
});
test('recursive folding targets only branches in the requested subtree',()=>{
  const nested=[...items,{id:5,label:'仪表',parentId:4}];
  assert.deepEqual([...outlineBranches(nested,1)],[1,2]);
  assert.deepEqual([...outlineBranches(nested,3)],[]);
  assert.deepEqual([...outlineBranches(nested)].sort(),[1,2,4]);
  assert.deepEqual(outlineRows(nested,{collapsed:outlineBranches(nested,1)}).map(row=>row.item.id),[1,4,5]);
  assert.deepEqual(outlineAncestors(nested,3),[2,1]);
  assert.deepEqual(outlineFoldLevel(nested,[],false),{rootCollapsed:false,branches:[2]});
  assert.deepEqual(outlineFoldLevel(nested,[1,4],false),{rootCollapsed:true,branches:[]});
  assert.deepEqual(outlineFoldLevel(nested,[1,4],true),{rootCollapsed:false,branches:[1,4]});
});
test('viewport fallback IDs and keyboard selection preserve the order of visible rows',()=>{
  const legacy=[{id:-8,label:'父级'},{id:-12,parentId:-8,label:'旧模型'}];
  assert.deepEqual(outlineRows(legacy,{query:'旧模型'}).map(row=>row.item.id),[-8,-12]);
  assert.deepEqual(outlineStep([-8,-12],-8,true,[-8],true),{selected:[-8,-12],active:-12});
  assert.deepEqual(outlineStep([-8,-12],null,false,[],false),{selected:[-12],active:-12});
  assert.equal(outlineStep([],null,true,[],true),null);
});
test('arrow navigation follows visible mesh, camera and light rows without mixing their IDs',()=>{
  const rows=[1,2,'camera:main','camera:1','light:1','light:2'];
  for(const [from,forward,to] of [[2,true,'camera:main'],['camera:main',false,2],['camera:1',true,'light:1'],['light:2',false,'light:1']]){
    assert.deepEqual(outlineStep(rows,from,forward,[from],false),{active:to,selected:[to]});
  }
  const cameras=rows.filter(id=>String(id).startsWith('camera:'));
  assert.deepEqual(outlineStep(cameras,'camera:1',true,[],false),{active:'camera:1',selected:['camera:1']});
});
test('scene collections add, nest, rename, assign objects, and safely reparent on removal',()=>{
  let state=applySceneCollectionsCommand(undefined,{action:'add',id:'c1',objects:['Housing']});
  assert.deepEqual(state,{collections:[{id:'c1',name:'集合 1',parentId:null}],members:{Housing:'c1'}});
  state=applySceneCollectionsCommand(state,{action:'add',id:'c2',parentId:'c1',objects:['Cover']});
  assert.equal(state.collections[1].name,'集合 2');
  const sceneItems=[{id:1,label:'Housing'},{id:2,label:'Cover'}];
  assert.deepEqual(collectionObjectIds(state,'c1',sceneItems),[1,2]);
  assert.deepEqual(collectionObjectIds(state,'c2',sceneItems),[2]);
  state=applySceneCollectionsCommand(state,{action:'rename',id:'c1',name:'外壳组'});
  assert.equal(state.collections[0].name,'外壳组');
  // Removing parent collection keeps child collection and objects safe at root.
  state=applySceneCollectionsCommand(state,{action:'remove',id:'c1'});
  assert.deepEqual(state.collections,[{id:'c2',name:'集合 2',parentId:null}]);
  assert.deepEqual(state.members,{Cover:'c2'});
  state=applySceneCollectionsCommand(state,{action:'assign',objects:['Cover'],collectionId:null});
  assert.deepEqual(state.members,{});
  assert.equal(applySceneCollectionsCommand(state,{action:'remove',id:'c2'}),undefined);
  assert.throws(()=>validateSceneCollections({collections:[{id:'a',name:'A',parentId:'a'}],members:{}}),/层级无效/);
});

test('pending outliner picks transfer only after every selected object becomes selectable',()=>{
  const shown=new Map([[1,'visible'],[2,'visible']]),hidden=new Map([[1,'hidden'],[2,'visible']]);
  const one=new Set([1]),two=new Set([1,2]);
  assert.equal(outlineSelectionReady([1,2],shown,shown,two,one),false);
  assert.equal(outlineSelectionReady([1,2],shown,shown,one,new Set()),true);
  assert.equal(outlineSelectionReady([1,2],shown,hidden,one,new Set()),false);
  assert.equal(outlineSelectionReady([1,2],hidden,shown,one,one),false);
  assert.equal(outlineSelectionReady([2],shown,shown,one,new Set()),false);
});

test('collection selection follows visible members in tree order and preserves fully hidden rows for the outliner',()=>{
  const visibility=new Map([[0,'visible'],[1,'hidden'],[2,'visible'],[3,'inherited']]);
  assert.deepEqual(outlineCollectionSelection([2,1,0],visibility,false),[2,0]);
  assert.deepEqual(outlineCollectionSelection([1,3],visibility,false),[1,3]);
  assert.deepEqual(outlineCollectionSelection([2,1,0],visibility,true),[]);
});

test('one-level folding plans nested collections and object branches together without mixing IDs',()=>{
  const data={collections:[{id:'1'},{id:'b',parentId:'1'},{id:'c',parentId:'b'}],members:{Body:'c',Wing:'c'}};
  const rows=[{id:1,label:'机体',sourceLabel:'Body'},{id:2,label:'Wing',parentId:1}];
  assert.deepEqual(outlineFoldLevel(rows,[],false,data),{rootCollapsed:false,branches:[1]});
  assert.deepEqual(outlineFoldLevel(rows,[1],false,data),{rootCollapsed:false,branches:['c']});
  assert.deepEqual(outlineFoldLevel(rows,[1],false,data,['c']),{rootCollapsed:false,branches:['b']});
  assert.deepEqual(outlineFoldLevel(rows,[1],true,data,['1','b','c']),{rootCollapsed:false,branches:['1']});
});

test('drag targets must exist, move at least one member and never create a collection cycle',()=>{
  const data={collections:[{id:'a',name:'主体'},{id:'b',parentId:'a',name:'镜头'},{id:'c',parentId:'b',name:'外壳'}],members:{Lens:'b',Case:'c'}};
  const group={kind:'collection',id:'b'};
  for(const id of ['a','b','c','removed'])assert.equal(outlineDropDestination(data,group,id),null);
  assert.equal(outlineDropDestination(data,group,null),'场景集合');
  const obj={kind:'objects',sourceLabels:['Lens']};
  assert.equal(outlineDropDestination(data,obj,'b'),null);
  assert.equal(outlineDropDestination(data,obj,'removed'),null);
  assert.equal(outlineDropDestination(data,obj,'c'),'外壳');
  assert.equal(outlineDropDestination(data,{...obj,sourceLabels:['Lens','Case']},'b'),'镜头');
});
