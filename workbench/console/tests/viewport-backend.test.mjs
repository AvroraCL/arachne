import test from 'node:test';
import assert from 'node:assert/strict';
import {previewProviders,sameProvider,createViewportBackend,previewChannels} from '../public/viewport-backend.mjs';
import {readFileSync} from 'node:fs';
const manifest=JSON.parse(readFileSync(new URL('../../../examples/plugins/surface-light/manifest.json',import.meta.url)));
const pkg={id:manifest.id,digest:'abc',enabled:true,manifest};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('AEP must opt in to a reviewed adapter and cannot supply code',()=>{
  const [p]=previewProviders([pkg]);
  assert.equal(p.adapter.id,'surface-light');
  assert.equal(previewProviders([{...pkg,enabled:false}]).length,0);
  assert.equal(previewProviders([{...pkg,digest:null}]).length,0);
  for(const patch of [
    {api:2},
    {permissions:[]},
    {commands:[{id:'viewport-mips',kind:'inspect'}]},
    {commands:[{id:'viewport-../../unknown',kind:'inspect'}]},
    {commands:[{id:'viewport-surface-light',kind:'rpc'}]}
  ])assert.deepEqual(previewProviders([{...pkg,manifest:{...manifest,...patch}}]),[]);
  const [again]=previewProviders([{...pkg,manifest:{...manifest,load:()=>assert.fail()}}]);
  assert.ok(sameProvider(p,again));
  assert.ok(!sameProvider(p,{...p,digest:'other'}));
  assert.ok(!sameProvider(p,{...p,id:'other'}));
});

test('stale loads, project changes and independent viewports',async()=>{
  const jobs=[],events=[];
  const provider={id:'example',digest:'a',adapter:{load:()=>new Promise((resolve,reject)=>jobs.push({resolve,reject}))}};
  const create=()=>({draw:()=>events.push('draw'),dispose:()=>events.push('dispose')});
  const options={request:()=>events.push('request'),failed:()=>events.push('error')};
  const a=createViewportBackend(options),b=createViewportBackend(options);
  a.select(provider);a.select({...provider});b.select(provider);
  assert.equal(jobs.length,2);
  assert.equal(a.draw({}),false);
  a.select(null);a.select(provider);a.clear();
  jobs[0].resolve({create:()=>assert.fail('stale import')});
  jobs[1].resolve({create});jobs[2].reject(Error('too late'));
  await tick();
  assert.equal(a.active,false);
  assert.ok(b.draw({}));
  b.select({...provider,digest:'changed'});
  assert.equal(b.ready,false);
  jobs[3].resolve({create});
  await tick();
  b.clear();b.clear();
  assert.deepEqual(events,['request','draw','dispose','request','dispose']);
});

test('load, create and draw failures leave the native draw path available',async()=>{
  for(const stage of ['load','create','draw']){
    let failed=0,released=0;
    function fail(at){if(at===stage)throw Error(at);}
    const slot=createViewportBackend({request(){},failed(error){assert.equal(error.message,stage);failed++;}});
    slot.select({adapter:{async load(){
      fail('load');
      return {create(){fail('create');return {draw(){fail('draw');},dispose(){released++;}};}};
    }}});
    await tick();
    assert.equal(slot.draw({}),false);
    assert.equal(slot.active,false);
    assert.equal(failed,1);assert.equal(released,stage==='draw'?1:0);
  }
});

test('channel origin, composite revision and in-place upload version are independent',()=>{
  const map={version:2},normalMap={version:1};
  const material={map,normalMap,normalScale:{y:-1}};
  const original=previewChannels(material,{map},9);
  assert.equal(original.color.space,'srgb');
  assert.equal(original.color.revision,9);
  assert.equal(original.normal.origin,'source');
  assert.equal(original.normal.revision,null);
  assert.equal(original.normal.y,-1);
  assert.equal(original.roughness.origin,'missing');
  normalMap.version++;
  const next=previewChannels(material,{map,normalMap},10);
  assert.equal(next.normal.origin,'edited');
  assert.equal(next.normal.space,'linear');
  assert.equal(next.normal.revision,10);
  assert.equal(next.normal.version,2);
  assert.equal(next.color.version,original.color.version);
  assert.equal(next.roughness.component,'g');
  assert.equal(next.metallic.component,'b');
  const packed={roughnessMap:map,metalnessMap:map};
  const partial=previewChannels(packed,{...packed,enabled:new Set(['roughness'])},11);
  assert.equal(partial.roughness.origin,'edited');
  assert.equal(partial.metallic.origin,'missing');
  assert.equal(partial.metallic.texture,null);
});
