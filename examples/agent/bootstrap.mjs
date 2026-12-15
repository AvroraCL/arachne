// Only the community build stages this entry under workspace/plugin-profile.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export async function activate({data,port,offline=false}){
  // Catalog queries need the same identity and schema as a live service, but
  // must not rewrite the service settings, create a workspace or start Python.
  if(offline){
    await import('../examples/camo-translator/plugin/register.mjs');
    return;
  }
  const workspace=path.resolve(import.meta.dirname,'..'),runtime=path.resolve(workspace,'../runtime');
  const python=path.join(runtime,'python/python.exe'),root=path.join(data,'camo-translator');
  const settings=path.join(root,'runtime-settings.json');
  await fs.mkdir(root,{recursive:true});
  if(!(await fs.lstat(root)).isDirectory())throw Error('Camo workspace cannot be redirected');
  const options={
    workspace:root,cli:path.join(runtime,'camo/camo-translator-cli.exe'),
    arachne_cli:path.join(workspace,'workbench/console/arachne.exe'),arachne_data:data,arachne_port:port
  };
  for(const file of [python,options.cli,options.arachne_cli])await fs.access(file);
  // Input locations belong to the user. Code and runtime paths always come from this distribution.
  const local=path.join(root,'locations.json');
  const info=await fs.lstat(local).catch(err=>{if(err.code!=='ENOENT')throw err;});
  if(info){
    if(!info.isFile()||info.size>16384)throw Error('Invalid Camo locations');
    const locations=JSON.parse((await fs.readFile(local,'utf8')).replace(/^\uFEFF/,''));
    for(const key of ['workspace','game_root'])if(locations[key]){
      if(!path.isAbsolute(locations[key]))throw Error('Camo location must be absolute');
      options[key]=locations[key];
    }
  }
  const tmp=path.join(root,randomUUID()+'.tmp');
  await fs.writeFile(tmp,JSON.stringify(options,null,2),{flag:'wx',mode:0o600,flush:true});
  await fs.rename(tmp,settings);
  process.env.ARACHNE_CAMO_PYTHON=python;
  process.env.ARACHNE_CAMO_SETTINGS=settings;
  await import('../examples/camo-translator/plugin/register.mjs');
}
