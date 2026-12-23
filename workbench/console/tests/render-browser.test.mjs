import assert from 'node:assert/strict';
import fs from 'node:fs';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {launchRenderBrowser} from '../render-browser.mjs';

function fallback(t,value){
  const key='ARACHNE_LINUX_BROWSER_FALLBACK',previous=process.env[key];
  process.env[key]=value;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
}

test('background launches require sandboxing and never retry in an unsafe mode',async t=>{
  fallback(t,'../../tmp/untrusted');
  t.mock.method(fs,'lstatSync',()=>({isFile:()=>true,uid:1000,gid:0,mode:0o755}));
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

test('restricted Linux hosts can use a system browser with its own sandbox',{skip:process.platform!=='linux'},async t=>{
  fallback(t,'');
  const chrome='/opt/google/chrome/chrome';
  t.mock.method(fs,'lstatSync',file=>({
    isFile:()=>file===chrome,isDirectory:()=>chrome.startsWith(file+'/'),uid:0,gid:0,mode:0o755,
  }));
  const launch=t.mock.method(chromium,'launch',async options=>{
    if(options.executablePath==='test-shell')throw Error('No usable sandbox!');
    return options;
  });
  const result=await launchRenderBrowser({executablePath:'test-shell',args:['--enable-gpu']});
  assert.equal(launch.mock.callCount(),2);
  assert.equal(result.executablePath,chrome);
  assert.equal(result.chromiumSandbox,true);
  assert.equal(result.env.CHROME_DEVEL_SANDBOX,undefined);
  assert.deepEqual(result.args,['--enable-gpu']);
  process.env.ARACHNE_LINUX_BROWSER_FALLBACK='google-chrome-stable';
  const selected=await launchRenderBrowser({executablePath:'test-shell'});
  assert.equal(selected.executablePath,'/usr/bin/google-chrome-stable');
  assert.equal(selected.chromiumSandbox,true);
  assert.equal(selected.env.CHROME_DEVEL_SANDBOX,undefined);
});

test('missing browser errors keep their original diagnostics',async t=>{
  const missing=Error('browser executable not found');
  const launch=t.mock.method(chromium,'launch',async()=>{throw missing;});
  await assert.rejects(launchRenderBrowser(),error=>error===missing);
  assert.equal(launch.mock.callCount(),1);
});
