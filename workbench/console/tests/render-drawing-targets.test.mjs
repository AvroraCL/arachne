import assert from 'node:assert/strict';
import test from 'node:test';
import {canReplaceFrame,frameActions,followsSingleFrame,passActions,selectedPasses,renderPick,renderTints,linkedPassPlan} from '../public/render-drawing-targets.mjs';

test('only full single frames may refresh linked boards',()=>{
  const doc={paint:{renderRegion:{enabled:false}}},job={type:'paint-render'};
  assert.ok(followsSingleFrame(doc,job));
  for(const patch of [{type:'paint-export'},{renderBookmark:{id:'slot'}},{retryOf:'old'},{paintSettings:{viewLayer:'甲板'}}])
    assert.ok(!followsSingleFrame(doc,{...job,...patch}));
  doc.paint.renderRegion.enabled=true;
  assert.ok(!followsSingleFrame(doc,job));
});

const base={id:'base',kind:'image',name:'底图',asset:'png'};
const image={name:'渲染图',width:512,height:512,layers:[base]};

test('incompatible ratios prevent replacement but still allow placing a new layer',()=>{
  const doc={paint:{assets:{png:{width:768,height:512}},imageDocuments:{first:image}}};
  const [target]=frameActions(doc,()=>{},[1280,720]);
  assert.equal(target.children.at(-1).enabled,false);
  assert.match(target.children.at(-1).title,/宽高比/);
  assert.equal(frameActions(doc,()=>{},[384,256])[0].children.at(-1).enabled,true);
});

test('a rendered frame cannot flatten editable sources, pixel strokes or data channels',()=>{
  assert.ok(canReplaceFrame(base));
  for(const fields of [{embedded:{documentId:'a'}},{text:{}},{writeChannel:'a'},{kind:'pixel'},{asset:null}]){
    assert.ok(!canReplaceFrame({...base,...fields}));
  }
});

test('render destinations distinguish duplicate names and protect locked groups',()=>{
  const nested={...image,layers:[{...base,parentId:'group'}, {id:'group',kind:'group',locked:true},
    {...base,id:'top'},{...base,text:{}}]};
  const inputs=[];
  const [a,b]=frameActions({paint:{imageDocuments:{first:image,second:nested}}},args=>inputs.push(args));
  assert.notEqual(a.label,b.label);
  const [add,,top,locked]=b.children;
  assert.equal(b.children.length,4);
  assert.notEqual(top.label,locked.label);
  assert.equal(locked.enabled,false);
  assert.equal(top.enabled,true);
  add.run();top.run();
  assert.deepEqual(inputs,[{documentId:'second'},{documentId:'second',layerId:'top'}]);
});

test('offer only native EXR planes and never replace a single layer with a stack',()=>{
  const multi={type:'paint-render',outputUrl:'render.exr',paintSettings:{multilayer:true}};
  const doc={paint:{imageDocuments:{board:image}}},sent=[];
  for(const job of [{...multi,extensionRenderer:'x'},{...multi,outputUrl:null,passesUrl:'old.exr'},{...multi,paintSettings:{}}]){
    assert.deepEqual(passActions(job,doc,()=>{}),[]);
    assert.throws(()=>selectedPasses(job,['depth']),/多层 EXR/);
    assert.deepEqual(selectedPasses(job),['beauty']);
  }
  for(const bad of [['normal','normal'],['all','normal'],['diffuse'],['__proto__'],[],null,'depth'])
    assert.throws(()=>selectedPasses(multi,bad));
  assert.deepEqual(selectedPasses(multi,['all']),['beauty','normal','depth','shadow','object','material']);
  const [{children:[all,,normal]}]=passActions(multi,doc,item=>sent.push(item));
  all.children[1].run();
  const existing=all.children.at(-1).children;
  assert.equal(existing.length,2);
  existing[1].run();
  normal.children.at(-1).children.at(-1).run();
  assert.deepEqual(sent,[{passes:['all'],link:true},{passes:['all'],documentId:'board',link:true},
    {passes:['normal'],documentId:'board',layerId:'base'}]);
});

test('ID colors are independent of pass copies and locked to unambiguous request types',()=>{
  const multi={type:'paint-render',outputUrl:'render.exr',paintSettings:{multilayer:true}};
  const pick={kind:'object',id:7};
  assert.deepEqual(renderPick(multi,{pick,color:'#AABBCC'}),pick);
  assert.throws(()=>renderPick(multi,{pick},{colorSpace:'linear'}),/颜色画板/);
  for(const bad of [{...pick,id:0},{...pick,name:'a'},{kind:'color',id:7},null,{},'7'])
    assert.throws(()=>renderPick(multi,{pick:bad}));
  for(const bad of [{color:123},{pick,color:'#fff'},{pick,layerId:'base'},{pick,passes:['beauty']}])
    assert.throws(()=>renderPick(multi,bad));
});

test('combine duplicate picks from linked boards into one stream per name and channel',()=>{
  const pick={kind:'object',name:'plate'};
  const targets=[{}, {pick}, {pass:'normal'}, {pick:{kind:'material',name:'plate'}}, {pick}]
    .map(renderLink=>({layer:{renderLink}}));
  assert.deepEqual(linkedPassPlan(targets),{passes:['beauty','normal'],picks:[pick,{kind:'material',name:'plate'}]});
  assert.deepEqual(targets.map(item=>item.pass),['beauty','pick-0','normal','pick-1','pick-0']);
});

test('batch tints keep channels and colors separate and reject duplicates or overflow before decoding',()=>{
  const job={type:'paint-render',outputUrl:'render.exr',paintSettings:{multilayer:true}};
  const picks=[{kind:'object',id:1},{kind:'material',id:1}],colors=['#010203','#aaaaaa'];
  const parse=request=>renderTints(job,request,image,3);
  assert.deepEqual(parse({passes:['beauty']}),[]);
  assert.deepEqual(parse({pick:picks[0]}),[{pick:picks[0],color:'#ff7a26'}]);
  assert.deepEqual(parse({picks,colors}),picks.map((pick,i)=>({pick,color:colors[i]})));
  assert.deepEqual(parse({picks,color:colors[0]}),picks.map(pick=>({pick,color:colors[0]})));
  for(const bad of [{picks:[]},{picks,colors:[]},{picks,colors:[colors[0]]},{picks,pick:picks[0]},
    {picks,colors,color:'#abcdef'},{picks,passes:['depth']},{picks,layerId:'old'},{picks,colors:[null,'#010203']},
    {picks:[picks[0],picks[0]]},{picks:null},{picks:[null]},{colors}]){
    assert.throws(()=>parse(bad));
  }
  assert.throws(()=>renderTints(job,{picks},image,2),/上限/);
  const many=Array.from({length:65},(_,i)=>({kind:'object',id:i+1}));
  assert.equal(renderTints(job,{picks:many.slice(0,64)},null,65).length,64);
  assert.throws(()=>renderTints(job,{picks:many},null,120),/64/);
});
