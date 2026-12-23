// Resolve the pinned Linux shell even when Playwright has no download URL
// for this Ubuntu release. The DEB and source tests use the same archive.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {registry} from 'playwright-core/lib/server/registry/index';
import {digest,ensure,readJson} from '../update-format.mjs';

const cache=path.join(process.env.XDG_CACHE_HOME||path.join(os.homedir(),'.cache'),'arachne/linux');

export async function archive(name,url,hash){
  const file=path.join(cache,name);
  await fs.mkdir(cache,{recursive:true});
  if(!await fs.stat(file).catch(()=>null)){
    const pending=file+'.'+randomUUID();
    try{
      execFileSync('curl',['-fLsS','--retry','2','-o',pending,url],{stdio:'inherit'});
      ensure(await digest(pending)===hash,'下载校验失败：'+name);
      await fs.rename(pending,file);
    }finally{await fs.rm(pending,{force:true});}
  }else ensure(await digest(file)===hash,'缓存校验失败：'+file);
  return file;
}

export function linuxBrowser(shell){
  ensure(shell?.revision==='1208'&&shell.browserVersion==='145.0.7632.6',
    'Playwright 已改变，请核对 Linux 渲染浏览器版本和 SHA-256');
  const version=shell.browserVersion;
  return {version,name:'chrome-headless-shell-linux64-'+version+'.zip',
    url:'https://cdn.playwright.dev/builds/cft/'+version+'/linux64/chrome-headless-shell-linux64.zip',
    hash:'2536e97d8f410df0394b3e7c4252e88ce9f239f04f3af4e247a26caf45baf49e'};
}

export async function installLinuxBrowser(destination){
  ensure(process.platform==='linux'&&process.arch==='x64','需要 Linux x86_64');
  const {browsers}=await readJson(new URL('browsers.json',import.meta.resolve('playwright-core/package.json')));
  const shell=browsers.find(b=>b.name==='chromium-headless-shell');
  const {version,name,url,hash}=linuxBrowser(shell);
  const folder=destination||path.dirname(registry.findExecutable(shell.name).executablePath());
  const executable=path.join(folder,'chrome-headless-shell');
  if(!await fs.stat(executable).catch(()=>null)){
    const zip=await archive(name,url,hash);
    await fs.mkdir(path.dirname(folder),{recursive:true});
    const staging=await fs.mkdtemp(path.join(path.dirname(folder),'.chromium-'));
    try{
      execFileSync('unzip',['-q',zip,'-d',staging]);
      await fs.rename(path.join(staging,'chrome-headless-shell-linux64'),folder);
    }finally{await fs.rm(staging,{recursive:true,force:true});}
  }
  ensure(execFileSync(executable,['--version'],{encoding:'utf8'}).trim().endsWith(' '+version),
    '渲染浏览器版本不匹配：'+executable);
  return {executable,version};
}

if(import.meta.main)console.log((await installLinuxBrowser()).executable);
if(import.meta.main){
  for(const file of ['/usr','/usr/bin','/usr/bin/google-chrome-stable','/opt','/opt/google','/opt/google/chrome','/opt/google/chrome/chrome','/opt/google/chrome/google-chrome','/opt/google/chrome/chrome-sandbox']){
    const stat=await fs.lstat(file).catch(()=>null);
    console.log('Browser path',file,stat?.uid,stat?.gid,stat?.mode.toString(8),await fs.realpath(file).catch(()=>null));
  }
  const {verifyRenderSandbox}=await import('../tests/render-browser-integration.mjs');
  await verifyRenderSandbox('/usr/bin/google-chrome-stable');
  await verifyRenderSandbox();
}
