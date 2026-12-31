import fs from 'node:fs';
import path from 'node:path';
import {preferVulkan,probeGraphics,verifyVulkan} from './public/graphics-backend.mjs';

// CLI renders can start independently of the portable Electron launcher.
// Only reuse system binaries under root-controlled directories.
function trustedBinary(file,mode){
  try{
    const info=fs.lstatSync(file);
    if(!info.isFile()||info.uid!==0||info.gid!==0||(info.mode&0o7777)!==mode)return false;
    for(let dir=path.dirname(file);dir!=='/';dir=path.dirname(dir)){
      const parent=fs.lstatSync(dir);
      if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o022))return false;
    }
    return true;
  }catch{return false;}
}

function linuxEnvironment(useHelper){
  const env={...process.env};
  delete env.CHROME_DEVEL_SANDBOX;
  if(!useHelper)return env;
  const helper=['/opt/arachne/chrome-sandbox','/opt/google/chrome/chrome-sandbox',
    '/usr/lib/chromium/chrome-sandbox','/usr/lib/chromium-browser/chrome-sandbox'].find(file=>trustedBinary(file,0o4755));
  if(helper)env.CHROME_DEVEL_SANDBOX=helper;
  return env;
}

const sandboxFailure=/No usable sandbox|SUID sandbox|sandboxing failed|Failed to move to new namespace|without --no-sandbox/i;

// A distribution can explicitly select its own launcher. Never interpret
// arbitrary paths or command-line arguments from the environment.
function linuxFallback(executablePath){
  const selected=process.env.ARACHNE_LINUX_BROWSER_FALLBACK;
  if(['google-chrome-stable','chromium','chromium-browser'].includes(selected)){
    const file='/usr/bin/'+selected;
    return file!==executablePath?file:undefined;
  }
  return ['/opt/google/chrome/chrome','/usr/lib/chromium/chromium','/usr/lib/chromium-browser/chromium-browser']
    .find(file=>file!==executablePath&&trustedBinary(file,0o755));
}

// Do not pass arbitrary Playwright options through or retry without isolation.
async function launchSandboxed({executablePath,args=[],timeout}){
  if(args.some(arg=>/^--(?:no-sandbox|single-process|disable-[\w-]*sandbox)(?:=|$)/.test(arg)))
    throw Error('后台浏览器必须启用沙箱');
  // Opening a project and native GPU renders never launch Chromium.
  const {chromium}=await import('playwright-core');
  const linux=process.platform==='linux';
  const launch=(file,useHelper)=>chromium.launch({headless:true,chromiumSandbox:true,executablePath:file,args,timeout,
    ...(linux?{env:linuxEnvironment(useHelper)}:{})});
  try{return await launch(executablePath,true);}
  catch(error){
    if(!sandboxFailure.test(error.message))throw error;
    // Ubuntu AppArmor can grant user namespaces to the installed browser
    // while denying them to an unpacked headless shell. Never look in PATH.
    if(linux){
      const system=linuxFallback(executablePath);
      if(system){
        try{return await launch(system,false);}
        catch(retry){
          if(!sandboxFailure.test(retry.message))throw retry;
          error=retry;
        }
      }
    }
    const help=linux?'请使用普通用户运行，并检查系统的用户命名空间或安装带沙箱的 Chrome / Chromium。':'请检查浏览器组件和系统安全策略。';
    throw Error('无法启用后台浏览器沙箱。'+help,{cause:error});
  }
}

// CPU jobs pass their own explicit backend. Never add a second ANGLE
// selection, nor change the caller's sandbox or software fallback policy.
export function hardwareRenderArgs(platform=process.platform,mode=process.env.ARACHNE_GPU_BACKEND){
  const args=['--enable-gpu'];
  if(platform==='darwin')args.push('--use-angle=metal');
  else if(preferVulkan(platform,mode))args.push('--use-angle=vulkan');
  return args;
}

let retryVulkanAt=0;
export async function launchRenderBrowser({executablePath,args=[],timeout}={}){
  const launch=flags=>launchSandboxed({executablePath,args:flags,timeout});
  const vulkan='--use-angle=vulkan';
  if(!args.includes(vulkan))return launch(args);
  if(Date.now()>=retryVulkanAt){
    let browser;
    try{
      browser=await launch(args);
      const ready=await verifyVulkan(async()=>{
        const page=await browser.newPage({serviceWorkers:'block'});
        try{return await page.evaluate(probeGraphics);}
        finally{await page.close();}
      });
      if(ready)return browser;
    }catch(error){
      // Retrying with a different GPU cannot repair a missing binary or sandbox.
      if(/沙箱|executable.*(?:not found|doesn't exist)|ENOENT|EACCES/i.test(error.message))throw error;
    }
    await browser?.close().catch(()=>{});
    // A batch on unsupported hardware should only pay for one failed probe.
    retryVulkanAt=Date.now()+60000;
    console.warn('Vulkan 浮点渲染不可用，使用系统默认图形后端');
  }
  return launch(args.filter(flag=>flag!==vulkan));
}

// Only the workbench opts in. Standalone CLI helpers must exit immediately.
// Lease one process exclusively, never a page, profile or project context.
let reuse=false,idle;
export function enableRenderReuse(){reuse=true;}
function takeIdle(){
  const slot=idle;
  idle=undefined;
  clearTimeout(slot?.timer);
  return slot;
}
export async function stopRenderReuse(){
  reuse=false;
  await takeIdle()?.browser.close().catch(()=>{});
}
export async function leaseRenderBrowser(options){
  const key=JSON.stringify([options.executablePath,options.args]);
  const slot=takeIdle();
  let browser;
  if(slot?.key===key&&slot.browser.isConnected()&&Date.now()<slot.until)browser=slot.browser;
  else{
    await slot?.browser.close().catch(()=>{});
    browser=await launchRenderBrowser(options);
  }
  // Do not keep renewing a system fallback after the Vulkan retry deadline.
  const until=slot?.browser===browser?slot.until:
    options.args.includes('--use-angle=vulkan')&&retryVulkanAt>Date.now()?retryVulkanAt:Infinity;
  let released;
  return {browser,release(success){return released??=finish(success);}};
  async function finish(success){
    if(success&&reuse&&browser.isConnected()){
      try{
        await Promise.all(browser.contexts().map(context=>context.close()));
        if(reuse&&!idle&&browser.isConnected()&&!browser.contexts().length){
          const timer=setTimeout(()=>{takeIdle();void browser.close().catch(()=>{});},15000);
          timer.unref();
          idle={browser,key,timer,until};
          return;
        }
      }catch{/* Discard the process if teardown fails. */}
    }
    await browser.close().catch(()=>{});
  }
}
