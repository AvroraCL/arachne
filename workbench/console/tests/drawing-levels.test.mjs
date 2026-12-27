import test from 'node:test';
import assert from 'node:assert/strict';
import {levelPosition,levelAt} from '../public/image-levels.mjs';
import {decodeHistogram,loadHistogram} from '../public/image-input-histogram.mjs';

test('levels preserve gamma over round trips and never cross the input endpoints',()=>{
  const values={inputBlack:42,inputWhite:196,gamma:1};
  assert.equal(levelPosition('gamma',values),119);
  assert.equal(levelAt('inputBlack',256,values),195);
  assert.equal(levelAt('inputWhite',-1,values),43);
  assert.equal(levelAt('gamma',42,values),5);
  assert.equal(levelAt('gamma',196,values),.1);
  for(let i=10;i<=500;i++){
    const gamma=i/100;
    const point=levelPosition('gamma',{...values,gamma});
    assert.equal(levelAt('gamma',point,values),gamma);
  }
});

test('levels consume optional endpoint bytes without changing legacy curve paths',()=>{
  const bytes=new Uint8Array(4*256*8+8);
  bytes.set([40,200,0,0,70,159,255,99],bytes.length-8);
  const packet=decodeHistogram(bytes.buffer);
  assert.equal(packet.hasInputs,true);
  assert.deepEqual(packet.inputs,{rgb:{inputBlack:40,inputWhite:200},green:{inputBlack:70,inputWhite:159}});
  const legacy=decodeHistogram(bytes.buffer.slice(0,-8));
  assert.deepEqual(legacy.paths,packet.paths);
  assert.equal(legacy.hasInputs,false);
  assert.equal(decodeHistogram(bytes.buffer.slice(0,-1)),null);
});

test('revision and target scope histogram reuse without serializing large document content',async t=>{
  const origin={id:'local',documentId:'canvas',revision:7};
  const requests=t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const input=JSON.parse(opts.body);
    const length=4*256*8+(input.levelInputs?8:0);
    return new Response(new ArrayBuffer(length));
  });
  const first=loadHistogram(origin,'curves');
  assert.equal(first,loadHistogram(origin,'curves'));
  assert.equal((await first).hasInputs,false);
  assert.equal(first,loadHistogram(origin,'curves'));
  assert.equal((await loadHistogram(origin,'levels',true)).hasInputs,true);
  await loadHistogram({...origin,revision:8},'curves');
  await loadHistogram({...origin,documentId:'new'},'curves');
  assert.equal(requests.mock.callCount(),4);
});
