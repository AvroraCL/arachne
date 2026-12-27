import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {advanceSharedUVEndpoint,bindUVLayout,rememberUVMapSources} from '../model-registration.mjs';

test('only an exact UV round trip can remove its transfer boundary',()=>{
  const material='Shell',layer={id:'ink',strokes:[]};
  const doc={source:{material},paint:{layers:[layer]}};
  const pack=(value,level)=>deflateSync(Buffer.alloc(24,value),{level}).toString('base64');
  const base=pack(0,0),moved=pack(1,0);
  const slot={tileMaterial:material,tile:1001},other={material:'B'};
  const move=(from,to)=>bindUVLayout(doc,{material,from,to});
  move(base,pack(0,9));
  assert.equal(doc.paint.uvTransfers,undefined);
  move(base,moved);
  doc.paint.uvTransfers.push(slot,other);
  move(pack(1,9),pack(0,9));
  assert.deepEqual(doc.paint.uvTransfers,[slot,other]);

  move(base,moved);
  layer.strokes.push({});
  move(pack(1,9),pack(0,9));
  assert.equal(doc.paint.uvTransfers.length,4);
  // A corrupt record with a matching trailer cannot prove a correspondence.
  const corrupt=Buffer.from(base,'base64');
  corrupt[0]=0;
  move(corrupt.toString('base64'),moved);
  assert.equal(doc.paint.uvTransfers.length,5);
});

test('adding or rebinding one map keeps a UV boundary and snapshots only its active source',()=>{
  const material='Shell',layer={id:'ink',kind:'fill',maps:{color:'old',metallic:null}};
  const doc={source:{material},paint:{layers:[layer]}};
  bindUVLayout(doc,{material,from:'initial',to:'intermediate'});
  layer.maps.metallic='foil';
  layer.documentMaps={color:'board'};
  bindUVLayout(doc,{material,from:'intermediate',to:'initial'});
  assert.deepEqual(doc.paint.uvTransfers.map(r=>r.layers[0].map_sources),
    [{color:'old'},{color:'@board',metallic:'foil'}]);
});

test('legacy map origin capture is scoped to the last full layer binding',()=>{
  const layer={kind:'fill',id:'ink',maps:{color:'base'}};
  const record=(material,fields={})=>({material,layers:[{id:'ink',...fields}]});
  const history=[record('A'),record('A'),record('B'),record('A',{mask_only:true})];
  const doc={source:{material:'B'},paint:{uvTransfers:history}};
  rememberUVMapSources(doc,layer,'A');
  layer.maps.color='next';
  rememberUVMapSources(doc,layer,'A');
  assert.deepEqual(history.map(c=>c.layers[0].map_sources),[undefined,{color:'base'},undefined,undefined]);
});

test('legacy layout edits continue without an extra resample unless a channel changed',()=>{
  const layer={kind:'fill',id:'ink',maps:{metallic:'original'}};
  const make=()=>{
    const doc={source:{material:'A'},paint:{layers:[layer]}};
    bindUVLayout(doc,{material:'A',from:'a',to:'b'});
    delete doc.paint.uvTransfers[0].layers[0].map_sources;
    return doc;
  };
  const restored=make();
  bindUVLayout(restored,{material:'A',from:'b',to:'a'});
  assert.equal(restored.paint.uvTransfers,undefined);
  const continued=make();
  bindUVLayout(continued,{material:'A',from:'b',to:'c'});
  assert.equal(continued.paint.uvTransfers.length,1);
  assert.deepEqual(continued.paint.uvTransfers[0].layers[0].map_sources,{metallic:'original'});
  const changed=make();
  rememberUVMapSources(changed,layer);
  layer.maps.roughness='fresh';
  bindUVLayout(changed,{material:'A',from:'b',to:'a'});
  assert.equal(changed.paint.uvTransfers.length,2);
});


test('verified secondary edits advance matching primary endpoints only, across no brush boundary',()=>{
  const material='Shell',layer={id:'ink',strokes:[]};
  const slot={tile:1012,tileMaterial:material,checksum:'saved'};
  const doc={source:{material},paint:{layers:[layer],uvTransfers:[slot]}};
  const apply=(from,to)=>bindUVLayout(doc,{material,from,to});
  const shift=(from,to)=>advanceSharedUVEndpoint(doc,material,{from,to});
  shift('origin','A');
  assert.deepEqual(doc.paint.uvTransfers,[slot]);
  apply('A','B');shift('other','C');
  assert.equal(doc.paint.uvTransfers[1].to,'B');
  shift('B','C');apply('C','D');
  assert.deepEqual(doc.paint.uvTransfers.map(t=>t.to),[undefined,'D']);
  layer.strokes.push({});
  shift('D','E');apply('E','F');
  assert.deepEqual(doc.paint.uvTransfers.map(t=>t.to),[undefined,'E','F']);
  assert.deepEqual(slot,{tile:1012,tileMaterial:material,checksum:'saved'});
});
