// Runs beside the shared desktop modules in the extracted Linux package.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {startNativeService} from './native-service.mjs';
import {importProjectFile} from './project-file.mjs';

const [browser,...args]=process.argv.slice(2);
const firefox=browser.endsWith('/firefox');
const family=firefox?'firefox':'chromium';
// Snaps can access their own common directory, but not arbitrary dotfiles.
const data=browser.startsWith('/snap/bin/')?path.join(homedir(),'snap',family,'common'):
  process.env.XDG_DATA_HOME||path.join(homedir(),'.local/share');
const profile=path.resolve(data,'arachne',family+'-profile');
await mkdir(profile,{recursive:true,mode:0o700});

const controller=new AbortController();
const {signal}=controller;
for(const name of ['SIGINT','SIGTERM','SIGHUP'])process.once(name,()=>controller.abort());
const service=await startNativeService({signal});
try{
  const url=new URL(service.url);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1')throw Error('Expected a local Arachne service');
  const file=args.find(arg=>/\.arcd$/i.test(arg)&&!arg.startsWith('-'));
  if(file){
    const id=await importProjectFile(path.resolve(file),url.origin,signal);
    url.searchParams.set('project',id);
  }else url.searchParams.set('welcome','1');

  // Keep a separate profile so closing this window also releases our service.
  // Only pass known Playwright switches for an explicitly requested local debug session.
  const debug=args.includes('--remote-debugging-port=0')?
    ['--remote-debugging-port=0','--use-angle=swiftshader','--enable-unsafe-swiftshader'].filter(arg=>args.includes(arg)):[];
  const options=firefox?['--no-remote','--profile',profile,'--new-window',url.href]:
    ['--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-mode',...debug,'--app='+url.href];
  signal.throwIfAborted();
  const child=spawn(browser,options,{stdio:'inherit'});
  signal.addEventListener('abort',()=>child.kill(),{once:true});
  const [code]=await once(child,'close');
  process.exitCode=code??1;
}finally{
  await service.stop();
}
