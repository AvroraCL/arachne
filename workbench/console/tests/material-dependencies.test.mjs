import test from 'node:test';
import assert from 'node:assert/strict';
import {materialReferences,replacementPlan,matchOriginalNames} from '../public/material-dependencies.mjs';

function project(){
  return {source:{material:'A'},paint:{
    assets:{a:{name:'原图.png'},b:{name:'B.png'},c:{name:'c.png',width:512,height:512}},
    layers:[{id:'x',name:'a',maps:{color:'a',roughness:'b'},maskEffects:[{asset:'a'}]}],
    textureSets:{B:{layers:[{id:'y',mask:'a'}]}},
    materialGraph:{nodes:[{type:'image',params:{asset:'a'}}]},
    textureLayout:{A:{size:512,tiles:[{number:1001,asset:'b'}]}}
  }};
}

test('relinking plans swaps across stacks and graphs from a single unchanged snapshot',()=>{
  const doc=project(),original=structuredClone(doc);
  doc.paint.assets.a.width=doc.paint.assets.a.height=512;
  const {updates,direct}=replacementPlan(doc,['a','b'],[{id:'b'},{id:'a'}]);
  assert.deepEqual(updates.get('A').get('x').patch,{maps:{color:'b',roughness:'a'},maskEffects:[{asset:'b'}]});
  assert.deepEqual(updates.get('B').get('y').patch,{mask:'b'});
  assert.deepEqual(direct.map(d=>d.next),['b','a']);
  assert.deepEqual(doc.paint.layers,original.paint.layers);
  assert.equal(doc.paint.materialGraph.nodes[0].params.asset,'a');
});

test('no partial relinks across locked groups, incompatible tiles, duplicates or unknown sources',()=>{
  const doc=project(),plan=ids=>replacementPlan(doc,ids,ids.map(()=>({id:'c'})));
  assert.throws(()=>replacementPlan(doc,['b'],[{id:'a'}]),/尺寸/);
  assert.throws(()=>plan(['a','a']));
  assert.throws(()=>plan(['not-found']));
  const layers=doc.paint.textureSets.B.layers;
  layers.push({id:'group',locked:true});layers[0].parentId='group';
  assert.throws(()=>plan(['a','b']),/锁定/);
  assert.equal(doc.paint.layers[0].maps.color,'a');
  assert.equal(doc.paint.textureLayout.A.tiles[0].asset,'b');
});

test('filename matching rejects ambiguity in either direction',()=>{
  const doc=project(),refs=materialReferences(doc);
  assert.equal(refs.get('a').uses.length,4);
  const files=[{name:'b.PNG'},{name:'原图.png'},{name:'原图.PNG'}];
  assert.deepEqual([...matchOriginalNames(refs,files).keys()],['b']);
  doc.paint.assets.a.name='B.PNG';
  assert.equal(matchOriginalNames(refs,files).size,0);
});
