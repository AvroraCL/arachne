import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright-core';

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
export async function launchRenderBrowser({executablePath,args=[],timeout}={}){
  if(args.some(arg=>/^--(?:no-sandbox|single-process|disable-[\w-]*sandbox)(?:=|$)/.test(arg)))
    throw Error('后台浏览器必须启用沙箱');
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

// Chrome Headless Shell defaults to software rendering on some platforms,
// even on machines with a working Metal adapter. Share the hardware path
// between stills and films. Software fallback is a separate caller choice.
export function hardwareRenderArgs(platform=process.platform){
  return platform==='darwin'?['--enable-gpu','--use-angle=metal']:['--enable-gpu'];
}
