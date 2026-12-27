import test from 'node:test';
import assert from 'node:assert/strict';
import {commitTileEdits,tileUploads} from '../tile-edits.mjs';
import {applyProjectRender,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {resizeTile,tileSize,patchTiles} from '../public/texture-layout.mjs';

const files=Array.from({length:8},(_,i)=>({id:String(i).repeat(64)}));
const add={number:1002,channel:'color',mode:'paint',source:0,overlay:1,output:2};
const commit=(layout,...edits)=>commitTileEdits(layout,edits,files,()=>({width:512,height:512}));
const layout=resizeTile({size:4096,tiles:[]},1002,512);
test('only a dedicated new stroke image can request transparent padding at the actual tile size',()=>{
  const small={...add,origin:[511,10]};
  const plan=tileUploads(layout,[small],files);
  assert.deepEqual(plan[1],{...files[1],patch:[512,511,10]});
  assert.deepEqual(files[1],{id:'1'.repeat(64)});
  assert.deepEqual(commit(layout,small),commit(layout,add));
  assert.deepEqual(tileUploads(layout,[add],files),files);
  for(const invalid of [{origin:[512,0]},{origin:[1,0,4]},{origin:[1.1,2]},{origin:[-1,0]},
    {origin:null},{overlay:0},{overlay:2},{overlay:8},{index:0},{number:1000}]){
    assert.throws(()=>tileUploads(layout,[{...small,...invalid}],files),/区域无效/);
  }
  for(const other of [{source:1},{mask:1},{output:1},{overlay:1},{overlay:1,origin:[0,0]}]){
    assert.throws(()=>tileUploads(layout,[{...add,number:1003,overlay:3,...other},small],files),/区域无效/);
  }
  const wide={size:8192,tiles:[]};
  const batch=[1,3,5].map(overlay=>({...small,overlay,output:overlay+1,number:1001+overlay}));
  assert.throws(()=>tileUploads(wide,batch,files),/区域过多/);
  assert.equal(tileUploads(wide,batch.slice(0,2),files)[3].patch[0],8192);
});
function restore(set){
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}};
  applyProjectRender(paint,{op:'textureLayout',layout:{Shell:set}});
  return restoreArchivedPaint(paint).textureLayout.Shell;
}
test('layered tiles round trip and editing one channel retains the others',()=>{
  let set=commit(layout,add,{...add,channel:'roughness',source:3,overlay:4,output:5});
  set=commit(set,{...add,mode:'clone',overlay:6,output:7});
  set=restore(commit(set,{number:1002,channel:'color',index:0,opacity:55,mask:6,visible:false,output:2}));
  const [rough,first,second]=set.tiles[0].layers;
  assert.equal(rough.channel,'roughness');
  assert.equal(first.mask,files[6].id);
  assert.equal(first.opacity,55);
  assert.equal(first.visible,false);
  assert.equal(second.source,files[0].id);
  assert.equal(tileSize(set,1001),4096);
  assert.equal(tileSize(set,1002),512);
  assert.deepEqual(patchTiles(set,'color',[{number:1002}]).tiles[0].layers,[rough]);
  assert.throws(()=>restore(commit(set,{number:1002,channel:'color',index:0,opacity:120,output:3})));
});
test('invalid edits fail without modifying the original tile',()=>{
  assert.throws(()=>commit(layout,add,add));
  assert.throws(()=>commit(layout,{...add,overlay:999}));
  assert.throws(()=>restore(resizeTile(layout,1002,600)));
  assert.deepEqual(layout.tiles,[{number:1002,size:512}]);
});
test('stroke moves and copies preserve masks and the other channels without accepting arbitrary image IDs',()=>{
  let set=commit(layout,add,{...add,channel:'roughness',source:3,overlay:4,output:5});
  set=commit(set,{...add,mode:'smear',overlay:6,output:7});
  const patch={number:1002,channel:'color',index:0,output:2};
  set=commit(set,{...patch,mask:3,opacity:38});
  const [rough,a,b]=set.tiles[0].layers;
  const moved=commit(set,{...patch,moveTo:1});
  const copy=commit(moved,{...patch,index:1,duplicate:true,asset:'not-an-asset'});
  assert.deepEqual(restore(copy).tiles[0].layers,[rough,b,a,a]);
  assert.notEqual(copy.tiles[0].layers[2],copy.tiles[0].layers[3]);
  const edited=commit(copy,{...patch,index:2,mask:null});
  assert.ok(!edited.tiles[0].layers[3].mask);
  assert.equal(edited.tiles[0].layers[2].mask,a.mask);
  for(const op of [{moveTo:0},{moveTo:2},{moveTo:-1},{moveTo:.5},{moveTo:1,remove:true},
    {moveTo:1,duplicate:true},{duplicate:true,opacity:31},{duplicate:1},{duplicate:true,mask:'bad'}])
    assert.throws(()=>commit(set,{...patch,...op}));
  assert.deepEqual(set.tiles[0].layers,[rough,a,b]);
});
