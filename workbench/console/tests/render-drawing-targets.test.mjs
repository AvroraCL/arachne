import assert from 'node:assert/strict';
import test from 'node:test';
import {canReplaceFrame,frameActions} from '../public/render-drawing-targets.mjs';

const base={id:'base',kind:'image',name:'底图',asset:'png'};
const image={name:'渲染图',width:512,height:512,layers:[base]};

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
