import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright-core';

// CLI renders can start independently of the portable Electron launcher.
// Only reuse a system-installed helper under root-controlled directories.
function trustedHelper(file){
  try{
    const info=fs.lstatSync(file);
    if(!info.isFile()||info.uid!==0||info.gid!==0||(info.mode&0o7777)!==0o4755)return false;
    for(let dir=path.dirname(file);dir!=='/';dir=path.dirname(dir)){
      const parent=fs.lstatSync(dir);
      if(!parent.isDirectory()||parent.uid!==0||(parent.mode&0o022))return false;
    }
    return true;
  }catch{return false;}
}

function linuxEnvironment(){
  const env={...process.env};
  delete env.CHROME_DEVEL_SANDBOX;
  const helper=['/opt/arachne/chrome-sandbox','/opt/google/chrome/chrome-sandbox',
    '/usr/lib/chromium/chrome-sandbox','/usr/lib/chromium-browser/chrome-sandbox'].find(trustedHelper);
  if(helper)env.CHROME_DEVEL_SANDBOX=helper;
  return env;
}

// Do not pass arbitrary Playwright options through or retry without isolation.
export async function launchRenderBrowser({executablePath,args=[],timeout}={}){
  if(args.some(arg=>/^--(?:no-sandbox|single-process|disable-[\w-]*sandbox)(?:=|$)/.test(arg)))
    throw Error('后台浏览器必须启用沙箱');
  try{
    return await chromium.launch({headless:true,chromiumSandbox:true,executablePath,args,timeout,
      ...(process.platform==='linux'?{env:linuxEnvironment()}:{})});
  }catch(error){
    if(/No usable sandbox|SUID sandbox|sandboxing failed|Failed to move to new namespace|without --no-sandbox/i.test(error.message)){
      const help=process.platform==='linux'?'请使用普通用户运行，并检查系统的用户命名空间或 Chromium 沙箱组件。':'请检查浏览器组件和系统安全策略。';
      throw Error('无法启用后台浏览器沙箱。'+help,{cause:error});
    }
    throw error;
  }
}

// Chrome Headless Shell defaults to software rendering on some platforms,
// even on machines with a working Metal adapter. Share the hardware path
// between stills and films. Software fallback is a separate caller choice.
export function hardwareRenderArgs(platform=process.platform){
  return platform==='darwin'?['--enable-gpu','--use-angle=metal']:['--enable-gpu'];
}
