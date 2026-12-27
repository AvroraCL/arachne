import test from 'node:test';
import assert from 'node:assert/strict';
import {cloneProject} from '../project-snapshot-clone.mjs';

const packed='H4sI'+'AbCd'.repeat(65536);
function project(field){
  const stroke={strokeBlock:packed,count:24,bindings:['source']};
  const ink={id:'ink',[field]:[stroke,{rect:[0,0,1,1]}]};
  const paint={imageDocuments:{art:{layers:[ink]}},renderLighting:{world:{hdr:'data'}}};
  return {paint,stroke};
}
for(const field of ['strokes','maskStrokes']){
  test('packed '+field+' leave all mutable history and preview values private',()=>{
    const original=project(field);
    const source=original.paint.imageDocuments.art.layers[0][field];
    const copy=cloneProject(original),next=cloneProject(copy);
    assert.deepEqual(next,structuredClone(original));
    const changed=copy.paint.imageDocuments.art.layers[0][field];
    assert.equal(changed[0],copy.stroke);
    assert.notEqual(changed[0],source[0]);
    changed[0].strokeBlock='new';
    changed[0].bindings.push('other');
    changed[1].rect[0]=1;
    changed.push({count:1});
    copy.paint.renderLighting.world.hdr='updated';
    assert.deepEqual(original,project(field));
    assert.deepEqual(next,original);
  });
}

test('packed drafts keep aliases, sparse arrays and ordinary cloning safeguards',()=>{
  const doc=project('strokes');
  doc.label='\ud83d';
  doc.self=doc;
  doc.ticks=[,undefined,-0,NaN];
  let copy=cloneProject(doc);
  assert.equal(copy.self,copy);
  assert.deepEqual(copy,structuredClone(doc));
  doc.binary=new Uint8Array([1,2,3]);
  copy=cloneProject(doc);
  copy.binary[0]=0;
  assert.equal(doc.binary[0],1);
  delete doc.binary;
  doc.own=JSON.parse('{"__proto__":{"source":"sample"}}');
  copy=cloneProject(doc);
  assert.equal(Object.getPrototypeOf(copy.own),Object.prototype);
  assert.notEqual(copy.own.__proto__,doc.own.__proto__);
  assert.equal(copy.own.__proto__.source,'sample');
  delete doc.own;
  doc.invalid=()=>{};
  assert.throws(()=>cloneProject(doc),{name:'DataCloneError'});
});

test('small documents still isolate the lighting world and regular strokes',()=>{
  const doc=project('strokes');
  doc.stroke.strokeBlock='tiny';
  const copy=cloneProject(doc);
  copy.paint.renderLighting.world.hdr=null;
  copy.stroke.bindings.length=0;
  assert.equal(doc.paint.renderLighting.world.hdr,'data');
  assert.deepEqual(doc.stroke.bindings,['source']);
});
