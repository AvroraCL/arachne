import {readFileSync} from 'node:fs';
import {fingerprint,manifest} from './package.mjs';

// Empty by default. Trusted launchers can compose modules before server startup.
// Installed ZIPs cannot supply service loaders.
export const modules=[];

export function bundledPlugins(sources=modules){
  const entries=[],unavailable=new Set();
  for(const {id,base,load} of sources){
    try{
      const meta=manifest(JSON.parse(readFileSync(new URL('plugin.json',base),'utf8')));
      const source=readFileSync(new URL('main.mjs',base),'utf8');
      if(meta.id!==id||!source.trim())throw Error('内置插件声明无效');
      entries.push({meta,source,hash:fingerprint(JSON.stringify(meta)+source),
        handle:load?async input=>(await load()).handle(input):undefined});
    }catch{unavailable.add(id);}
  }
  return {entries,unavailable};
}
