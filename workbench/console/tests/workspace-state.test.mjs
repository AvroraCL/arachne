import test from 'node:test';import assert from 'node:assert/strict';
import {area,split,leaves,validateLayout,workspacePreset,splitArea,changeEditor,closeArea,joinAreas,joinable,adjacentAreas,swapAreas,areaRects,migrateLayerEditors,workspaceLayoutFile,parseWorkspaceLayoutFile,adoptWorkspaceLayouts} from '../public/workspace-state.mjs';
import {createProjectState} from '../public/project-state.mjs';import {createEditorRegistry} from '../public/editor-registry.mjs';
import {createViewportProjectViews} from '../public/viewport-project-views.mjs';
import {cameraGuideMode,cameraGuideModes} from '../public/render-camera-frame.mjs';
import {dragWorkspaceCorner,dragWorkspaceDivider,stepWorkspaceDivider,workspaceDividerBorder} from '../public/uv-selection-geometry.mjs';
import {chromeMenuTop,fitMenuAxis,menuColumnRow,menuFocusIndex,menuScrollOffset,selectMenuPosition,selectMenuWidth} from '../public/uv-selection-geometry.mjs';
import {filterSearch,matchesSearch,searchTerms} from '../public/search-picker.mjs';
test('camera guide choices retain old on/off settings and change only viewport state',()=>{
  assert.equal(cameraGuideMode('0').id,'none');
  assert.equal(cameraGuideMode('1').id,'thirds');
  assert.equal(cameraGuideMode('unknown').id,'thirds');
  assert.equal(cameraGuideMode('none').path,'');
  assert.equal(new Set(cameraGuideModes.map(mode=>mode.path)).size,5);
  const state=createProjectState({}),events=[];
  state.setCameraGuides('thirds');
  state.subscribe(({kind,source})=>events.push([kind,source]));
  state.setCameraGuides('golden');
  state.setCameraGuides('golden');
  assert.equal(state.cameraGuideMode,'golden');
  assert.equal(state.cameraGuides,true);
  state.setCameraGuides(false);
  assert.equal(state.cameraGuideMode,'none');
  assert.equal(state.cameraGuides,false);
  assert.deepEqual(events,[['view','cameraGuides'],['view','cameraGuides']]);
});
test('history direction is scoped to a travel and cannot leak across project visits',async()=>{
  const current={id:'a',revision:1,paint:{}},seen=[];
  const state=createProjectState({draft(){},travel:async direction=>{
    assert.equal(state.historyDirection,direction);
    if(direction==='redo')throw Error('failed');
    state.publish({...current,revision:2});
    state.publish({...current,id:'b'});
    state.publish(current);
    return {...current,revision:3};
  }});
  state.publish(current);
  state.subscribe(()=>seen.push(state.historyDirection));
  await state.travel('undo');
  assert.deepEqual(seen,['undo',null,null]);
  assert.equal(state.historyDirection,null);
  assert.equal(state.document.revision,1);
  await assert.rejects(state.travel('redo'),/failed/);
  assert.equal(state.historyDirection,null);
});
test('workspace presets are layouts only and every area can switch independently',()=>{
  for(const name of ['modeling','material','drawing']){const tree=workspacePreset(name);validateLayout(tree);for(const a of leaves(tree)){const changed=changeEditor(tree,a.id,'console');assert.equal(leaves(changed).find(n=>n.id===a.id).editor,'console');assert.equal(leaves(tree).find(n=>n.id===a.id).editor,a.editor);}}
});
test('portable workspaces preserve editor placement and strip project-specific state',()=>{
  const model=split('x',area('viewport','main',{camera:{eye:[1,2,3]}}),area('scene','outline'),.64);
  const material=area('shader','nodes',{resource:{id:'project-material'}});
  const drawing=area('image','canvas',{documentId:'project-image'});
  const exported=workspaceLayoutFile({modeling:model,material,drawing});
  assert.equal(exported.layouts.modeling.ratio,.64);
  assert.deepEqual(leaves(exported.layouts.modeling).map(node=>node.editor),['viewport','scene']);
  assert.deepEqual(exported.layouts.drawing.states,{});
  assert.equal(model.first.states.viewport.camera.eye[0],1);
  assert.doesNotMatch(JSON.stringify(exported),/project-material|project-image|camera/);
  model.first.states.viewport.extension=model.first;
  assert.deepEqual(workspaceLayoutFile({modeling:model,material,drawing}),exported);
  delete model.first.states.viewport.extension;
  const recovered=parseWorkspaceLayoutFile(JSON.parse(JSON.stringify(exported)));
  assert.deepEqual(recovered,exported.layouts);
  assert.throws(()=>parseWorkspaceLayoutFile({...exported,version:2}),/受支持/);
  assert.throws(()=>parseWorkspaceLayoutFile({...exported,layouts:{...exported.layouts,drawing:null}}),/区域布局无效/);
  assert.throws(()=>parseWorkspaceLayoutFile({...exported,layouts:{...exported.layouts,modeling:{...model,ratio:1}}}),/分割比例/);
});
test('adopting layout files restores local state only for matching editor IDs and types',()=>{
  const current={modeling:area('viewport','main',{camera:{eye:[1,2,3]}}),
    material:area('shader','main',{zoom:.7}),drawing:area('image','main',{documentId:'local-draft'})};
  const external={modeling:area('viewport','main',{camera:{eye:[8,8,8]}}),
    material:area('properties','main',{pinned:true}),drawing:area('image','other',{documentId:'external-draft'})};
  const imported=parseWorkspaceLayoutFile(workspaceLayoutFile(external));
  const applied=adoptWorkspaceLayouts(imported,current);
  assert.deepEqual(applied.modeling.states,current.modeling.states);
  assert.deepEqual(applied.material.states,{});
  assert.deepEqual(applied.drawing.states,{});
  assert.deepEqual(imported.modeling.states,{});
});
test('split preserves editor views without aliasing; merge works across original tree branches',()=>{
  const a=area('viewport','a',{camera:{eye:[1,2,3]}}),tree=splitArea(a,'a','x',.5,'b');
  tree.second.states.viewport.camera.eye[0]=9;assert.equal(tree.first.states.viewport.camera.eye[0],1);
  let quadrants=split('x',split('y',area('shader','tl'),area('viewport','bl')),split('y',area('properties','tr'),area('layers','br')));
  assert.ok(joinable(quadrants,'tl').some(n=>n.id==='tr'));const original=JSON.stringify(quadrants),merged=joinAreas(quadrants,'tl','tr');
  assert.equal(leaves(merged).length,3);const top=areaRects(merged).find(r=>r.area.id==='tl');assert.equal(top.w,1);assert.equal(top.h,.5);assert.equal(JSON.stringify(quadrants),original);
  assert.throws(()=>joinAreas(quadrants,'tl','br'),/相邻/);
});
test('closing an area expands its sibling without losing nested layouts or editor state',()=>{
  const view=area('viewport','view'),layers=area('layers','layers',{scroll:20}),props=area('properties','props');
  const side=split('y',layers,props,.4),tree=split('x',view,side,.7);
  const expanded=closeArea(tree,'view');
  assert.deepEqual(expanded,side);
  assert.equal(expanded.first,layers);
  assert.equal(expanded.second,props);
  const reduced=closeArea(tree,'props');
  assert.equal(reduced.ratio,.7);
  assert.equal(reduced.second,layers);
  assert.equal(closeArea(reduced,'layers'),view);
  assert.equal(leaves(tree).length,3);
  assert.throws(()=>closeArea(view,'view'),/至少保留一个区域/);
  assert.throws(()=>closeArea(tree,'missing'),/编辑器区域/);
});
test('area swaps keep editor identity and state while moving into existing rectangles',()=>{
  const view=area('viewport','view',{camera:{eye:[1,2,3]}}),nodes=area('shader','nodes',{zoom:.63});
  const tree=split('x',view,split('y',nodes,area('scene','outline'),.4),.65);
  assert.deepEqual(joinable(tree,'view'),[]);
  assert.deepEqual(adjacentAreas(tree,'view'),[{id:'nodes',direction:'right'},{id:'outline',direction:'right'}]);
  const swapped=validateLayout(swapAreas(tree,'view','nodes'));
  assert.equal(swapped.first,nodes);assert.equal(swapped.second.first,view);
  assert.equal(swapped.id,tree.id);assert.equal(swapped.ratio,tree.ratio);assert.equal(swapped.second.ratio,tree.second.ratio);
  assert.deepEqual(swapAreas(swapped,'view','nodes'),tree);
  assert.throws(()=>swapAreas(tree,'view','missing'),/编辑器区域/);
});
test('workspace geometry preserves editor identities and measures scaled rectangles',()=>{
  const camera={eye:[1,2,3]},left=area('viewport','left',{camera}),right=area('shader','right');
  const tree={...split('x',left,right,.25,'root'),extension:{value:1}};
  assert.deepEqual(areaRects(tree,{x:20,y:30,w:400,h:200}),[
    {area:left,x:20,y:30,w:100,h:200},{area:right,x:120,y:30,w:300,h:200}
  ]);
  const subdivided=splitArea(tree,'right','y',.5,'lower');
  assert.equal(subdivided.extension,tree.extension);
  assert.equal(subdivided.second.first,right);
  assert.throws(()=>splitArea(tree,'right','y',.5,'root'),/编号无效/);
  assert.deepEqual(adjacentAreas(subdivided,'left'),[{id:'right',direction:'right'},{id:'lower',direction:'right'}]);
  assert.deepEqual(joinable(subdivided,'left'),[]);
  assert.throws(()=>joinAreas(subdivided,'left','right'),/完整边/);
  assert.equal(joinAreas(tree,'left','right'),left);
  assert.equal(swapAreas(tree,'left','left'),tree);
});
test('workspace gestures preserve axis thresholds, snapping and narrow-pane limits',()=>{
  const frame={left:50,top:80,width:400,height:200},start={x:449,y:279};
  assert.equal(dragWorkspaceCorner(start,445,275,frame),null);
  assert.deepEqual(dragWorkspaceCorner(start,250,278,frame),{axis:'x',ratio:.5});
  assert.deepEqual(dragWorkspaceCorner(start,448,180,frame),{axis:'y',ratio:.5});
  assert.deepEqual(dragWorkspaceCorner(start,15,250,frame),{axis:'x',ratio:.1});
  assert.equal(dragWorkspaceDivider(.4,126,1000,true),.55);
  assert.equal(dragWorkspaceDivider(.4,126,1000,false),.526);
  assert.equal(dragWorkspaceDivider(.3,0,200,true),.3);
  assert.equal(dragWorkspaceDivider(.5,-100,200,false),.42);
  assert.equal(stepWorkspaceDivider(.5,1000,1,true),.505);
  assert.equal(stepWorkspaceDivider(.5,1000,-1,false),.475);
  assert.equal(stepWorkspaceDivider(.7,200,0,false),.5);
  assert.equal(workspaceDividerBorder(599.5,600,150,150,450),true);
  assert.equal(workspaceDividerBorder(599,600,150,150,450),false);
  assert.equal(workspaceDividerBorder(599.5,600,149,150,450),false);
});
test('menu navigation wraps command lists and stops at select edges',()=>{
  assert.equal(menuFocusIndex(5,0,'ArrowUp',true),4);
  assert.equal(menuFocusIndex(5,4,'ArrowDown',true),0);
  assert.equal(menuFocusIndex(5,0,'ArrowUp'),0);
  assert.equal(menuFocusIndex(5,4,'ArrowDown'),4);
  assert.equal(menuFocusIndex(3,-1,'ArrowUp',true),2);
  assert.equal(menuFocusIndex(5,2,'Home'),0);
  assert.equal(menuFocusIndex(5,2,'End'),4);
  assert.equal(menuFocusIndex(3,2,'ArrowRight'),2);
  assert.equal(menuFocusIndex(0,-1,'ArrowDown'),-1);
  assert.equal(menuFocusIndex(5,2,'Enter'),-1);
  assert.equal(menuColumnRow(2,4),1);
  assert.equal(menuColumnRow(0,4),-1);
});
test('floating menus preserve viewport margins and selected row visibility',()=>{
  assert.equal(fitMenuAxis(470,500,150),344);
  assert.equal(fitMenuAxis(20,100,150),6);
  assert.equal(chromeMenuTop(40,70,90,500),74);
  assert.equal(chromeMenuTop(400,430,120,500),276);
  assert.equal(selectMenuWidth(90,140,240,6),128);
  const anchor={left:405,top:410,right:495,bottom:450};
  assert.deepEqual(selectMenuPosition(anchor,200,225,0,500,500,6,true),{left:294,top:177,maxHeight:260});
  assert.deepEqual(selectMenuPosition({...anchor,top:20,bottom:60},200,225,100,500,500,6,false),{left:294,top:66,maxHeight:100});
  assert.equal(menuScrollOffset(40,65,20,100,35),30);
  assert.equal(menuScrollOffset(40,130,20,100,35),55);
  assert.equal(menuScrollOffset(40,90,20,100,35),40);
});
test('batch search keeps Unicode matching, item identity and order',()=>{
  const samples=['\uFEFF Ｆｏｏ　板','Cafe\u0301\tMÁT','ΟΣ ΟΣΑ','A\u0085B','\u00A0','ﾊﾝｶｸ １２３'];
  for(const sample of samples){
    const expected=sample.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    assert.deepEqual(searchTerms(sample),expected,sample);
  }
  const items=[
    {id:'3',text:'ＧＬＢ 机翼 CAFE\u0301'},
    {id:'1',text:'glb 机身 Café'},
    {id:'4',text:'Cafe\u0301 右翼 glb'},
  ];
  const terms=searchTerms('ＷＩＮＧ');
  assert.deepEqual(filterSearch(items,terms,item=>item.text),[]);
  const matches=filterSearch(items,searchTerms(' café ＧＬＢ 翼 '),item=>item.text);
  assert.deepEqual(matches,[items[0],items[2]]);
  assert.equal(matches[0],items[0]);
  assert.equal(filterSearch(items,[],item=>item.text),items);
  assert.equal(matchesSearch('机翼 材质标签',searchTerms('材质 机翼')),true);
  assert.equal(matchesSearch('机翼',searchTerms('机翼 法线')),false);
  const legacy=['标签 a\ud800','标签 a\ufffd','颜色 😀'];
  assert.deepEqual(filterSearch(legacy,searchTerms('A\ud800'),item=>item),[legacy[0]]);
  assert.deepEqual(filterSearch(legacy,searchTerms('\ud83d'),item=>item),[legacy[2]]);
});
test('corrupt saved trees and excessive splits are rejected',()=>{
  assert.throws(()=>validateLayout(split('z',area('viewport','a'),area('shader','b'))));assert.throws(()=>validateLayout(split('x',area('viewport','a'),area('shader','a'))));
  assert.throws(()=>validateLayout(area('unknown','a')));assert.throws(()=>validateLayout(split('x',area('viewport','a'),area('shader','b'),NaN)));
});
test('shared project keeps monotonic revisions, guarded commands and disposable subscriptions',async()=>{
  let writes=0,changes=0;const state=createProjectState({write:async(ops,o)=>{writes++;return {id:o.id,revision:o.revision+1,paint:{}};},travel:async()=>({id:'a',revision:4,paint:{}}),draft(){},selectLayer(){},selectResource(){}}),off=state.subscribe(()=>changes++);
  state.publish({id:'a',revision:2,paint:{}});state.publish({id:'a',revision:1,paint:{}});assert.equal(state.document.revision,2);
  await assert.rejects(state.commands([{}],{id:'a',revision:1}),/修订/);assert.equal(writes,0);
  await state.commands([{}]);assert.equal(state.document.revision,3);state.selectLayer('layer');state.selectResource({library:'materials',id:'mat'});assert.equal(state.layerId,'layer');assert.equal(state.resource.id,'mat');
  off();const before=changes;state.publish({id:'a',revision:4,paint:{}});assert.equal(changes,before);assert.equal(state.listenerCount(),0);
});
test('explicit resource reselection emits once while ordinary synchronization remains quiet',()=>{
  const state=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}}),events=[];
  state.subscribe(event=>{if(event.kind==='resource')events.push(event.kind);});state.publish({id:'a',revision:0,paint:{}});
  const brush={library:'brushes',id:'fine'};state.selectedResource(brush);state.selectedResource({id:'fine',library:'brushes'});assert.equal(events.length,1);
  state.selectedResource({...brush},undefined,{force:true});assert.equal(events.length,2);assert.deepEqual(state.resource,brush);
});
test('explicitly reselecting a material or image target notifies contextual editors',()=>{
  const state=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}}),events=[];
  state.subscribe(event=>{if(['selection','imageSelection'].includes(event.kind))events.push(event);});
  state.selectedLayer('layer');state.selectedLayer('layer');state.selectedLayer('layer',undefined,{force:true});
  const image={documentId:'image',layerId:'pixel',target:'mask'};
  state.selectImage(image);state.selectImage({target:'mask',layerId:'pixel',documentId:'image'});state.selectImage({...image},undefined,{force:true});
  assert.deepEqual(events.map(event=>[event.kind,event.force]),[['selection',false],['selection',true],['imageSelection',false],['imageSelection',true]]);
});
test('node previews are scoped to their editor and revision without clearing newer drawing drafts',()=>{
  const previews=[],state=createProjectState({write(){},travel(){},draft:op=>previews.push(op),selectLayer(){},selectResource(){}});
  state.publish({id:'p',revision:1,paint:{materials:{mat:{}}}});const origin={id:'p',revision:1,target:{library:'materials',id:'mat'}},first={op:'library',library:'materials',id:'mat',action:'update',patch:{graph:{value:1}}},second={...first,patch:{graph:{value:2}}};
  assert.equal(state.setNodeDraft('left',origin,first),true);assert.equal(state.setNodeDraft('right',origin,second),true);assert.equal(state.setNodeDraft('left',origin,null),false);state.draft(null);assert.deepEqual(previews.at(-1),second);
  state.draft({op:'stroke',id:'layer'});assert.equal(state.setNodeDraft('right',origin,null),false);assert.equal(previews.at(-1).op,'stroke');
  assert.equal(state.setNodeDraft('left',origin,first),true);assert.equal(state.acceptExternalDraft(null),false);assert.equal(state.acceptExternalDraft({op:'base'}),true);assert.equal(state.setNodeDraft('left',origin,null),false);
  assert.equal(state.setNodeDraft('left',origin,first),true);state.publish({id:'p',revision:2,paint:{materials:{mat:{}}}});assert.equal(previews.at(-1),null);assert.equal(state.setNodeDraft('left',origin,first),false);
  const output={id:'p',revision:2};assert.equal(state.setNodeDraft('left',output,{op:'shader',graph:{}}),true);state.publish({id:'other',revision:0,paint:{materials:{}}});assert.equal(previews.at(-1),null);
});
test('editor registry creates independent instances and disposes each exactly once',()=>{
  const registry=createEditorRegistry();let disposed=0;registry.register('x',ctx=>({value:ctx.value,dispose:()=>disposed++}));const a=registry.create('x',{value:1}),b=registry.create('x',{value:2});assert.equal(registry.size,2);assert.notEqual(a,b);a.dispose();a.dispose();assert.equal(disposed,1);registry.dispose();assert.equal(disposed,2);assert.equal(registry.size,0);assert.throws(()=>registry.create('missing',{}));
});

test('queued edits reject stale origins and queued undo never travels into another project',async()=>{
  let release;const gate=new Promise(resolve=>release=resolve),writes=[];const state=createProjectState({write:async(ops,o)=>{writes.push(o);await gate;return {id:o.id,revision:o.revision+1,paint:{}};},travel:async(_,o)=>({id:o.id,revision:o.revision+1,paint:{}}),draft(){},selectLayer(){},selectResource(){}});
  state.publish({id:'a',revision:0,paint:{}});const first=state.commands([{}]),second=state.commands([{}]),undo=state.travel('undo');const rejected=assert.rejects(second,/修订/);release();await first;await rejected;await undo;assert.equal(writes.length,1);assert.equal(state.document.revision,2);
  const queued=state.travel('undo');state.publish({id:'b',revision:0,paint:{}});await assert.rejects(queued,/切换/);assert.equal(state.document.id,'b');assert.equal(state.document.revision,0);
});

test('dependent edits precede Undo and stop on failure, intervening changes or a new visit',async()=>{
  for(const scenario of ['undo','network','intervening','reopen']){
    const gate=Promise.withResolvers(),started=Promise.withResolvers(),events=[];
    const doc=revision=>({id:'a',revision,paint:{}});
    const state=createProjectState({draft(){},write:async(_ops,origin)=>{
      events.push(['save',origin.revision]);
      if(origin.revision===4){
        started.resolve();await gate.promise;
        if(scenario==='network')throw Error('connection failed');
      }
      return doc(origin.revision+1);
    },travel:async(direction,origin)=>{events.push([direction,origin.revision]);return doc(origin.revision+1);}});
    state.publish(doc(4));
    const first=state.commands([{op:'animation'}]);
    await started.promise;
    const second=state.commands([{op:'animationPatch'}],state.origin(),{after:first});
    if(scenario==='undo'){
      const undo=state.travel('undo');
      gate.resolve();
      await Promise.all([first,second,undo]);
      assert.deepEqual(events,[['save',4],['save',5],['undo',6]]);
    }else{
      if(scenario==='intervening')state.publish(doc(6));
      if(scenario==='reopen'){state.publish({...doc(0),id:'b'});state.publish(doc(5));}
      const result=Promise.allSettled([first,second]);
      gate.resolve();
      const [one,two]=await result;
      if(scenario==='network')assert.equal(one.status,'rejected');
      assert.equal(two.status,'rejected',scenario);
      assert.deepEqual(events,[['save',4]],scenario);
    }
  }
});

test('an image panel edit waits for stroke receipts and rejects unrelated revisions',async()=>{
  for(const [receipts,expected] of [[[5,6],true],[[6],false]]){
    const gate=Promise.withResolvers(),writes=[];
    const state=createProjectState({draft(){},pendingImageStrokes:()=>({ids:receipts.map(String),saved:gate.promise}),
      write:async(_ops,origin)=>{writes.push(origin.revision);return {id:'a',revision:origin.revision+1,paint:{}};}});
    state.publish({id:'a',revision:4,paint:{}});
    const edit=state.commands([{op:'image',action:'updateLayer'}]);
    assert.deepEqual(writes,[]);
    state.publish({id:'a',revision:6,paint:{},strokeSaveReceipts:[5,6].map(revision=>({id:String(revision),revision}))});
    gate.resolve(true);
    if(expected){await edit;assert.deepEqual(writes,[6]);}
    else {await assert.rejects(edit,/修订/);assert.deepEqual(writes,[]);}
  }
});

test('reopening the same project supersedes pending writes and history requests',async()=>{
  const response=Promise.withResolvers(),started=Promise.withResolvers();
  let writes=0,travels=0;
  const shared=createProjectState({write(){writes++;started.resolve();return response.promise;},
    travel(){travels++;},draft(){},selectLayer(){},selectResource(){}});
  const a={id:'a',revision:3,paint:{}},b={id:'b',revision:0,paint:{}};
  shared.publish(a);
  const writing=shared.commands([{}]);
  await started.promise;
  const oldOrigin=shared.origin();
  const queued=assert.rejects(shared.commands([{}],oldOrigin),/修订/);
  const undo=assert.rejects(shared.travel('undo'),/切换/);
  shared.publish(b);
  const reopened={...a};
  shared.publish(reopened);
  shared.publishFrame({request:{...oldOrigin,revision:'3'}});
  assert.equal(shared.frame,null);
  response.resolve({...a,revision:4});
  await Promise.all([writing,queued,undo]);
  assert.equal(shared.document,reopened);
  assert.deepEqual([writes,travels],[1,0]);
  assert.equal(shared.frame,null);
});

test('shared project ignores receipts outside its identity and displays only current frames',async()=>{
  const current={id:'a',revision:3,paint:{}},foreign={id:'b',revision:9,paint:{}};
  const shared=createProjectState({write:async()=>foreign,travel:async()=>({...current,revision:2}),
    draft(){},selectLayer(){},selectResource(){}});
  shared.publish(current);
  assert.equal(await shared.commands([{}]),foreign);
  await shared.travel('undo');
  assert.equal(shared.document,current);
  const matching={request:{id:'a',revision:3}};
  shared.publishFrame(matching);
  shared.publishFrame({request:{id:'a',revision:2}});
  shared.publishFrame({request:{id:'b',revision:3}});
  assert.equal(shared.frame,matching);
});


test('material and image panels have fixed editor identities and safe one-time layout migration',()=>{
  const drawing=workspacePreset('drawing'),material=workspacePreset('material');
  assert.equal(leaves(drawing).find(a=>a.id==='side-top').editor,'imageLayers');
  assert.equal(leaves(drawing).find(a=>a.id==='side-bottom').editor,'imageProperties');
  assert.equal(leaves(material).find(a=>a.id==='side-top').editor,'layers');
  assert.equal(leaves(material).find(a=>a.id==='side-bottom').editor,'properties');
  const legacy=split('y',area('layers','top',{domainScope:'auto',scroll:17}),area('properties','bottom',{domainScope:'material',sections:{material:true}}),.27,'custom');
  const saved=structuredClone(legacy),upgraded=migrateLayerEditors(legacy,'drawing');
  assert.equal(upgraded.first.editor,'imageLayers');assert.equal(upgraded.second.editor,'properties');assert.equal(upgraded.ratio,.27);
  assert.equal(upgraded.first.states.imageLayers.scroll,17);assert.equal(upgraded.first.states.layers.domainScope,undefined);assert.deepEqual(legacy,saved);
  assert.equal(migrateLayerEditors(area('layers','pinned',{domainScope:'image'}),'material').editor,'imageLayers');
  legacy.first.states.imageLayers={scroll:42};
  assert.deepEqual(migrateLayerEditors(legacy,'drawing').first.states.imageLayers,{scroll:42});
  const state=createProjectState({write(){},travel(){},draft(){},selectLayer(){},selectResource(){}});
  state.publish({id:'project',revision:0,paint:{}});state.selectLayer('material-layer');state.selectImage({documentId:'document',layerId:'pixel-layer',target:'mask'});
  state.setEditorDomain('material');state.setEditorDomain('image');assert.equal(state.layerId,'material-layer');assert.equal(state.imageContext.layerId,'pixel-layer');assert.equal(state.document.revision,0);
});
test('viewports restore a camera only for its project and keep recent views across layout reloads',()=>{
  const camera={projection:'perspective',eye:[5,3,6],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:3};
  const oldView={camera,cameraFrame:true,projectCameraView:true,cyclesPaused:true};
  const views=createViewportProjectViews(oldView,'legacy-project');
  assert.deepEqual(views.read('legacy-project'),{camera,cameraFrame:true,projectCameraView:true,renderPaused:true});
  assert.equal(views.read('new-project'),undefined);
  const second={...camera,projection:'orthographic',eye:[0,5,0]};
  const surface={binding:'model-B',objectId:7,name:'外盖'};
  views.remember('new-project',{camera:second,renderPaused:true,surface});
  assert.deepEqual(views.read('new-project'),{camera:second,renderPaused:true,surface});
  const reopened=createViewportProjectViews({projectViews:views.snapshot()},'legacy-project');
  assert.deepEqual(reopened.read('legacy-project'),views.read('legacy-project'));
  assert.deepEqual(reopened.read('new-project').surface,surface);
  for(let i=0;i<9;i++)reopened.remember('project-'+i,{camera});
  assert.equal(Object.keys(reopened.snapshot()).length,8);
  assert.equal(reopened.read('legacy-project'),undefined);
  reopened.remember('project-1',{camera,returnCamera:{...camera,projection:'\ud800'},surface:{...surface,name:'盖\ud800'}});
  reopened.remember('broken',{camera:{...camera,eye:[1,null,3]}});
  reopened.remember('bad\ud800',{camera});
  reopened.remember('project-9',{camera});
  assert.equal(reopened.read('project-2'),undefined);
  assert.deepEqual(reopened.read('project-1'),{camera,surface:{...surface,name:'盖\ud800'}});
  assert.equal(reopened.read('broken'),undefined);
  assert.equal(reopened.read('bad\ud800'),undefined);
});
