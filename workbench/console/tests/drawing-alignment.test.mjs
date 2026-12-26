import assert from 'node:assert/strict';
import {test} from 'node:test';
import {alignImageBounds,rootLayoutBounds} from '../public/image-layout.mjs';
import {alignmentActions} from '../public/image-alignment.mjs';

const items=[
  {id:'wide',bounds:[.0625,.125,.3125,.25]},
  {id:'mid',bounds:[.125,.25,.25,.375]},
  {id:'end',bounds:[.5,.5,.625,.75]}
];
const movement=edits=>edits.map(({layerIds,offset})=>[layerIds,...offset]);
test('Rust treats a board or marquee as a frame for the whole selection including off-canvas roots',()=>{
  const board={kind:'board',bounds:[.25,.375,.75,.625]};
  assert.deepEqual(movement(alignImageBounds(items,'center',board)),[[['wide','mid','end'],.15625,.0625]]);
  assert.deepEqual(movement(alignImageBounds([items[0]],'endX',board)),[[['wide'],.4375,0]]);
  const region={kind:'selection',bounds:[.125,.125,.5,.5]};
  assert.deepEqual(movement(alignImageBounds(items,'startX',region)),[[['wide','mid','end'],.0625,0]]);
  assert.deepEqual(alignImageBounds(items,'startY',region),[]);
  assert.throws(()=>alignImageBounds(items,'endX',{kind:'selection',bounds:[0,0,0,.1]}),/对齐范围/);
  assert.throws(()=>alignImageBounds(items,'spaceX',region),/所选图层/);
});
test('active root stays fixed while peers align independently; missing reference cannot fall back silently',()=>{
  const active={kind:'active',id:'mid'};
  assert.deepEqual(movement(alignImageBounds(items,'center',active)),[[['wide'],0,.125],[['end'],-.375,-.3125]]);
  assert.throws(()=>alignImageBounds(items,'center',{kind:'active',id:'missing'}),/活动图层/);
});
test('distribution by centers handles coincident starts in stable order, distinct from equal gaps',()=>{
  assert.deepEqual(movement(alignImageBounds(items,'centersX')),[[['mid'],.1875,0]]);
  assert.deepEqual(movement(alignImageBounds(items,'centersY')),[[['mid'],0,.09375]]);
  assert.notDeepEqual(alignImageBounds(items,'centersX'),alignImageBounds(items,'spaceX'));
  assert.deepEqual(alignImageBounds(items.slice(1),'centersY'),[]);
});
test('menu uses document frame, same plan for preview and commit, no fabricated marquee or key layer',()=>{
  const image={width:2048,height:1024,frame:[512,1024,2048,1024],layers:items};
  const results=[];
  const opts={image,items:[items[0]],preview:v=>results.push(v),apply:v=>results.push(v)};
  const single=alignmentActions(opts);
  assert.ok(!single.some(i=>i?.children));
  const centered=single.find(i=>i.label==='水平垂直居中');
  centered.onFocusPreview();centered.run();
  assert.deepEqual(results[0],results[1]);
  assert.deepEqual(movement(results[1]),[[['wide'],.1875,.1875]]);
  const multiple=alignmentActions({...opts,items,activeId:'child'});
  assert.equal(multiple.find(i=>i?.label==='对齐活动图层').enabled,false);
  const group={id:'group',kind:'group'};
  assert.deepEqual(rootLayoutBounds([group,...items.map(o=>({...o,parentId:'group',kind:'shape'}))],
    group,layer=>layer.bounds),[.0625,.125,.625,.75]);
});
