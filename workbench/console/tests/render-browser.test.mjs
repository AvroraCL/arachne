import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {launchRenderBrowser} from '../render-browser.mjs';

test('background launches require sandboxing and never retry in an unsafe mode',async t=>{
  const launch=t.mock.method(chromium,'launch',async()=>{throw Error('No usable sandbox!');});
  await assert.rejects(launchRenderBrowser({executablePath:'test-shell',timeout:30000,
    args:['--enable-gpu'],chromiumSandbox:false}),/无法启用后台浏览器沙箱/);
  assert.equal(launch.mock.callCount(),1);
  const [options]=launch.mock.calls[0].arguments;
  assert.equal(options.chromiumSandbox,true);
  assert.equal(options.headless,true);
  assert.equal(options.executablePath,'test-shell');
  assert.equal(options.timeout,30000);
  assert.deepEqual(options.args,['--enable-gpu']);
  for(const flag of ['--no-sandbox','--no-sandbox=true','--disable-setuid-sandbox','--disable-seccomp-filter-sandbox','--single-process'])
    await assert.rejects(launchRenderBrowser({args:[flag]}),/必须启用沙箱/);
  assert.equal(launch.mock.callCount(),1);
});

test('missing browser errors keep their original diagnostics',async t=>{
  const missing=Error('browser executable not found');
  t.mock.method(chromium,'launch',async()=>{throw missing;});
  await assert.rejects(launchRenderBrowser(),error=>error===missing);
});
