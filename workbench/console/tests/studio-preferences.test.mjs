import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {normalizePreferences,normalizeSettingsBundle} from '../public/paint-preferences.mjs';
import {fields,keyCommands,penPressure,portableSettings} from '../public/studio-runtime.mjs';
import {chord,routeKeys} from '../public/studio-keymap.mjs';
import {retainedSteps,managedDirectory,checkpointWithCopy,copies,recoverySnapshot} from '../studio-storage.mjs';
import {createTestRun} from './test-run-directory.mjs';

test('Rust preference catalog accepts legacy overrides and rejects malformed settings',()=>{
  const prefs=normalizePreferences({bindings:{brush:'Q'}});
  assert.equal(prefs.bindings.brush,'Q');
  assert.equal(Object.keys(prefs.studio).length,fields.length);
  assert.equal(new Set(keyCommands.map(([scope,id])=>scope+'.'+id)).size,keyCommands.length);
  for(const studio of [{typo:true},{scale:0},{threshold:100},{cache:'../tmp'},{projects:'relative'},{agentAccess:'allow'}])
    assert.throws(()=>normalizePreferences({studio}));
  const studio={agentAccess:'read',projects:'/Users/me/文件',assets:'D:\\assets',cache:'工作台-01'};
  assert.equal(normalizePreferences({studio}).studio.agentAccess,'read');
});
test('GPU backend is local, validated and defaults to automatic on legacy profiles',()=>{
  assert.equal(normalizePreferences({}).studio.gpuBackend,'auto');
  assert.throws(()=>normalizePreferences({studio:{gpuBackend:'invalid'}}));
  for(const gpuBackend of ['vulkan','metal','dx12','cpu']){
    const s=normalizeSettingsBundle({version:2,preferences:{studio:{gpuBackend}}});
    assert.equal(s.preferences.studio.gpuBackend,gpuBackend);
    assert.equal(portableSettings(s).preferences.studio.gpuBackend,'auto');
    assert.equal(portableSettings(s,{gpuBackend:'cpu'}).preferences.studio.gpuBackend,'cpu');
  }
});
test('portable preferences preserve local paths and authorizations',()=>{
  const studio={limitModelMiB:1800,projects:'/Users/me',imageEditor:'/Applications/Editor.app',follow:true,agentAccess:'off',locale:'en'};
  const settings=normalizeSettingsBundle({version:2,preferences:{studio}});
  const portable=portableSettings(settings);
  assert.equal(portable.preferences.studio.projects,'');
  assert.equal(portable.preferences.studio.limitModelMiB,0);
  assert.equal(portableSettings(settings,{limitModelMiB:300}).preferences.studio.limitModelMiB,300);
  assert.equal(portable.preferences.studio.imageEditor,'');
  assert.equal(portable.preferences.studio.follow,false);
  assert.equal(settings.preferences.studio.projects,studio.projects);
  const local=portableSettings(portable,{agentAccess:'off',projects:'C:\\Arachne'});
  assert.equal(local.preferences.studio.agentAccess,'off');
  assert.equal(local.preferences.studio.projects,'C:\\Arachne');
  assert.equal(local.preferences.studio.locale,'en');
});
test('shortcut conflicts include global commands and exclude unrelated workspaces',()=>{
  assert.throws(()=>normalizePreferences({keymap:{'modeling.translate':'F3'}}),/重复/);
  assert.throws(()=>normalizePreferences({keymap:{'drawing.brush':'E'}}),/重复/);
  assert.throws(()=>normalizePreferences({keymap:{'global.save':'Ctrl+Ctrl+A'}}));
  const prefs=normalizePreferences({keymap:{'drawing.brush':'Shift+F8','modeling.translate':'Shift+F8'}});
  const key=chord({code:'F8',key:'F8',shiftKey:true});
  assert.equal(routeKeys(prefs,'drawing').target.get(key),'B');
  assert.equal(routeKeys(prefs,'modeling').target.get(key),'G');
  assert.ok(routeKeys(prefs,'drawing').removed.has('B'));
  assert.equal(routeKeys(prefs,'material').target.size,0);
  assert.equal(chord({key:'A',isComposing:true}),'');
});
test('pen calibration shares threshold and response curves between test pad and strokes',()=>{
  const value=(p,pressure)=>penPressure(p,{pressure,threshold:20});
  assert.equal(value(.1,'soft'),0);
  assert.ok(value(.6,'soft')>.5&&value(.6,'firm')<.5);
  assert.equal(value(1,'firm'),1);
});
test('cache directories stay inside the store and fall back on collisions',async()=>{
  await using run=await createTestRun('pref-dir-');
  const dir=managedDirectory(run.path,'中文','preview');
  assert.equal(path.dirname(dir),run.path);
  assert.throws(()=>managedDirectory(run.path,'../x','preview'));
  fs.writeFileSync(path.join(run.path,'.preview-file'),'unchanged');
  assert.equal(managedDirectory(run.path,'file','preview'),run.path);
});
test('history budget counts unique snapshots, preserving the minimum undo depth',async()=>{
  await using run=await createTestRun('pref-budget-');
  const folder=path.join(run.path,'history-snapshots');
  fs.mkdirSync(folder);
  const undo=Array.from({length:9},(_,i)=>({hash:i.toString().repeat(64)}));
  for(const {hash} of undo)fs.writeFileSync(path.join(folder,hash+'.json.gz'),Buffer.alloc(160*1024));
  undo.push(undo.at(-1));
  fs.writeFileSync(path.join(run.path,'history.json'),JSON.stringify({snapshots:{undo,redo:[]}}));
  assert.equal(retainedSteps(run.path,{historyLimit:20,historyMiB:1}),7);
  assert.equal(retainedSteps(run.path,{historyLimit:20,historyMiB:0}),20);
  assert.equal(retainedSteps(run.path,{historyLimit:20,historyMiB:.1}),5);
});
test('failed checkpoints preserve earlier backups and recovery cannot traverse paths',async()=>{
  await using run=await createTestRun('pref-save-');
  const src=path.join(run.path,'project.json');
  const write=revision=>fs.writeFileSync(src,JSON.stringify({id:'one',workflowType:'pbr_paint',paint:{},revision}));
  write(1);
  checkpointWithCopy(run.path,1,()=>write(2));
  const first=copies(run.path);
  assert.equal(first.length,1);
  assert.equal(recoverySnapshot(run.path,'one',first[0]).revision,1);
  assert.throws(()=>recoverySnapshot(run.path,'other',first[0]));
  assert.throws(()=>recoverySnapshot(run.path,'one','../project.json'));
  assert.throws(()=>checkpointWithCopy(run.path,1,()=>{throw Error('failed');}));
  assert.deepEqual(copies(run.path),first);
  checkpointWithCopy(run.path,1,()=>write(3));
  const next=copies(run.path);
  assert.equal(next.length,1);
  assert.equal(recoverySnapshot(run.path,'one',next[0]).revision,2);
});

test('旧版 Camo 开关不阻止加载本机设置，保留其他字段并继续拒绝未知键',async()=>{
  const {normalizeDesktopPreferences:parse}=await import('../public/uv-selection-geometry.mjs');
  const prefs={historyLimit:3,studio:{camo:true,limitTriangles:19000000,threads:3}};
  const plain=parse('stored-preferences',prefs);
  assert.equal(plain.historyLimit,5);
  assert.equal(plain.studio.threads,3);
  assert.equal(plain.studio.limitTriangles,19000000);
  assert.ok(!('camo' in plain.studio));
  assert.deepEqual(parse('stored-settings',{version:2,preferences:prefs}).preferences,plain);
  assert.throws(()=>parse('preferences',{studio:{camo:true}}));
  assert.throws(()=>parse('stored-preferences',{studio:{camo:false,extraFlag:1}}));
});

test('Rust reports all overlapping shortcuts with both ids and preserves independent scopes',async()=>{
  const {keyConflicts}=await import('../public/studio-keymap.mjs');
  assert.deepEqual(keyConflicts({}),[]);
  assert.deepEqual(keyConflicts({},{brush:'Q'}),[]);
  assert.deepEqual(keyConflicts({'global.settings':'G'}).map(x=>x.ids),
    [['global.settings','modeling.translate'],['global.settings','animation.move']]);
  assert.deepEqual(keyConflicts({'drawing.eraser':'B'})[0].ids,['drawing.brush','drawing.eraser']);
  assert.equal(keyConflicts({'modeling.translate':'Ctrl+S'})[0].ids[0],'global.save');
  assert.throws(()=>normalizePreferences({keymap:{'global.settings':'G'}}),/打开设置.*移动/);
});
