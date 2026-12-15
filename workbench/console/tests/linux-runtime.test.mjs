import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {registry} from 'playwright-core/lib/server/registry/index';
import {createTestRun} from './test-run-directory.mjs';
import {installLinuxBrowser,linuxBrowser} from '../scripts/linux-runtime.mjs';

const root=path.resolve(import.meta.dirname,'..');
const {browsers}=JSON.parse(await fs.readFile(path.join(root,'node_modules/playwright-core/browsers.json')));
const shell=browsers.find(b=>b.name==='chromium-headless-shell');

test('Linux browser pin follows the locked revision, version and archive',()=>{
  const {name,url,hash}=linuxBrowser(shell);
  assert.ok(name.includes(shell.browserVersion));
  assert.ok(url.endsWith('/'+shell.browserVersion+'/linux64/chrome-headless-shell-linux64.zip'));
  assert.match(hash,/^[a-f0-9]{64}$/);
  assert.throws(()=>linuxBrowser({...shell,revision:'changed'}),/SHA-256/);
  assert.throws(()=>linuxBrowser({...shell,browserVersion:'changed'}),/SHA-256/);
});

test('Linux installer needs only the executable path from the registry',{
  skip:process.platform!=='linux'||process.arch!=='x64'
},async t=>{
  await using tmp=await createTestRun('Chromium 路径-');
  const executable=path.join(tmp.path,'chrome-headless-shell');
  await fs.writeFile(executable,`#!/bin/sh\necho "Google Chrome for Testing ${shell.browserVersion}"\n`,{mode:0o755});
  t.mock.method(registry,'findExecutable',name=>{
    assert.equal(name,'chromium-headless-shell');
    return {executablePath:()=>executable};
  });
  assert.deepEqual(await installLinuxBrowser(),{executable,version:shell.browserVersion});
});

test('Linux browser rejects a damaged cache before extraction',{
  skip:process.platform!=='linux'||process.arch!=='x64'
},async()=>{
  await using tmp=await createTestRun('Chromium 缓存-');
  const cache=path.join(tmp.path,'arachne/linux'),browsers=path.join(tmp.path,'browsers');
  await fs.mkdir(cache,{recursive:true});
  await fs.writeFile(path.join(cache,linuxBrowser(shell).name),'incomplete');
  const result=spawnSync(process.execPath,['scripts/linux-runtime.mjs'],{cwd:root,encoding:'utf8',
    env:{...process.env,XDG_CACHE_HOME:tmp.path,PLAYWRIGHT_BROWSERS_PATH:browsers}});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/缓存校验失败/);
  await assert.rejects(fs.stat(browsers),{code:'ENOENT'});
});
