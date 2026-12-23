import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {strToU8,zipSync} from 'three/addons/libs/fflate.module.js';
import {registry} from '../plugins/registry.mjs';
import {createAgent} from '../plugins/agent/index.mjs';

const source='async function run(api){throw Error("不应被自动调用")}';
function pack(version='1.0.0',id='demo.news'){
  const manifest={id,version,name:'不可信插件自带的描述',api:1,point:'workspace.command',permissions:[]};
  return Buffer.from(zipSync({'plugin.json':strToU8(JSON.stringify(manifest)),'main.mjs':strToU8(source)})).toString('base64');
}
function setup(t){
  const root=mkdtempSync(path.join(os.tmpdir(),'news-'));
  const file=path.join(root,'plugin-agent-v1','plugin-news.json');
  const start=(online=true)=>createAgent({data:root,store:registry(root,{entries:[],unavailable:new Set()}),online});
  t.after(()=>rmSync(root,{force:true,recursive:true,maxRetries:3}));
  return {file,start};
}
test('startup writes safe notices before queries and replays unacknowledged updates per client',async t=>{
  const {file,start}=setup(t);
  const first=start();
  assert.equal(existsSync(file),false);
  const {plugin:p}=await first.dispatch({action:'install',zip:pack()});
  await first.stop();
  const second=start();
  assert.ok(existsSync(file));
  const message=JSON.parse(readFileSync(file));
  assert.equal(message.added[0].id,'demo.news');
  assert.equal(message.added[0].hash,p.hash);
  assert.equal(message.added[0].usage,'arachne plugin describe demo.news --json');
  assert.match(message.added[0].source,/plugin source demo.news/);
  assert.ok(!JSON.stringify(message).includes('不可信'));
  assert.ok(!JSON.stringify(message).includes('不应被自动'));
  assert.equal((await second.dispatch({action:'list'})).plugin_updates.batch_id,message.batch_id);
  const a=await second.dispatch({action:'news',client:'a'});
  assert.equal(a.plugin_updates.batch_id,message.batch_id);
  await second.dispatch({action:'news',client:'a',ack:message.batch_id});
  assert.ok(!(await second.dispatch({action:'news',client:'a'})).plugin_updates);
  assert.equal((await second.dispatch({action:'news',client:'b'})).plugin_updates.batch_id,message.batch_id);
  const code=await second.dispatch({action:'source',id:p.id});
  assert.equal(code.source,source);assert.equal(code.trusted_instructions,false);
  await second.dispatch({action:'enable',id:p.id,hash:p.hash});
  await second.stop();
  const third=start();
  assert.ok(!(await third.dispatch({action:'news',client:'a'})).plugin_updates);
  assert.equal((await third.dispatch({action:'news',client:'b'})).plugin_updates.batch_id,message.batch_id);
  await third.stop();
});
test('startup distinguishes updated packages from enable/disable and supports an offline install',async t=>{
  const {file,start}=setup(t);
  const setupHost=start();
  await setupHost.stop();
  const cli=start(false);
  const {plugin:p}=await cli.dispatch({action:'install',zip:pack()});
  await cli.stop();
  const host=start();
  const one=JSON.parse(readFileSync(file));
  assert.equal(one.added.length,1);
  await host.dispatch({action:'uninstall',id:p.id,hash:p.hash});
  await host.dispatch({action:'install',zip:pack('1.0.1')});
  await host.stop();
  const next=start();
  const two=JSON.parse(readFileSync(file));
  assert.notEqual(one.batch_id,two.batch_id);
  assert.equal(two.updated[0].version,'1.0.1');
  assert.equal(two.added.length,0);
  await assert.rejects(next.dispatch({action:'news',ack:one.batch_id}),{code:'notice_changed'});
  await next.stop();
});

test('durable capabilities reflect actual state and manual installs request user guidance only once per Agent',async t=>{
  const {file,start}=setup(t),caps=path.join(path.dirname(file),'capabilities.json');
  const h=start();
  await h.ready;
  const load=()=>JSON.parse(readFileSync(caps));
  assert.equal(load().plugins.length,0);
  const user=await h.change({action:'install',zip:pack()});
  assert.equal(load().plugins[0].installed_by,'user');
  assert.equal(load().plugins[0].enabled,false);
  assert.equal(load().plugins[0].ui_only,true);
  assert.ok(load().plugins[0].installation_id);
  const live=(await h.dispatch({action:'news',client:'one'})).plugin_updates;
  assert.equal(live.user_briefing.required,true);
  assert.deepEqual(live.user_briefing.plugin_ids,['demo.news']);
  assert.ok(live.user_briefing.guidance.includes('主动'));
  assert.ok(live.user_briefing.guidance.includes('用法'));
  assert.ok(live.user_briefing.guidance.includes('每个插件最多 3 句话'));
  assert.match(live.user_briefing.guidance,/usage/);
  assert.match(live.user_briefing.guidance,/启用/);
  assert.match(live.user_briefing.guidance,/plugin news --ack/);
  assert.match(live.user_briefing.guidance,/--if-hash/);
  assert.ok(!live.user_briefing.guidance.includes('不可信插件自带的描述'));
  assert.equal(live.user_briefing.max_sentences_per_plugin,3);
  assert.equal(live.added[0].installed_by,'user');
  await h.dispatch({action:'news',client:'one',ack:live.batch_id});
  await h.dispatch({action:'enable',id:user.id,hash:user.hash});
  assert.equal(load().plugins[0].enabled,true);
  await h.dispatch({action:'install',zip:pack('1.2.0','demo.other')});
  const agent=load().plugins.find(p=>p.id==='demo.other');
  assert.equal(agent.installed_by,'agent');
  const next=await h.dispatch({action:'news',client:'one'});
  assert.equal(next.plugin_updates.user_briefing.required,false);
  assert.match(next.plugin_updates.user_briefing.guidance,/无需主动介绍/);
  assert.equal(next.plugin_updates.added.length,1);
  await h.stop();
  const restarted=start();
  await restarted.ready;
  const c=await restarted.dispatch({action:'capabilities'});
  assert.equal(c.plugins.find(p=>p.id===user.id).installed_by,'user');
  assert.equal(c.catalog_id,load().catalog_id);
  const news=await restarted.dispatch({action:'news',client:'two'});
  assert.deepEqual(news.plugin_updates.user_briefing.plugin_ids,['demo.news']);
  assert.equal(news.plugin_updates.added.length,2);
  assert.equal((await restarted.dispatch({action:'news',client:'one'})).plugin_updates.added.length,1);
  await restarted.dispatch({action:'uninstall',id:user.id,hash:user.hash});
  assert.deepEqual(load().plugins.map(p=>p.id),['demo.other']);
  writeFileSync(caps,'{corrupt');
  await restarted.stop();
  const recovered=start();await recovered.ready;
  assert.equal(load().plugins[0].installed_by,'agent');
  await recovered.stop();
});

test('old installed records have unknown provenance and do not masquerade as new user choices',async t=>{
  const {file,start}=setup(t);
  // Reinstallation must use exactly the same archive bytes: zipSync embeds
  // a wall-clock DOS timestamp, so repacking can create a different hash.
  const packageZip=pack();
  const a=start();
  const {plugin:p}=await a.dispatch({action:'install',zip:packageZip});
  await a.stop();
  const record=path.join(path.dirname(file),'..','plugins-v1',p.id+'.json');
  const {enabled,hash,zip}=JSON.parse(readFileSync(record));
  writeFileSync(record,JSON.stringify({enabled,hash,zip}));
  const b=start();
  const list=await b.dispatch({action:'capabilities'});
  assert.equal(list.plugins[0].installed_by,'unknown');
  assert.ok(!list.plugin_updates?.user_briefing?.required);
  await b.dispatch({action:'uninstall',id:p.id,hash:p.hash});
  const fresh=await b.change({action:'install',zip:packageZip});
  assert.equal(fresh.hash,p.hash);
  const notice=(await b.dispatch({action:'news'})).plugin_updates;
  assert.equal(notice.user_briefing.required,true);
  assert.equal(notice.added.length,1);
  assert.equal(notice.updated.length,0);
  assert.equal(notice.added[0].installation_id,fresh.installation_id);
  await b.stop();
});

test('mutation replies reflect the new catalog, including a manual package upgrade',async t=>{
  const {start}=setup(t);
  const h=start();
  const change=await h.dispatch({action:'install',zip:pack()});
  assert.equal(change.plugin_updates.added[0].installed_by,'agent');
  await h.stop();
  const next=start();
  const removed=await next.dispatch({action:'uninstall',id:change.plugin.id,hash:change.plugin.hash});
  assert.equal(removed.plugin_updates,undefined);
  const upgraded=await next.dispatch({action:'install',manual:true,zip:pack('1.1.0')});
  assert.equal(upgraded.plugin_updates.updated[0].version,'1.1.0');
  assert.equal(upgraded.plugin_updates.user_briefing.required,true);
  assert.equal(upgraded.plugin_updates.user_briefing.max_sentences_per_plugin,3);
  assert.deepEqual((await next.dispatch({action:'list',query:'No matches'})).plugins,[]);
  assert.equal((await next.dispatch({action:'list',query:'NEWS'})).plugins.length,1);
  await next.stop();
});

test('malformed cached notices and stale cached operator metadata cannot break startup',async t=>{
  const {file,start}=setup(t),root=path.dirname(file);
  await start().stop();
  writeFileSync(file,JSON.stringify({batch_id:'bad',added:{id:'unknown'}}));
  writeFileSync(path.join(root,'startup.json'),'{"demo.news":null}');
  const host=start();
  assert.equal((await host.dispatch({action:'news'})).plugin_updates,undefined);
  await host.stop();
});
