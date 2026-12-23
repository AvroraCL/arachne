import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {launchRenderBrowser} from '../render-browser.mjs';

// This is a separate process from the desktop renderer. Check the actual
// command line, including arguments injected by Playwright, after launch.
export async function verifyRenderSandbox(executablePath=process.env.ARACHNE_BROWSER){
  let browser;
  try{browser=await launchRenderBrowser({executablePath});}
  catch(error){
    // Hosted Ubuntu images restrict user namespaces and ship /opt with
    // world-writable permissions. Never relax production auto-discovery.
    if(process.platform!=='linux'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||
      !/No usable sandbox/i.test(error.cause?.message))throw error;
    executablePath='/usr/bin/google-chrome-stable';
    console.log('Hosted runner denied shell sandbox, explicitly testing',executablePath);
    browser=await launchRenderBrowser({executablePath});
  }
  try{
    const page=await browser.newPage({serviceWorkers:'block'});
    assert.equal(await page.evaluate(()=>document.readyState),'complete');
    const session=await browser.newBrowserCDPSession();
    const {arguments:args}=await session.send('Browser.getBrowserCommandLine');
    for(const arg of args)assert.doesNotMatch(arg,/^--(?:no-sandbox|single-process|disable-[\w-]*sandbox)(?:=|$)/);
    if(process.platform==='linux'){
      const {processInfo}=await session.send('SystemInfo.getProcessInfo');
      const children=processInfo.filter(p=>p.type==='renderer');
      assert.ok(children.length,'Missing headless renderer');
      for(const {id} of children){
        const status=await fs.readFile('/proc/'+id+'/status','utf8');
        assert.match(status,/^Seccomp:\s+2$/m);
        assert.match(status,/^NoNewPrivs:\s+1$/m);
      }
    }
    console.log('PASS background Chromium sandbox',process.platform,browser.version());
    return executablePath;
  }finally{await browser.close();}
}

if(import.meta.main)await verifyRenderSandbox();
