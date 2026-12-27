import test from 'node:test';
import assert from 'node:assert/strict';
import {hasOriginalPaint} from '../viewport-source-paint.mjs';
import {sequencePaintSize} from '../public/uv-selection-geometry.mjs';
import {animationPaintRequest,sequenceResolution,prepareSequencePaint} from '../public/sequence-paint.mjs';

test('only the original registered stack may bypass a paint bake',()=>{
  const layer={kind:'fill',maps:{color:'blue'},opacity:1,visible:true};
  const base={color:'#fff',metallic:0};
  const doc={source:{format:'glb',material:'paint'},paint:{layers:[layer],base,workingColorSpace:'srgb'}};
  const meta=structuredClone({material:'paint',source_sha256:'abc',importedLayer:layer,base});
  const original=(patch={})=>hasOriginalPaint({...doc,paint:{...doc.paint,...patch}},meta,'abc');
  assert.equal(original(),true);
  assert.equal(original({textureSets:{other:{layers:[layer]}}}),true);
  assert.equal(hasOriginalPaint(doc,meta,'other'),false);
  assert.equal(hasOriginalPaint(doc,{...meta,importedLayer:undefined},'abc'),false);
  for(const patch of [{base:{color:'#ddd',metallic:0}},{layers:[layer,layer]},{materialGraph:{}},
      {layers:[{...layer,visible:false}]},{layers:[{...layer,maps:{color:'red'}}]},
      {layers:[{...layer,opacity:.9}]},{surfaceBindings:{original:1}},{workingColorSpace:'linear'}])
    assert.equal(original(patch),false);
});

test('sequence composites adapt to texture count and the draft resolution contract',()=>{
  assert.equal(sequencePaintSize(3840,1,false,16384),4096);
  assert.equal(sequencePaintSize(3840,1,true,16384),2048);
  assert.equal(sequencePaintSize(1920,1,false,4096),2048);
  assert.equal(sequencePaintSize(1920,8,false,4096),1024);
  assert.equal(sequencePaintSize(1920,8,true,4096),1024);
  assert.equal(sequencePaintSize(512,8,false,4096),512);
  assert.equal(sequencePaintSize(1920,9,false,4096),512);
  assert.equal(sequencePaintSize(1920,32,false,4096),512);
  assert.equal(sequenceResolution({paint:{textureSets:{hull:{}}}},256,256),512);
  const input={revision:7,textureSetName:'Deck'};
  assert.deepEqual(JSON.parse(animationPaintRequest(input,2048)),{revision:7,resolution:2048,format:'pbr8',uvGuide:true,textureSet:'Deck'});
});

test('cancelled offscreen preparation cannot issue a late paint request',async()=>{
  const signal=AbortSignal.abort();
  const view={setAnimationPaint(){},prepareSequenceMaterials(read){return read('deck',512);}};
  await assert.rejects(prepareSequencePaint(view,{revision:2,id:'p'},512,signal),{name:'AbortError'});
});

test('detached copies must not reduce resolution on the remaining mesh',()=>{
  const textureSets=Object.fromEntries(Array.from({length:60},(_,i)=>['old'+i,{}]));
  const doc={paint:{textureSets}};
  const view={animationMaterials:()=>['hull','other-glb-only']};
  assert.equal(sequenceResolution(doc,1920,1080,true),512);
  assert.equal(sequenceResolution(doc,1920,1080,true,view),2048);
});
