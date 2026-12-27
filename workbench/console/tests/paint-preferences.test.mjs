import test from 'node:test';
import assert from 'node:assert/strict';
import {preferenceKey,preferenceDefaults,brushDefaults,normalizePreferences,normalizeBrush,normalizeSettingsBundle,readSettingsBundle,loadPreferences,saveSettingsBundle} from '../public/paint-preferences.mjs';
import {sceneOptions} from '../public/scene-options.mjs';
import {connectPaintSettings} from '../public/paint-desktop-settings.mjs';

const bundle=()=>({version:1,preferences:{...preferenceDefaults},brush:{...brushDefaults},display:sceneOptions()});
const memory=()=>{
  const map=new Map();return {map,getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
};
test('preferences survive JSON round trips and bad stored values safely use defaults',()=>{
  const storage=memory(),p={...preferenceDefaults,motion:'reduced',startupArea:'material',detailDelay:1500};
  storage.setItem(preferenceKey,JSON.stringify(p));assert.deepEqual(loadPreferences(storage),p);
  for(const raw of ['bad','null','[]','{"autoDetail":"false"}','{"detailDelay":1}']){
    storage.setItem(preferenceKey,raw);assert.deepEqual(loadPreferences(storage),preferenceDefaults);
  }
});
test('import rejects unsupported versions, unknown fields and invalid numeric/boolean values',()=>{
  assert.throws(()=>normalizePreferences({detailDelay:NaN}));assert.throws(()=>normalizePreferences({motion:'random'}));
  for(const uvRadius of [0.5,1,32.5,2048])
    assert.equal(normalizeBrush({uvRadius}).uvRadius,uvRadius);
  for(const uvRadius of [0.49,2048.01,NaN,'32'])
    assert.throws(()=>normalizeBrush({uvRadius}),/范围/);
  assert.throws(()=>normalizeBrush({pressure:'false'}));
  for(const raw of [{...bundle(),version:2},{...bundle(),password:'secret'},{...bundle(),display:{exposure:99}},{...bundle(),brush:null}])
    assert.throws(()=>normalizeSettingsBundle(raw));
  assert.deepEqual(normalizeSettingsBundle(JSON.parse(JSON.stringify(bundle()))),bundle());
});
test('saving updates existing brush/display preference formats and preserves unrelated state',()=>{
  const storage=memory();storage.setItem('arachne-paint-colors-v1','colors');storage.setItem('arachne-paint-docks','layout');
  const next=bundle();next.brush.uvRadius=128;next.display.grid=false;
  saveSettingsBundle(storage,next);
  assert.equal(JSON.parse(storage.getItem('arachne-paint-brush-v1'))['brush-uv-radius'],128);
  assert.equal(JSON.parse(storage.getItem('arachne-paint-display')).grid,false);
  assert.equal(storage.getItem('arachne-paint-colors-v1'),'colors');assert.equal(storage.getItem('arachne-paint-docks'),'layout');
});
test('history retention defaults to fifty and accepts whole steps from five to one thousand',()=>{
  assert.equal(normalizePreferences({}).historyLimit,50);
  for(const historyLimit of [5,500,501,1000]){
    const storage=memory(),next=bundle();
    next.preferences.historyLimit=historyLimit;
    saveSettingsBundle(storage,next);
    assert.equal(loadPreferences(storage).historyLimit,historyLimit);
  }
  for(const historyLimit of [0,1,4,5.5,1001,'50'])assert.throws(()=>normalizePreferences({historyLimit}));
  const storage=memory(),old=bundle();
  old.preferences.motion='reduced';
  for(const historyLimit of [1,2,3,4]){
    old.preferences.historyLimit=historyLimit;
    storage.setItem(preferenceKey,JSON.stringify(old.preferences));
    const expected={...old.preferences,historyLimit:5};
    assert.deepEqual(loadPreferences(storage),expected);
    assert.deepEqual(readSettingsBundle(old).preferences,expected);
  }
});
test('partial storage failure rolls back saved preferences before anything is applied',()=>{
  const storage=memory();for(const key of [preferenceKey,'arachne-paint-brush-v1','arachne-paint-display'])storage.setItem(key,'previous');
  const before=new Map(storage.map),set=storage.setItem;
  storage.setItem=(key,value)=>{if(key==='arachne-paint-display')throw Error('quota');return set(key,value);};
  assert.throws(()=>saveSettingsBundle(storage,bundle()),/无法保存/);assert.deepEqual(storage.map,before);
});
test('preferences-only backups preserve tool state and reject invalid policies and overlapping bindings',()=>{
  const storage=memory(),old=bundle();
  old.brush.opacity=.4;old.display.exposure=1.5;
  saveSettingsBundle(storage,old);
  const beforeBrush=storage.getItem('arachne-paint-brush-v1'),beforeDisplay=storage.getItem('arachne-paint-display');
  const next={version:2,preferences:{historyLimit:1000,autoSave:{enabled:false,minutes:3},bindings:{brush:'Q'}}};
  const saved=saveSettingsBundle(storage,next);
  assert.deepEqual(Object.keys(saved).sort(),['preferences','version']);
  assert.deepEqual(readSettingsBundle(saved),saved);
  assert.equal(storage.getItem('arachne-paint-brush-v1'),beforeBrush);
  assert.equal(storage.getItem('arachne-paint-display'),beforeDisplay);
  assert.throws(()=>normalizePreferences({bindings:{brush:'E'}}),/重复/);
  assert.throws(()=>normalizePreferences({autoSave:{enabled:'true',minutes:5}}));
  assert.throws(()=>normalizePreferences({autoSave:{enabled:true,minutes:2}}));
});
test('two clients share autosave and history without overwriting stale changes or browser-local appearance',async t=>{
  let profile={revision:0,settings:null};
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    if(!options.body)return Response.json(profile);
    const incoming=JSON.parse(options.body);
    if(incoming.revision!==profile.revision)return Response.json({error:'版本冲突'},{status:409});
    profile={revision:profile.revision+1,settings:normalizeSettingsBundle(incoming.settings)};
    return Response.json(profile);
  });
  const webStorage=memory();
  webStorage.setItem('arachne-project-autosave-v1',JSON.stringify({enabled:false,minutes:10}));
  const web=await connectPaintSettings({},webStorage);
  const desktop=await connectPaintSettings({arachneDesktop:{}},memory());
  assert.deepEqual(desktop.initial.preferences.autoSave,{enabled:false,minutes:10});
  const edited=structuredClone(web.initial);
  Object.assign(edited.preferences,{density:'comfortable',historyLimit:180});
  await web.save(edited);
  assert.equal(profile.settings.preferences.density,preferenceDefaults.density);
  const stale=structuredClone(desktop.initial);
  stale.preferences.historyLimit=5;
  await assert.rejects(desktop.save(stale),{status:409});
  const latest=await desktop.refresh(stale.preferences);
  assert.equal(latest.preferences.historyLimit,180);
  latest.preferences.autoSave={enabled:true,minutes:3};
  await desktop.save(latest);
  const refreshed=await web.refresh(loadPreferences(webStorage));
  assert.equal(refreshed.preferences.density,'comfortable');
  assert.deepEqual(refreshed.preferences.autoSave,{enabled:true,minutes:3});
});

test('explicit save tolerates a busy project service even after a startup timeout',async t=>{
  const budgets=[];
  t.mock.method(AbortSignal,'timeout',ms=>{
    budgets.push(ms);
    return ms<=2000?AbortSignal.abort():new AbortController().signal;
  });
  t.mock.method(globalThis,'fetch',async(_url,{signal,body})=>{
    signal.throwIfAborted();
    return Response.json(body?{revision:1,settings:JSON.parse(body).settings}:{revision:0,settings:null});
  });
  const web=await connectPaintSettings({},memory());
  const edited=structuredClone(web.initial);
  edited.preferences.historyLimit=180;
  assert.equal((await web.save(edited)).preferences.historyLimit,180);
  assert.deepEqual(budgets,[2000,15000]);
});
