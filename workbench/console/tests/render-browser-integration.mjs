import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {probeGraphics,graphicsBackend} from '../public/graphics-backend.mjs';
import {hardwareRenderArgs,launchRenderBrowser} from '../render-browser.mjs';

// This is a separate process from the desktop renderer. Check the actual
// command line, including arguments injected by Playwright, after launch.
export async function verifyRenderSandbox(executablePath=process.env.ARACHNE_BROWSER){
  // Hosted runners ship /opt mode 0777. Explicitly select the same system
  // launcher for this check and its child services, without changing policy.
  if(process.platform==='linux'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'){
    process.env.ARACHNE_LINUX_BROWSER_FALLBACK='google-chrome-stable';
    console.log('Hosted Ubuntu sandbox fallback: google-chrome-stable');
  }
  const browser=await launchRenderBrowser({executablePath,args:hardwareRenderArgs()});
  try{
    const page=await browser.newPage({serviceWorkers:'block'});
    assert.equal(await page.evaluate(()=>document.readyState),'complete');
    const session=await browser.newBrowserCDPSession();
    const {arguments:args}=await session.send('Browser.getBrowserCommandLine');
    for(const arg of args)assert.doesNotMatch(arg,/^--(?:no-sandbox|single-process|disable-[\w-]*sandbox)(?:=|$)/);
    const device=await page.evaluate(probeGraphics);
    const backend=device?graphicsBackend(device):'unavailable';
    console.log('Offscreen float target',backend);
    if(args.includes('--use-angle=vulkan'))assert.equal(backend,'Vulkan');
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
  }finally{await browser.close();}
}

if(import.meta.main)await verifyRenderSandbox();
