// Optional build profile. The generic desktop packager has no Camo-specific code.
import path from 'node:path';
import fs from 'node:fs/promises';

const source=import.meta.dirname;
async function copy(from,to){
  await fs.mkdir(path.dirname(to),{recursive:true});
  await fs.copyFile(from,to);
}
function requireAbsolute(key){
  const value=process.env[key];
  if(!value||!path.isAbsolute(value))throw Error(key+' requires an absolute path');
  return value;
}
async function cmd(bundle,name,lines){
  await fs.writeFile(path.join(bundle,name),['@echo off','setlocal DisableDelayedExpansion',...lines,''].join('\r\n'),{flag:'wx'});
}

// The desktop CLI and paint processes live in separate directories. Ship
// their app-local runtime from the build's x64 redistributable, never System32.
export async function stageMsvc({bundle,workspace,checkWindowsBinary},source=requireAbsolute('ARACHNE_PACKAGE_MSVC')){
  const consoleRoot=path.join(workspace,'workbench/console'),denoiser=path.join(consoleRoot,'oidn/bin');
  const hasDenoiser=await fs.stat(path.join(denoiser,'OpenImageDenoise.dll')).then(s=>s.isFile(),err=>{
    if(err.code==='ENOENT')return false;
    throw err;
  });
  const crt='vcruntime140.dll';
  for(const name of hasDenoiser?[crt,'vcruntime140_1.dll','msvcp140.dll']:[crt]){
    const file=path.join(source,name);
    if(!(await fs.lstat(file)).isFile())throw Error('Expected a regular redistributable file: '+name);
    await checkWindowsBinary(file);
    if(name===crt){
      await copy(file,path.join(bundle,'bin',name));
      await copy(file,path.join(consoleRoot,name));
    }
    if(hasDenoiser)await copy(file,path.join(denoiser,name));
  }
}

export async function stageProfile({bundle,resources,workspace,checkWindowsBinary}){
  await stageMsvc({bundle,workspace,checkWindowsBinary});
  // Editors remain available on request. The workbench preserves explicit user choices.
  const catalogFile=path.join(workspace,'workbench/console/extensions/catalog.json');
  const catalog=JSON.parse(await fs.readFile(catalogFile,'utf8'));
  for(const item of Object.values(catalog))item.enabledByDefault=false;
  await fs.writeFile(catalogFile,JSON.stringify(catalog));
  const runtime=path.join(resources,'runtime'),examples=path.join(workspace,'examples');
  const python=requireAbsolute('ARACHNE_PACKAGE_PYTHON'),camo=requireAbsolute('ARACHNE_PACKAGE_CAMO_CLI');
  await checkWindowsBinary(path.join(python,'python.exe'));
  await checkWindowsBinary(camo);
  await fs.cp(python,path.join(runtime,'python'),{recursive:true,filter:async f=>{
    if((await fs.lstat(f)).isSymbolicLink())throw Error('Do not package linked Python paths');
    return !f.endsWith('.pyc')&&path.basename(f)!=='__pycache__';
  }});
  await copy(camo,path.join(runtime,'camo/camo-translator-cli.exe'));
  await copy(requireAbsolute('ARACHNE_PACKAGE_CAMO_LICENSE'),path.join(runtime,'camo/LICENSE'));
  await copy(path.join(source,'portable.zh-CN.md'),path.join(bundle,'插件使用说明.md'));
  await copy(path.join(source,'bootstrap.mjs'),path.join(workspace,'plugin-profile/bootstrap.mjs'));
  for(const file of ['plugin_mcp.py','compact.py','glb_metrics.py'])
    await copy(path.join(source,file),path.join(examples,'agent',file));
  const translator=path.resolve(source,'../camo-translator');
  for(const file of ['bridge.py','agent_bridge.py','panel.py','fbx_to_glb.py','camo_mcp.py',
    'plugin/agent.mjs','plugin/aep.mjs','plugin/aep.json','plugin/main.mjs','plugin/plugin.json','plugin/register.mjs','plugin/service.mjs'])
    await copy(path.join(translator,file),path.join(examples,'camo-translator',file));
  await cmd(bundle,'Arachne-MCP.cmd',[
    'if not defined ARACHNE_USER_DATA_DIR set "ARACHNE_USER_DATA_DIR=%LOCALAPPDATA%\\Arachne\\Workbench"',
    'if not defined ARACHNE_DATA_DIR set "ARACHNE_DATA_DIR=%ARACHNE_USER_DATA_DIR%\\data"',
    '"%~dp0resources\\runtime\\python\\python.exe" -B -X utf8 -u "%~dp0resources\\workspace\\examples\\agent\\plugin_mcp.py" --cli "%~dp0bin\\arachne.exe" --data-dir "%ARACHNE_DATA_DIR%" %*',
    'exit /b %errorlevel%']);
}
