import {readFileSync,lstatSync} from 'node:fs';
import {pluginRuntime} from './runtime.mjs';
import {fingerprint,manifest} from './package.mjs';

// Empty by default. Trusted launchers can compose modules before server startup.
// Installed ZIPs cannot supply service loaders.
export const modules=[];

// A distribution may ship one fixed profile. Source checkouts, data directories,
// project files and installed ZIPs cannot opt into executing an arbitrary path.
export function loadDistribution(desktop,present,env=process.env){
  return desktop&&present&&env.ARACHNE_PLUGIN_PROFILE!=='0';
}
export async function activatePackagedProfile(options){
  const desktop=pluginRuntime().desktop;
  const dir=new URL('../../../plugin-profile/',import.meta.url);
  const entry=new URL('bootstrap.mjs',dir);
  const present=desktop&&lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()===true&&
    lstatSync(entry,{throwIfNoEntry:false})?.isFile()===true;
  if(!loadDistribution(desktop,present))return;
  const {activate}=await import(entry.href);
  await activate(options);
}

export function bundledPlugins(sources=modules){
  const entries=[],unavailable=new Set();
  for(const {id,base,load,files=[],agent,direct} of sources){
    try{
      function snapshot(){
        const meta=manifest(JSON.parse(readFileSync(new URL('plugin.json',base),'utf8')));
        const source=readFileSync(new URL('main.mjs',base),'utf8');
        if(meta.id!==id||!source.trim())throw Error('内置插件声明无效');
        const resources=files.map(name=>[name,fingerprint(readFileSync(new URL(name,base)))]);
        return {meta,source,hash:fingerprint(JSON.stringify([meta,source,resources]))};
      }
      const initial=snapshot();
      function assertCurrent(){
        try{if(snapshot().hash===initial.hash)return;}catch{}
        throw Object.assign(Error('插件文件已变化，请重新启动工作台'),{code:'plugin_changed',status:409});
      }
      if(direct&&direct.manifest?.id!==id)throw Error('可信命令标识与模块不符');
      entries.push({...initial,agent,direct,assertCurrent,
        handle:load?async input=>(await load()).handle(input):undefined});
    }catch{unavailable.add(id);}
  }
  return {entries,unavailable};
}
